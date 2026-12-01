import { Injectable, NotFoundException } from '@nestjs/common';
import {
  AttemptStatus,
  ContentStatus,
  CourseStatus,
  EnrollmentStatus,
  Language,
  LearningChannel,
  LearningSessionStatus,
  LessonProgressStatus,
  LessonType,
  QuestionType,
  ResourceType,
} from '../../generated/prisma/client';
import { asSentence, lessonPlainText, lessonSpeechSections, plainInline } from './lesson-speech';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import type { AuthenticatedUser } from '../auth/auth.types';
import { CoursesService } from '../courses/courses.service';
import { EnrollmentsService } from '../enrollments/enrollments.service';
import { ProgressService } from '../progress/progress.service';
import { AssessmentsService } from '../assessments/assessments.service';
import type { AssessmentResponseDto, SubmitAttemptDto } from '../assessments/dto/assessment.dto';
import { paginatePlainText } from './content-pagination';

export type LessonScriptPart = {
  kind: 'intro' | 'section' | 'objective' | 'body' | 'outro';
  title: string;
  text: string;
};

/** Voice lesson for IVR / phone simulator: timed subtitles + optional WAV URL. */
export type LessonPlayback = {
  lessonId: string;
  title: string;
  durationSeconds: number;
  /**
   * Recorded audio attached to this exact lesson (an AUDIO resource of the lesson, or the
   * lesson's own file when it is an audio lesson). Null when the lesson has none: the
   * caller then speaks `parts`, which are built from this lesson's own text. Audio of
   * another lesson (or a generic file) is never returned.
   */
  audioUrl: string | null;
  /** Where the voice comes from, so clients can label it and tests can check it. */
  audioSource: 'lesson-audio' | 'lesson-text';
  parts: LessonScriptPart[];
};

export interface TelephonyCropOption {
  id: string;
  title: string;
}

export interface TelephonyCourseOption {
  id: string;
  title: string;
  cropId: string | null;
  activeEnrollment: boolean;
  completedEnrollment: boolean;
}

export interface TelephonyModuleOption {
  id: string;
  title: string;
}

export interface TelephonyLessonOption {
  id: string;
  title: string;
}

export interface TelephonyAssessmentQuestion {
  id: string;
  text: string;
  questionType: 'MULTIPLE_CHOICE' | 'TRUE_FALSE';
  options: { id: string; text: string }[];
}

export interface TelephonyAssessmentOption {
  id: string;
  title: string;
  questions: TelephonyAssessmentQuestion[];
}

