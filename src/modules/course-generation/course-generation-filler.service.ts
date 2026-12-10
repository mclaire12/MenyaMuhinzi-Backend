import { Injectable, Logger } from '@nestjs/common';
import { CourseGenerationStatus, Language } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { FreeChatClient } from '../ai/providers/free-chat.client';
import {
  hasEnglishLeak,
  lessonWordTarget,
  sanitizeLessonMarkdown,
} from './lesson-kin-polish';
import { CourseAssessmentGeneratorService } from './course-assessment-generator.service';
import { LessonVideoScenesService } from './lesson-video-scenes.service';

/**
 * The lesson body layout. The web app renders it as styled sections (headings, numbered
 * steps, highlighted warnings/tips/key points) and the voice reads only its words, so the
 * structure must stay simple and consistent.
 */
export function lessonBodyFormat(language: Language): string {
  if (language === Language.en) {
    return `Body format (Markdown, English only):
- Start with one short introduction paragraph (1-2 sentences). Do not repeat the lesson title.
- Use "## " for 3-4 section headings and "### " only for a sub-heading inside a section.
- Practical procedures: a numbered list ("1. ", "2. ", …), one action per step, in order.
- Other lists: bullets ("- "), one short idea per bullet.
- Paragraphs: at most 3 short sentences, simple words a farmer understands.
- Highlight important information on its own line, starting with exactly one of:
  "> **Warning:** ", "> **Tip:** ", "> **Key point:** ", "> **Example:** ".
- Include at least one practical example from Rwandan farming.
- Use **bold** only for a few important words. No tables, images, links, emojis, code or HTML.
- No notes to the reader about formatting, word counts or these instructions.`;
  }
  return `Imiterere y'inyandiko (Markdown, Kinyarwanda GUSA — nta magambo y'Icyongereza):
- Tangira n'igice cy'intangiriro (interuro 1-2). Ntusubiremo umutwe w'isomo.
- Koresha "## " ku mitwe 3-4 y'ibice; "### " gusa niba ari igice conyine mu gice.
- Ibikorwa: urutonde rw'imibare ("1. ", "2. ", …), igikorwa kimwe ku murongo, mu buryo.
- Andi mahitamo: bullet "- ", igitekerezo kimwe mu buryo bworoshye.
- Interuro: nibura interuro 3 n'amagambo yoroshye umuhinzi yumva.
- Amakuru y'ingenzi ku murongo wabyo, ukoresha kimwe gusa:
  "> **Icyitonderwa:** ", "> **Inama:** ", "> **Ingenzi:** ", "> **Urugero:** ".
- Shyiramo nibura urugero rw'umuhinzi wo mu Rwanda (Bugesera, Musanze, Rubavu, …).
- Koresha **bold** gusa ku magambo make y'ingenzi. Nta mbonerahamwe, amashusho, link, emoji, kode cyangwa HTML.
- Ntuvuge ko urandika, umubare w'amagambo, cyangwa ibi bisobanuro.`;
}

/**
 * Fills draft lessons created by a course-generation request using the free
 * Groq/Gemini chat client. Safe to call in the background after create().
 */
@Injectable()
export class CourseGenerationFillerService {
  private readonly logger = new Logger(CourseGenerationFillerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly chat: FreeChatClient,
    private readonly videoScenes: LessonVideoScenesService,
    private readonly assessments: CourseAssessmentGeneratorService,
  ) {}

  /** Rebuild image-led Reba scene manifests without touching lesson text. */
  async refreshVideoScenesForRequest(requestId: string): Promise<number> {
    const request = await this.prisma.courseGenerationRequest.findUnique({
      where: { id: requestId },
      include: {
        course: {
          include: {
            crop: { select: { code: true, nameEn: true } },
            modules: {
              orderBy: { displayOrder: 'asc' },
              include: { lessons: { orderBy: { displayOrder: 'asc' } } },
            },
          },
        },
      },
    });
    if (!request) throw new Error('Course generation request not found');
    const cropKey = this.cropKey(`${request.course.crop?.code ?? ''} ${request.course.crop?.nameEn ?? ''}`) ?? 'tomato';
    return this.videoScenes.regenerateForCourse(request.course, request.requestedById, cropKey);
  }

  /** Regenerate isuzumabumenyi (MCQ) from lesson text without re-writing lessons. */
  async refreshAssessmentForRequest(requestId: string): Promise<number> {
    const loaded = await this.loadCourseForRequest(requestId);
    if (!loaded) throw new Error('Course generation request not found');
    return this.assessments.regenerateForCourse(loaded.course, loaded.requestedById);
  }

