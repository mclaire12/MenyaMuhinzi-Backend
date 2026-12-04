import { Injectable, Logger } from '@nestjs/common';
import { CourseGenerationStatus, Language } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { FreeChatClient } from '../ai/providers/free-chat.client';

/**
 * The lesson body layout. The web app renders it as styled sections (headings, numbered
 * steps, highlighted warnings/tips/key points) and the voice reads only its words, so the
 * structure must stay simple and consistent.
 */
export const LESSON_BODY_FORMAT = `Body format (Markdown, in the lesson language):
- Start with one short introduction paragraph (1-2 sentences). Do not repeat the lesson title.
- Use "## " for 2-3 section headings and "### " only for a sub-heading inside a section.
- Practical procedures: a numbered list ("1. ", "2. ", …), one action per step, in order.
- Other lists: bullets ("- "), one short idea per bullet.
- Paragraphs: at most 3 short sentences, simple words a farmer understands.
- Highlight important information on its own line, starting with exactly one of:
  "> **Icyitonderwa:** " (warning), "> **Inama:** " (tip), "> **Ingenzi:** " (key point), "> **Urugero:** " (practical example)
  (in English: "> **Warning:** ", "> **Tip:** ", "> **Key point:** ", "> **Example:** ").
- Include at least one practical example from Rwandan farming.
- Use **bold** only for a few important words. No tables, images, links, emojis, code or HTML.
- No notes to the reader about formatting, word counts or these instructions.`;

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
  ) {}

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
          await this.prisma.lesson.update({
            where: { id: lesson.id },
            data: {
              mainContent: content.body,
              description: content.summary || lesson.description,
              learningObjectives:
                content.objectives.length > 0 ? content.objectives : lesson.learningObjectives,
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

      await this.prisma.courseGenerationRequest.update({
        where: { id: requestId },
        data: {
          status: CourseGenerationStatus.COMPLETED,
          statusMessage: `Content generated with ${this.chat.providerLabel}. Review the draft course before publishing.`,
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
        const lesson = await this.chat.menyaLesson({
          ...input,
          language: input.language === Language.en ? 'en' : 'rw',
          wordTarget: Math.min(400, Math.max(150, input.minutes * 40)),
        });
        await this.prisma.lesson.update({
          where: { id: lessonId },
          data: {
            mainContent: lesson.body,
            ...(lesson.summary ? { description: lesson.summary.slice(0, 2000) } : {}),
            ...(lesson.objectives.length ? { learningObjectives: lesson.objectives } : {}),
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
    const wordTarget = Math.min(180, Math.max(90, input.minutes * 30));
    const raw = await this.chat.complete(
      [
        {
          role: 'system',
          content:
            input.language === Language.en
              ? 'You write clear agricultural lesson text for Rwandan farmers. Never invent chemical doses. Reply with compact JSON only — keep the body under the word target so the JSON is complete.'
              : 'Wandika amasomo y’ubuhinzi asobanutse ku bahinzi bo mu Rwanda. Ntushiremo ingano z’imiti. Subiza JSON gusa kandi igice cya body kibe gito kugira ngo JSON irangire.',
        },
        {
          role: 'user',
          content: `Course: ${input.courseTitle}
Brief: ${input.brief.slice(0, 400)}
Module: ${input.moduleTitle}
Lesson: ${input.lessonTitle}
Lesson hint: ${(input.lessonDescription || 'n/a').slice(0, 220)}
Language: ${input.language}
Target length: about ${wordTarget} words (attempt ${attempt})

Return ONLY valid JSON (no markdown fences, no commentary):
{"summary":"1-2 sentences","objectives":["obj1","obj2"],"body":"the lesson, formatted as described below"}

${LESSON_BODY_FORMAT}`,
        },
      ],
      // Stay under free-tier OTPM while leaving room for a complete JSON object.
      { maxTokens: attempt === 1 ? 900 : 1100, temperature: 0.25 },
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
}