@Injectable()
export class TelephonyLearningService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly courses: CoursesService,
    private readonly enrollments: EnrollmentsService,
    private readonly progress: ProgressService,
    private readonly assessments: AssessmentsService,
  ) {}

  async listCourses(actor: AuthenticatedUser): Promise<TelephonyCourseOption[]> {
    const catalogue = await this.courses.list({ page: 1, limit: 100 }, actor);
    const visibleCourses = [...catalogue.data];
    for (let page = 2; page <= catalogue.meta.totalPages; page += 1) {
      const next = await this.courses.list({ page, limit: 100 }, actor);
      visibleCourses.push(...next.data);
    }
    const enrolled = await this.prisma.courseEnrollment.findMany({
      where: {
        userId: actor.id,
        status: { in: [EnrollmentStatus.ACTIVE, EnrollmentStatus.COMPLETED] },
      },
      select: { courseId: true, status: true },
    });
    const activeIds = new Set(
      enrolled.filter((row) => row.status === EnrollmentStatus.ACTIVE).map((row) => row.courseId),
    );
    const completedIds = new Set(
      enrolled
        .filter((row) => row.status === EnrollmentStatus.COMPLETED)
        .map((row) => row.courseId),
    );
    return visibleCourses.map((course) => ({
      id: course.id,
      title: course.title,
      cropId: course.crop?.id ?? null,
      activeEnrollment: activeIds.has(course.id),
      completedEnrollment: completedIds.has(course.id),
    }));
  }

  /** Distinct crops that have at least one course visible to this farmer. */
  async listCrops(actor: AuthenticatedUser): Promise<TelephonyCropOption[]> {
    const courses = await this.listCourses(actor);
    const byId = new Map<string, TelephonyCropOption>();
    for (const course of courses) {
      if (!course.cropId) continue;
      if (byId.has(course.cropId)) continue;
      const crop = await this.prisma.crop.findUnique({
        where: { id: course.cropId },
        select: { id: true, nameRw: true, nameEn: true },
      });
      if (!crop) continue;
      byId.set(crop.id, { id: crop.id, title: crop.nameRw || crop.nameEn || crop.id });
    }
    return [...byId.values()].sort((a, b) => a.title.localeCompare(b.title, 'rw'));
  }

  async answerFarmerQuestion(input: {
    question: string;
    lessonTitle: string;
    lessonBody: string;
    language: Language;
    chat: { complete: (messages: { role: 'system' | 'user'; content: string }[], options?: { maxTokens?: number; temperature?: number }) => Promise<string | null> };
  }): Promise<string> {
    const language = input.language === Language.rw ? 'Kinyarwanda' : 'English';
    const answer = await input.chat.complete(
      [
        {
          role: 'system',
          content:
            input.language === Language.rw
              ? "Uri umwarimukazi w'ubuhinzi uvugana n'abahinzi bo mu Rwanda kuri telefoni. Subiza mu Kinyarwanda kiboneye kandi cyoroshye, nk'uko Abanyarwanda bavuga mu cyaro: nta magambo y'Icyongereza, nta rutonde, nta nyenyeri cyangwa imitwe. Igisubizo kizasomwa mu ijwi: andika interuro 2 kugeza kuri 4 zuzuye. Shingira ku isomo; niba isomo ritabivuga, koresha ubumenyi bw'ubuhinzi bwizewe. Ntutange ingano z'imiti. Niba utabizi neza, saba umuhinzi kubaza umufashamyumvire we."
              : 'You are a female agricultural teacher talking to Rwandan farmers by phone. Your reply is read aloud: 2-4 plain full sentences, no lists, asterisks or headings. Base it on the lesson; if the lesson does not cover it, use reliable general farming knowledge. Never invent chemical doses. If unsure, suggest asking their facilitator.',
        },
        {
          role: 'user',
          content: `Language: ${language}
Lesson: ${input.lessonTitle}
Lesson notes:
${input.lessonBody.slice(0, 1800)}

Farmer question: ${input.question}`,
        },
      ],
      { maxTokens: 350, temperature: 0.3 },
    );
    if (answer?.trim()) return answer.trim();
    return input.language === Language.rw
      ? 'Ntabwo nabashije kubona igisubizo. Gerageza nanone cyangwa uhamagare umufashamyumvire wawe.'
      : 'I could not find an answer. Please try again or contact your facilitator.';
  }

  async listModules(courseId: string, actor: AuthenticatedUser): Promise<TelephonyModuleOption[]> {
    const course = await this.courses.findOne(courseId, actor);
    // Published courses must expose their chapters even if structure rows lagged in DRAFT.
    return this.prisma.courseModule.findMany({
      where: {
        courseId,
        ...(course.status === CourseStatus.PUBLISHED ? {} : { status: ContentStatus.PUBLISHED }),
      },
      select: { id: true, title: true },
      orderBy: { displayOrder: 'asc' },
    });
  }

  async listLessons(moduleId: string, actor: AuthenticatedUser): Promise<TelephonyLessonOption[]> {
    const module = await this.prisma.courseModule.findUnique({
      where: { id: moduleId },
      select: {
        courseId: true,
        status: true,
        course: { select: { status: true } },
      },
    });
    if (!module) return [];
    await this.courses.findOne(module.courseId, actor);
    return this.prisma.lesson.findMany({
      where: {
        moduleId,
        ...(module.course.status === CourseStatus.PUBLISHED
          ? {}
          : { status: ContentStatus.PUBLISHED }),
      },
      select: { id: true, title: true },
      orderBy: { displayOrder: 'asc' },
    });
  }

  async enroll(courseId: string, actor: AuthenticatedUser): Promise<void> {
    await this.enrollments.enroll(courseId, actor);
  }

  async startLesson(
    lessonId: string,
    channel: LearningChannel,
    actor: AuthenticatedUser,
  ): Promise<string> {
    const lesson = await this.prisma.lesson.findUnique({
      where: { id: lessonId },
      select: {
        status: true,
        module: {
          select: {
            status: true,
            courseId: true,
            course: { select: { status: true } },
          },
        },
      },
    });
    if (!lesson) throw new NotFoundException('Lesson not found');
    const courseLive = lesson.module.course.status === CourseStatus.PUBLISHED;
    if (
      !courseLive &&
      (lesson.status !== ContentStatus.PUBLISHED || lesson.module.status !== ContentStatus.PUBLISHED)
    ) {
      throw new NotFoundException('Lesson not found');
    }
    await this.courses.findOne(lesson.module.courseId, actor);
    await this.enrollments.requireActive(actor.id, lesson.module.courseId);

    const open = await this.prisma.learningSession.findFirst({
      where: {
        userId: actor.id,
        lessonId,
        status: LearningSessionStatus.ACTIVE,
      },
      select: { id: true, channel: true },
    });
    if (open?.channel === channel) return open.id;
    if (open) await this.progress.abandonSession(open.id, actor);
    const session = await this.progress.startSession({ lessonId, channel }, actor);
    return session.id;
  }

  async closeLessonSession(
    learningSessionId: string | null | undefined,
    actor: AuthenticatedUser,
    completed: boolean,
  ): Promise<void> {
    if (!learningSessionId) return;
    if (completed) {
      await this.progress.completeSession(learningSessionId, actor);
      return;
    }
    await this.progress.abandonSession(learningSessionId, actor);
  }

  async listAssessments(
    courseId: string,
    actor: AuthenticatedUser,
  ): Promise<TelephonyAssessmentOption[]> {
    await this.courses.findOne(courseId, actor);
    const enrollmentState = await this.enrollments.studyState(actor.id, courseId);
    if (enrollmentState === 'none') return [];
    if (enrollmentState === 'blocked') {
      throw new NotFoundException('Assessment not found');
    }

    const [modules, lessons] = await Promise.all([
      this.prisma.courseModule.findMany({
        where: { courseId, status: ContentStatus.PUBLISHED },
        select: { id: true },
      }),
      this.prisma.lesson.findMany({
        where: {
          status: ContentStatus.PUBLISHED,
          module: { courseId, status: ContentStatus.PUBLISHED },
        },
        select: { id: true },
      }),
    ]);
    const results = await Promise.all([
      this.assessments.list({ courseId }, actor),
      ...modules.map((module) => this.assessments.list({ moduleId: module.id }, actor)),
      ...lessons.map((lesson) => this.assessments.list({ lessonId: lesson.id }, actor)),
    ]);
    const seen = new Set<string>();
    const uniqueAssessments = results.flat().filter((assessment) => {
      if (seen.has(assessment.id)) return false;
      seen.add(assessment.id);
      return true;
    });
    return uniqueAssessments
      .filter(
        (assessment) =>
          assessment.questions.length > 0 && assessment.questions.every(isTelephonyQuestion),
      )
      .map((assessment) => ({
        id: assessment.id,
        title: assessment.title,
        questions: assessment.questions.filter(isTelephonyQuestion).map((question) => ({
          id: question.id,
          text: question.text,
          questionType: question.questionType,
          options: question.options ?? [],
        })),
      }));
  }

  startAssessment(assessmentId: string, actor: AuthenticatedUser) {
    return this.prisma.assessmentAttempt
      .findFirst({
        where: { assessmentId, userId: actor.id, status: AttemptStatus.IN_PROGRESS },
        select: { id: true },
      })
      .then((active) => active ?? this.assessments.start(assessmentId, actor));
  }

  submitAssessmentAttempt(attemptId: string, dto: SubmitAttemptDto, actor: AuthenticatedUser) {
    return this.assessments.submit(attemptId, dto, actor);
  }

  async lessonContentPage(
    lessonId: string,
    page: number,
    maxChars: number,
    actor: AuthenticatedUser,
  ): Promise<{ title: string; body: string; page: number; total: number }> {
    const content = await this.progress.lessonContent(lessonId, actor);
    const fallback = [
      content.description?.trim(),
      ...(content.learningObjectives ?? []).map((item) => item.trim()).filter(Boolean),
    ]
      .filter(Boolean)
      .join('\n\n');
    // USSD screens show words only, never Markdown symbols.
    const source = lessonPlainText(content.mainContent) || lessonPlainText(fallback) || content.title;
    const pages = paginatePlainText(source, maxChars);
    const index = Math.min(Math.max(page, 1), pages.total) - 1;
    return {
      title: content.title,
      body: pages.pages[index] ?? '',
      page: index + 1,
      total: pages.total,
    };
  }

  /**
   * Builds IVR lesson voice: subtitle parts from course-creation fields, plus the
   * approved WAV when present (LessonResource AUDIO or demo /media/lessons/{crop}-mN-lN.wav).
   */
  async lessonPlayback(lessonId: string, actor: AuthenticatedUser): Promise<LessonPlayback> {
    const lesson = await this.prisma.lesson.findUnique({
      where: { id: lessonId },
      select: {
        id: true,
        title: true,
        description: true,
        mainContent: true,
        learningObjectives: true,
        estimatedDurationMinutes: true,
        lessonType: true,
        contentRef: true,
        // Only audio stored for this lesson id (lesson → module → course by foreign keys).
        resources: {
          where: { resourceType: ResourceType.AUDIO, lessonId },
          select: { contentRef: true },
          orderBy: { displayOrder: 'asc' },
          take: 1,
        },
        module: { select: { courseId: true } },
      },
    });
    if (!lesson) throw new NotFoundException('Lesson not found');
    await this.courses.findOne(lesson.module.courseId, actor);

    const parts = buildLessonScriptParts({
      title: lesson.title,
      description: lesson.description,
      mainContent: lesson.mainContent,
      learningObjectives: lesson.learningObjectives ?? [],
    });
    const durationSeconds = Math.max(
      45,
      Math.round((lesson.estimatedDurationMinutes || 8) * 60),
    );
    // Never a generic or position-based file: only this lesson's own recording. A text
    // lesson's contentRef points at its document, not at audio, so it is not played.
    const audioUrl =
      lesson.resources[0]?.contentRef?.trim() ||
      (lesson.lessonType === LessonType.AUDIO ? lesson.contentRef?.trim() : '') ||
      null;

    return {
      lessonId: lesson.id,
      title: lesson.title,
      durationSeconds,
      audioUrl,
      audioSource: audioUrl ? 'lesson-audio' : 'lesson-text',
      parts,
    };
  }

  async markLessonComplete(
    lessonId: string,
    channel: LearningChannel,
    actor: AuthenticatedUser,
  ): Promise<void> {
    await this.progress.updateLesson(
      lessonId,
      { progressPercentage: 100, channel, status: LessonProgressStatus.COMPLETED },
      actor,
    );
  }

  async continueLearning(
    actor: AuthenticatedUser,
  ): Promise<{ courseId: string; lessonId: string } | null> {
    const activeCourses = await this.prisma.courseEnrollment.findMany({
      where: {
        userId: actor.id,
        status: EnrollmentStatus.ACTIVE,
        course: { status: CourseStatus.PUBLISHED },
      },
      select: { courseId: true },
      orderBy: { updatedAt: 'desc' },
    });
    if (activeCourses.length === 0) return null;
    const courseIds = activeCourses.map((enrollment) => enrollment.courseId);

    const inProgress = await this.prisma.lessonProgress.findFirst({
      where: {
        userId: actor.id,
        courseId: { in: courseIds },
        status: { in: [LessonProgressStatus.IN_PROGRESS, LessonProgressStatus.NOT_STARTED] },
        lesson: {
          module: { course: { status: CourseStatus.PUBLISHED } },
        },
      },
      orderBy: { lastAccessedAt: 'desc' },
      select: { lessonId: true, courseId: true },
    });
    if (inProgress) {
      await this.courses.findOne(inProgress.courseId, actor);
      return { courseId: inProgress.courseId, lessonId: inProgress.lessonId };
    }

    // After finishing a lesson, offer the next unpublished-progress lesson in the latest course.
    for (const enrollment of activeCourses) {
      const lessons = await this.prisma.lesson.findMany({
        where: {
          module: {
            courseId: enrollment.courseId,
            course: { status: CourseStatus.PUBLISHED },
          },
        },
        select: { id: true },
        orderBy: [{ module: { displayOrder: 'asc' } }, { displayOrder: 'asc' }],
      });
      if (lessons.length === 0) continue;
      const completed = await this.prisma.lessonProgress.findMany({
        where: {
          userId: actor.id,
          courseId: enrollment.courseId,
          status: LessonProgressStatus.COMPLETED,
        },
        select: { lessonId: true },
      });
      const done = new Set(completed.map((row) => row.lessonId));
      const next = lessons.find((lesson) => !done.has(lesson.id));
      if (next) {
        await this.courses.findOne(enrollment.courseId, actor);
        return { courseId: enrollment.courseId, lessonId: next.id };
      }
    }
    return null;
  }

  async buildVoiceQuizQuestion(input: {
    lessonTitle: string;
    lessonBody: string;
    language: Language;
    chat: {
      complete: (
        messages: { role: 'system' | 'user'; content: string }[],
        options?: { maxTokens?: number; temperature?: number },
      ) => Promise<string | null>;
    };
  }): Promise<string> {
    const question = await input.chat.complete(
      [
        {
          role: 'system',
          content:
            input.language === Language.rw
              ? "Uri umwarimu w'ubuhinzi. Tangiza ikibazo kimwe gito cy'ikizamini mu Kinyarwanda, gishingiye ku isomo gusa. Ntugire igisubizo. Ikibazo kimwe gusa."
              : 'You are an agricultural teacher. Ask one short quiz question based only on the lesson. Do not include the answer. One question only.',
        },
        {
          role: 'user',
          content: `Lesson: ${input.lessonTitle}\n${input.lessonBody.slice(0, 1600)}`,
        },
      ],
      { maxTokens: 120, temperature: 0.4 },
    );
    if (question?.trim()) return question.trim().replace(/^["']|["']$/g, '');
    return input.language === Language.rw
      ? `Ni iki gikenewe mu isomo "${input.lessonTitle}"?`
      : `What is important to remember from "${input.lessonTitle}"?`;
  }

  async gradeVoiceQuizAnswer(input: {
    question: string;
    answer: string;
    lessonTitle: string;
    lessonBody: string;
    language: Language;
    chat: {
      complete: (
        messages: { role: 'system' | 'user'; content: string }[],
        options?: { maxTokens?: number; temperature?: number },
      ) => Promise<string | null>;
    };
  }): Promise<string> {
    const feedback = await input.chat.complete(
      [
        {
          role: 'system',
          content:
            input.language === Language.rw
              ? "Uri umwarimu w'ubuhinzi. Gereranya igisubizo cy'umuhinzi n'isomo. Tanga feedback mu Kinyarwanda gito (interuro 2-3). Tangira na 'Ni byiza!' niba ari byiza, cyangwa ubufasha niba atari byiza. Ntushiremo ingano z'imiti."
              : 'You are an agricultural teacher. Compare the farmer answer to the lesson. Give brief feedback in 2-3 sentences. Start with praise if correct, or gentle correction if not. Never invent chemical doses.',
        },
        {
          role: 'user',
          content: `Lesson: ${input.lessonTitle}
${input.lessonBody.slice(0, 1400)}

Quiz question: ${input.question}
Farmer answer: ${input.answer}`,
        },
      ],
      { maxTokens: 280, temperature: 0.3 },
    );
    if (feedback?.trim()) return feedback.trim();
    return input.language === Language.rw
      ? 'Murakoze. Gerageza gusubiramo isomo kugira ngo wiyongere gusobanukirwa.'
      : 'Thank you. Try reviewing the lesson to strengthen your understanding.';
  }

  /** Lesson after `lessonId` in course order (module order, then lesson order). */
  async nextLessonInCourse(
    courseId: string,
    lessonId: string,
    actor: AuthenticatedUser,
  ): Promise<{ courseId: string; lessonId: string; title: string } | null> {
    const course = await this.courses.findOne(courseId, actor);
    const live = course.status === CourseStatus.PUBLISHED;
    const lessons = await this.prisma.lesson.findMany({
      where: {
        module: { courseId, ...(live ? {} : { status: ContentStatus.PUBLISHED }) },
        ...(live ? {} : { status: ContentStatus.PUBLISHED }),
      },
      select: { id: true, title: true },
      orderBy: [{ module: { displayOrder: 'asc' } }, { displayOrder: 'asc' }],
    });
    const index = lessons.findIndex((lesson) => lesson.id === lessonId);
    const next = index >= 0 ? lessons[index + 1] : undefined;
    return next ? { courseId, lessonId: next.id, title: next.title } : null;
  }

  /** Where an unfinished lesson was left (0..1), for "continue where you left off". */
  async savedListeningFraction(lessonId: string, actor: AuthenticatedUser): Promise<number> {
    const row = await this.prisma.lessonProgress.findUnique({
      where: { userId_lessonId: { userId: actor.id, lessonId } },
      select: { status: true, progressPercentage: true },
    });
    if (!row || row.status !== LessonProgressStatus.IN_PROGRESS) return 0;
    if (row.progressPercentage < 5 || row.progressPercentage > 95) return 0;
    return row.progressPercentage / 100;
  }

  /** Saves how far the farmer listened; never lowers progress and never completes the lesson. */
  async saveListeningProgress(
    lessonId: string,
    fraction: number,
    actor: AuthenticatedUser,
  ): Promise<void> {
    const percentage = Math.min(99, Math.max(0, Math.floor(fraction * 100)));
    if (percentage <= 0) return;
    const current = await this.prisma.lessonProgress.findUnique({
      where: { userId_lessonId: { userId: actor.id, lessonId } },
      select: { status: true, progressPercentage: true },
    });
    if (current?.status === LessonProgressStatus.COMPLETED) return;
    if (current && current.progressPercentage >= percentage) return;
    try {
      await this.progress.updateLesson(
        lessonId,
        { progressPercentage: percentage, channel: LearningChannel.IVR },
        actor,
      );
    } catch {
      // Progress is best-effort during a call; the lesson keeps playing.
    }
  }

  async recordVoiceQuizAttempt(input: {
    actor: AuthenticatedUser;
    courseId?: string;
    lessonId: string;
    ivrSessionId?: string;
    trigger: 'DURING_LESSON' | 'AFTER_LESSON';
    heardPercent: number;
    items: { question: string; expected: string; answer: string | null; correct: boolean; feedback: string }[];
    isTestData: boolean;
  }) {
    const total = input.items.length;
    const correct = input.items.filter((item) => item.correct).length;
    return this.prisma.ivrVoiceQuizAttempt.create({
      data: {
        userId: input.actor.id,
        courseId: input.courseId ?? null,
        lessonId: input.lessonId,
        ivrSessionId: input.ivrSessionId ?? null,
        trigger: input.trigger,
        heardPercent: Math.min(100, Math.max(0, Math.round(input.heardPercent))),
        totalQuestions: total,
        correctAnswers: correct,
        percentage: total ? Math.round((correct / total) * 100) : 0,
        items: input.items,
        isTestData: input.isTestData,
      },
      select: { id: true, percentage: true },
    });
  }

  listVoiceQuizAttempts(userId: string, take = 20) {
    return this.prisma.ivrVoiceQuizAttempt.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: Math.min(100, Math.max(1, take)),
      select: {
        id: true,
        lessonId: true,
        courseId: true,
        trigger: true,
        heardPercent: true,
        totalQuestions: true,
        correctAnswers: true,
        percentage: true,
        items: true,
        createdAt: true,
        lesson: { select: { title: true } },
      },
    });
  }

  async progressSummary(
    actor: AuthenticatedUser,
    language: Language = Language.en,
  ): Promise<string> {
    const enrollments = await this.prisma.courseEnrollment.count({
      where: { userId: actor.id, status: EnrollmentStatus.ACTIVE },
    });
    const completed = await this.prisma.lessonProgress.count({
      where: { userId: actor.id, status: LessonProgressStatus.COMPLETED },
    });
    return language === Language.rw
      ? `Amasomo akomeje: ${enrollments}. Amasomo arangiye: ${completed}.`
      : `${enrollments} active courses, ${completed} lessons completed`;
  }
}