  private async loadCourseForRequest(requestId: string) {
    const request = await this.prisma.courseGenerationRequest.findUnique({
      where: { id: requestId },
      select: {
        requestedById: true,
        course: {
          include: {
            modules: {
              orderBy: { displayOrder: 'asc' },
              include: { lessons: { orderBy: { displayOrder: 'asc' } } },
            },
          },
        },
      },
    });
    if (!request) return null;
    return { course: request.course, requestedById: request.requestedById };
  }

  schedule(requestId: string): void {
    setImmediate(() => {
      void this.fill(requestId).catch((error) =>
        this.logger.error(`Course fill failed for ${requestId}: ${(error as Error).message}`),
      );
    });
  }

  async fill(requestId: string): Promise<void> {
    const request = await this.prisma.courseGenerationRequest.findUnique({
      where: { id: requestId },
      include: {
        course: {
          include: {
            crop: { select: { code: true, nameEn: true } },
            modules: {
              orderBy: { displayOrder: 'asc' },
              include: { lessons: { orderBy: { displayOrder: 'asc' } } },
            },
          },
        },
      },
    });
    if (!request || request.status !== CourseGenerationStatus.PENDING) return;
    if (!this.chat.providerLabel) {
      await this.prisma.courseGenerationRequest.update({
        where: { id: requestId },
        data: {
          statusMessage:
            'Waiting for GROQ_API_KEY or GEMINI_API_KEY. Draft structure is saved; set a free key and regenerate or re-run fill.',
        },
      });
      return;
    }

    await this.prisma.courseGenerationRequest.update({
      where: { id: requestId },
      data: {
        status: CourseGenerationStatus.PROCESSING,
        statusMessage: `Generating lesson content via ${this.chat.providerLabel}…`,
        startedAt: new Date(),
      },
    });

    const language = request.course.language ?? Language.rw;
    const useMenya = this.chat.menyaConfigured;
    const crop = this.cropKey(`${request.course.crop?.code ?? ''} ${request.course.crop?.nameEn ?? ''}`);
    try {
      let wrote = 0;
      let skipped = 0;
      let failed = 0;
      // Our models: several lessons are written at the same time (MENYA_LESSON_CONCURRENCY, default 3).
      const menyaTasks: (() => Promise<boolean>)[] = [];
      for (const module of request.course.modules) {
        for (const lesson of module.lessons) {
          if (lesson.mainContent && lesson.mainContent.trim().length > 80) {
            skipped += 1;
            continue;
          }
          if (useMenya) {
            menyaTasks.push(() =>
              this.writeLessonWithMenya(lesson.id, {
                courseTitle: request.course.title,
                moduleTitle: module.title,
                lessonTitle: lesson.title,
                lessonHint: lesson.description,
                crop,
                language,
                minutes: lesson.estimatedDurationMinutes,
              }),
            );
            continue;
          }
          if (wrote > 0) {
            // Free-tier OTPM is tight (~1000). Pace requests so completions finish.
            await new Promise((resolve) => setTimeout(resolve, 12_000));
          }
          const content = await this.writeLessonWithRetry({
            courseTitle: request.course.title,
            brief: request.brief,
            moduleTitle: module.title,
            lessonTitle: lesson.title,
            lessonDescription: lesson.description,
            language,
            minutes: lesson.estimatedDurationMinutes,
          });
          if (!content) {
            failed += 1;
            this.logger.warn(`No content for lesson ${lesson.id} (${lesson.title})`);
            continue;
          }
          const wordTarget = lessonWordTarget(lesson.estimatedDurationMinutes, false);
          const polished = await this.finalizeLessonBody({
            language,
            lessonTitle: lesson.title,
            wordTarget,
            body: content.body,
            summary: content.summary,
            objectives: content.objectives,
          });
          await this.prisma.lesson.update({
            where: { id: lesson.id },
            data: {
              mainContent: polished.body,
              description: polished.summary || lesson.description,
              learningObjectives:
                polished.objectives.length > 0 ? polished.objectives : lesson.learningObjectives,
            },
          });
          wrote += 1;
        }
      }

      if (menyaTasks.length) {
        // The CPU ML service writes one lesson at a time, so parallel calls only help on the GPU writer.
        const workers = this.chat.lessonGpuConfigured
          ? Math.max(1, Number(process.env.MENYA_LESSON_CONCURRENCY ?? 3) || 1)
          : 1;
        let next = 0;
        await Promise.all(
          Array.from({ length: Math.min(workers, menyaTasks.length) }, async () => {
            while (next < menyaTasks.length) {
              const task = menyaTasks[next++];
              if (await task()) wrote += 1;
              else failed += 1;
            }
          }),
        );
      }

      if (failed > 0) {
        await this.prisma.courseGenerationRequest.update({
          where: { id: requestId },
          data: {
            status: CourseGenerationStatus.FAILED,
            statusMessage: `Generation incomplete via ${this.chat.providerLabel}: filled ${wrote}, already ready ${skipped}, still empty ${failed}. Retry to finish.`,
            completedAt: new Date(),
          },
        });
        return;
      }

      const cropKey = this.cropKey(`${request.course.crop?.code ?? ''} ${request.course.crop?.nameEn ?? ''}`) ?? 'tomato';
      const videoLessons = await this.videoScenes.regenerateForCourse(
        request.course,
        request.requestedById,
        cropKey,
      );

      const courseForQuiz = await this.loadCourseForRequest(requestId);
      let quizQuestions = 0;
      if (courseForQuiz) {
        try {
          quizQuestions = await this.assessments.regenerateForCourse(
            courseForQuiz.course,
            courseForQuiz.requestedById,
          );
        } catch (error) {
          this.logger.warn(
            `Assessment generation failed for course ${request.course.id}: ${(error as Error).message}`,
          );
        }
      }

      await this.prisma.courseGenerationRequest.update({
        where: { id: requestId },
        data: {
          status: CourseGenerationStatus.COMPLETED,
          statusMessage: `Content generated with ${this.chat.providerLabel}. Reba scenes: ${videoLessons} lesson(s). Isuzumabumenyi: ${quizQuestions} MCQ(s). Review the draft course before publishing.`,
          completedAt: new Date(),
        },
      });
    } catch (error) {
      await this.prisma.courseGenerationRequest.update({
        where: { id: requestId },
        data: {
          status: CourseGenerationStatus.FAILED,
          statusMessage: `Generation failed: ${(error as Error).message}`,
          completedAt: new Date(),
        },
      });
      throw error;
    }
  }

