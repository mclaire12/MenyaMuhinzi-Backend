import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import {
  AssessmentStatus,
  Language,
  Prisma,
  QuestionType,
} from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { FreeChatClient } from '../ai/providers/free-chat.client';
import { lessonPlainText } from '../telephony/lesson-speech';
import { type GeneratedMcq, parseGeneratedMcqs } from './course-assessment-generator';

type CourseWithLessons = {
  id: string;
  title: string;
  language: Language;
  modules: {
    title: string;
    displayOrder: number;
    lessons: {
      title: string;
      displayOrder: number;
      mainContent: string | null;
      description: string | null;
    }[];
  }[];
};

@Injectable()
export class CourseAssessmentGeneratorService {
  private readonly logger = new Logger(CourseAssessmentGeneratorService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly chat: FreeChatClient,
  ) {}

  /**
   * Builds or replaces the course-level isuzumabumenyi (multiple-choice only)
   * from filled lesson content. Leaves status DRAFT until the course is published.
   */
  async regenerateForCourse(
    course: CourseWithLessons,
    createdById: string,
  ): Promise<number> {
    const lessons = course.modules
      .flatMap((module) =>
        module.lessons.map((lesson) => ({
          moduleTitle: module.title,
          lessonTitle: lesson.title,
          body:
            lessonPlainText(lesson.mainContent) ||
            lesson.description?.trim() ||
            lesson.title,
        })),
      )
      .filter((item) => item.body.length > 20);
    if (lessons.length === 0) {
      this.logger.warn(`No lesson text for assessment on course ${course.id}`);
      return 0;
    }

    const targetCount = Math.min(
      15,
      Math.max(5, Number(process.env.COURSE_ASSESSMENT_QUESTION_COUNT ?? 10) || 10),
    );
    const generated = await this.generateMcqs(course, lessons, targetCount);
    const questions =
      generated.length >= 3
        ? generated.slice(0, targetCount)
        : this.fallbackMcqs(course.title, lessons, targetCount);
    if (questions.length < 3) return 0;

    const language = course.language ?? Language.rw;
    const title =
      language === Language.en
        ? `${course.title}: knowledge check`
        : `${course.title}: isuzumabumenyi`;

    const existing = await this.prisma.assessment.findFirst({
      where: { courseId: course.id, moduleId: null, lessonId: null },
      select: { id: true },
    });

    const questionRows = questions.map((item, index) => this.toQuestionCreate(item, index));

    await this.prisma.$transaction(async (tx) => {
      if (existing) {
        await tx.assessmentQuestion.deleteMany({ where: { assessmentId: existing.id } });
        await tx.assessment.update({
          where: { id: existing.id },
          data: {
            title,
            description:
              language === Language.en
                ? 'Multiple-choice questions from this course (auto-generated).'
                : 'Ibibazo byihariye bivuye muri iri somo (byakozwe na AI).',
            passingScore: 70,
            language,
          },
        });
        await tx.assessmentQuestion.createMany({
          data: questionRows.map((row) => ({ ...row, assessmentId: existing.id })),
        });
        return;
      }
      await tx.assessment.create({
        data: {
          title,
          description:
            language === Language.en
              ? 'Multiple-choice questions from this course (auto-generated).'
              : 'Ibibazo byihariye bivuye muri iri somo (byakozwe na AI).',
          courseId: course.id,
          passingScore: 70,
          maxAttempts: 5,
          language,
          status: AssessmentStatus.DRAFT,
          createdById,
          questions: { create: questionRows },
        },
      });
    });

    return questions.length;
  }

  private async generateMcqs(
    course: CourseWithLessons,
    lessons: { moduleTitle: string; lessonTitle: string; body: string }[],
    count: number,
  ): Promise<GeneratedMcq[]> {
    if (!this.chat.providerLabel) return [];
    const language = course.language ?? Language.rw;
    const excerpt = lessons
      .map(
        (lesson, index) =>
          `${index + 1}. [${lesson.moduleTitle} — ${lesson.lessonTitle}]\n${lesson.body.slice(0, 900)}`,
      )
      .join('\n\n')
      .slice(0, 12_000);

    const system =
      language === Language.en
        ? 'You write fair multiple-choice quiz questions for Rwandan vegetable farmers. Use only facts stated in the lesson excerpts. Return JSON only.'
        : 'Uandika ibibazo byo gusuzuma ubumenyi ku banyarwanda bahimba. Koresha gusa ibyo bisobanuro byatanzwe. Garura JSON gusa.';

    const user =
      language === Language.en
        ? `Course: "${course.title}"
Write exactly ${count} multiple-choice questions in English (simple words).
Each item: "text" (question), "options" (array of 4 distinct short answers), "correctIndex" (0-3), optional "explanation" (one sentence why the correct option is right).
Cover different lessons. No trick questions. Return a JSON array only.`
        : `Isomo: "${course.title}"
Andika ibibazo ${count} byihariye mu Kinyarwanda (amagambo yoroshye).
Buri kibazo: "text" (ikibazo), "options" (utubazo 4 dutandukanye), "correctIndex" (0-3), "explanation" (interuro imwe isobanura ukuri).
Bimane amasomo atandukanye. Nta bibazo by'uburiganya. Garura urutonde rwa JSON gusa.`;

    const messages = [
      { role: 'system' as const, content: system },
      { role: 'user' as const, content: `${user}\n\n---\n${excerpt}` },
    ];
    const raw =
      language === Language.en
        ? await this.chat.complete(messages, { maxTokens: 4096, temperature: 0.35 })
        : await this.chat.completePreferGemini(messages, { maxTokens: 4096, temperature: 0.35 });
    return parseGeneratedMcqs(raw, count);
  }

  private fallbackMcqs(
    courseTitle: string,
    lessons: { lessonTitle: string; body: string }[],
    count: number,
  ): GeneratedMcq[] {
    const items: GeneratedMcq[] = [];
    for (const lesson of lessons) {
      const sentence =
        lesson.body.split(/(?<=[.!?])\s+/).find((part) => part.length > 25) ?? lesson.body.slice(0, 120);
      const snippet = sentence.trim().slice(0, 100);
      if (!snippet) continue;
      items.push({
        text: `Ku isomo "${courseTitle}", ni iki cy'ingenzi mu "${lesson.lessonTitle}"?`,
        options: [
          snippet,
          "Nta kintu cy'ingenzi",
          'Birahinduka buri munsi',
          'Si byo byatanzwe mu isomo',
        ],
        correctIndex: 0,
        explanation: 'Igisubizo gikingira mu isomo wize.',
      });
      if (items.length >= count) break;
    }
    return items;
  }

  private toQuestionCreate(item: GeneratedMcq, displayOrder: number) {
    const options = item.options.map((text) => ({ id: randomUUID(), text }));
    const correctId = options[item.correctIndex]?.id ?? options[0]!.id;
    return {
      text: item.text.slice(0, 2000),
      questionType: QuestionType.MULTIPLE_CHOICE,
      options: options as Prisma.InputJsonValue,
      correctAnswer: correctId as Prisma.InputJsonValue,
      marks: 1,
      explanation: item.explanation?.slice(0, 2000) ?? null,
      displayOrder,
    };
  }
}