function isTelephonyQuestion(
  question: AssessmentResponseDto['questions'][number],
): question is AssessmentResponseDto['questions'][number] & {
  questionType: 'MULTIPLE_CHOICE' | 'TRUE_FALSE';
} {
  return (
    question.questionType === QuestionType.MULTIPLE_CHOICE ||
    question.questionType === QuestionType.TRUE_FALSE
  );
}

/** Longest spoken part: keeps each voice request short and subtitles readable. */
const MAX_PART_CHARS = 600;

/** Splits long text at sentence ends into parts of at most MAX_PART_CHARS. */
function chunkSentences(text: string): string[] {
  const sentences = text.split(/(?<=[.!?…])\s+/).filter(Boolean);
  const chunks: string[] = [];
  let current = '';
  for (const sentence of sentences) {
    if (current && current.length + sentence.length + 1 > MAX_PART_CHARS) {
      chunks.push(current);
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/**
 * The lesson as the voice reads it: greeting with the lesson title, the summary, then each
 * section (its heading read first, then its content), then the closing. Only the lesson's
 * own words are spoken — Markdown symbols, links and formatting are removed, and every line
 * ends with a sentence mark so the voice pauses between sentences and sections.
 */
export function buildLessonScriptParts(input: {
  title: string;
  description: string | null;
  mainContent: string | null;
  learningObjectives: string[];
}): LessonScriptPart[] {
  const title = plainInline(input.title);
  const parts: LessonScriptPart[] = [
    {
      kind: 'intro',
      title: 'Intangiriro',
      text: `Muraho! Aha ni MenyaMuhinzi. Isomo: ${asSentence(title)}`,
    },
  ];

  const summary = asSentence(plainInline(input.description ?? ''));
  if (summary) parts.push({ kind: 'section', title, text: summary });

  for (const section of lessonSpeechSections(input.mainContent)) {
    const heading = section.title;
    const display = (heading || title).slice(0, 64);
    chunkSentences(section.text).forEach((chunk, index) => {
      parts.push({
        kind: heading ? 'section' : 'body',
        title: display,
        // The heading is read once, naturally, before its content.
        text: index === 0 && heading ? `${asSentence(heading)} ${chunk}` : chunk,
      });
    });
  }

  // No lesson text yet: read the learning objectives so the call still teaches something.
  if (parts.length === 1) {
    for (const objective of input.learningObjectives) {
      const text = asSentence(plainInline(objective.replace(/^[-•*\d.)\s]+/, '')));
      if (text) parts.push({ kind: 'objective', title: text.slice(0, 48), text });
    }
  }
  if (parts.length === 1) {
    parts.push({ kind: 'body', title, text: asSentence(title) });
  }

  parts.push({
    kind: 'outro',
    title: 'Iherezo',
    text: 'Isomo rirangiye. Murakoze kwiga.',
  });

  return parts;
}