  /** Maps the course crop to the ML index crop names (tomato, cabbage, carrot). */
  private cropKey(value: string): string | null {
    const v = value.toLowerCase();
    if (/tomato|inyanya/.test(v)) return 'tomato';
    if (/cabbage|amashu|ishu/.test(v)) return 'cabbage';
    if (/carrot|karoti/.test(v)) return 'carrot';
    return null;
  }

  /** Writes one sub-chapter with our own models (ML service /v1/lesson). */
  private async writeLessonWithMenya(
    lessonId: string,
    input: {
      courseTitle: string;
      moduleTitle: string;
      lessonTitle: string;
      lessonHint: string | null;
      crop: string | null;
      language: Language;
      minutes: number;
    },
  ): Promise<boolean> {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const wordTarget = lessonWordTarget(input.minutes, true);
        const lesson = await this.chat.menyaLesson({
          ...input,
          language: input.language === Language.en ? 'en' : 'rw',
          wordTarget,
        });
        const polished = await this.finalizeLessonBody({
          language: input.language,
          lessonTitle: input.lessonTitle,
          wordTarget,
          body: lesson.body,
          summary: lesson.summary,
          objectives: lesson.objectives,
        });
        await this.prisma.lesson.update({
          where: { id: lessonId },
          data: {
            mainContent: polished.body,
            ...(polished.summary ? { description: polished.summary.slice(0, 2000) } : {}),
            ...(polished.objectives.length ? { learningObjectives: polished.objectives } : {}),
          },
        });
        const sources = lesson.sources.map((s) => `${s.source} p.${s.page}`).join('; ');
        this.logger.log(
          `Lesson "${input.lessonTitle}" written by ${lesson.engine} from: ${sources}` +
            (lesson.review_notes.length ? ` | review: ${lesson.review_notes.join(' ')}` : ''),
        );
        return true;
      } catch (error) {
        this.logger.warn(
          `Menya lesson attempt ${attempt} failed for "${input.lessonTitle}": ${(error as Error).message}`,
        );
      }
    }
    return false;
  }

  private async writeLessonWithRetry(input: {
    courseTitle: string;
    brief: string;
    moduleTitle: string;
    lessonTitle: string;
    lessonDescription: string | null;
    language: Language;
    minutes: number;
  }): Promise<{ body: string; summary: string; objectives: string[] } | null> {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const content = await this.writeLesson(input, attempt);
        if (content?.body?.trim()) return content;
      } catch (error) {
        this.logger.warn(
          `Lesson write attempt ${attempt} failed for "${input.lessonTitle}": ${(error as Error).message}`,
        );
        if (attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 15_000));
        }
      }
    }
    return null;
  }

  private async writeLesson(
    input: {
      courseTitle: string;
      brief: string;
      moduleTitle: string;
      lessonTitle: string;
      lessonDescription: string | null;
      language: Language;
      minutes: number;
    },
    attempt: number,
  ): Promise<{ body: string; summary: string; objectives: string[] } | null> {
    const wordTarget = lessonWordTarget(input.minutes, false);
    const raw = await this.chat.complete(
      [
        {
          role: 'system',
          content:
            input.language === Language.en
              ? 'You write clear agricultural lesson text for Rwandan farmers. Never invent chemical doses. Reply with compact JSON only.'
              : 'Wandika amasomo y’ubuhinzi mu Kinyarwanda GUSA (nta magambo y’Icyongereza). Koresha amagambo yoroshye, intambwe z’ibikorwa, n’urugero rw’umuhinzi wo mu Rwanda. Ntushiremo ingano z’imiti. Subiza JSON yuzuye gusa.',
        },
        {
          role: 'user',
          content: `Course: ${input.courseTitle}
Brief: ${input.brief.slice(0, 400)}
Module: ${input.moduleTitle}
Lesson: ${input.lessonTitle}
Lesson hint: ${(input.lessonDescription || 'n/a').slice(0, 220)}
Language: ${input.language === Language.en ? 'English only' : 'Kinyarwanda only (rw)'}
Target length: about ${wordTarget} words (attempt ${attempt})

Return ONLY valid JSON (no markdown fences, no commentary):
{"summary":"1-2 sentences in the lesson language","objectives":["3 or 4 objectives in the lesson language"],"body":"the full lesson, formatted as described below"}

${lessonBodyFormat(input.language)}`,
        },
      ],
      { maxTokens: attempt === 1 ? 1800 : 2200, temperature: 0.25 },
    );
    if (!raw) return null;
    return this.parseLessonPayload(raw);
  }

  /** Prefer JSON; fall back to extracting a body field or using the raw markdown. */
  private parseLessonPayload(
    raw: string,
  ): { body: string; summary: string; objectives: string[] } | null {
    const cleaned = raw
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();

    const candidates = [cleaned];
    const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced?.[1]) candidates.unshift(fenced[1].trim());
    const braced = cleaned.match(/\{[\s\S]*\}/);
    if (braced?.[0]) candidates.push(braced[0]);

    for (const candidate of candidates) {
      try {
        const parsed = JSON.parse(candidate) as {
          summary?: string;
          objectives?: string[];
          body?: string;
        };
        const body = parsed.body?.trim();
        if (!body) continue;
        return {
          body,
          summary: parsed.summary?.trim() || '',
          objectives: Array.isArray(parsed.objectives)
            ? parsed.objectives.map((item) => String(item).trim()).filter(Boolean).slice(0, 6)
            : [],
        };
      } catch {
        // try next strategy
      }
    }

    const bodyMatch = cleaned.match(/"body"\s*:\s*"((?:\\.|[^"\\])*)"/);
    if (bodyMatch?.[1]) {
      try {
        const body = JSON.parse(`"${bodyMatch[1]}"`) as string;
        if (body.trim()) return { body: body.trim(), summary: '', objectives: [] };
      } catch {
        // fall through
      }
    }

    // Truncated JSON: salvage whatever text followed "body".
    const salvage = cleaned.match(/"body"\s*:\s*"([\s\S]+)/);
    if (salvage?.[1]) {
      const body = salvage[1]
        .replace(/\\n/g, '\n')
        .replace(/\\"/g, '"')
        .replace(/\\t/g, '\t')
        .replace(/"\s*,?\s*"objectives"[\s\S]*$/i, '')
        .replace(/"\s*\}\s*$/i, '')
        .trim();
      if (body.length > 80) return { body, summary: '', objectives: [] };
    }

    // Plain markdown fallback when the model ignored JSON instructions.
    if (!cleaned.startsWith('{') && cleaned.length > 80) {
      return { body: cleaned, summary: '', objectives: [] };
    }

    return null;
  }

  private async finalizeLessonBody(input: {
    language: Language;
    lessonTitle: string;
    wordTarget: number;
    body: string;
    summary: string;
    objectives: string[];
  }): Promise<{ body: string; summary: string; objectives: string[] }> {
    let body = sanitizeLessonMarkdown(input.body);
    let summary = input.summary?.trim() ?? '';
    let objectives = input.objectives ?? [];

    if (input.language === Language.rw) {
      const rewritten = await this.chat.rewriteLessonKinyarwanda({
        lessonTitle: input.lessonTitle,
        wordTarget: input.wordTarget,
        body,
      });
      if (rewritten?.trim()) {
        body = sanitizeLessonMarkdown(rewritten.trim());
      }
    }

    if (input.language === Language.rw && hasEnglishLeak(body)) {
      this.logger.warn(`Lesson "${input.lessonTitle}" still has English after polish`);
    }

    return { body, summary, objectives };
  }
}
