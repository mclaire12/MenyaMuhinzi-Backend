import { Injectable, Logger } from '@nestjs/common';
import { Language, ResourceType } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import {
  MM_VIDEO_SCENES_TITLE,
  buildVideoScenesFromLesson,
  type StoredVideoScene,
} from './lesson-video-scenes';

@Injectable()
export class LessonVideoScenesService {
  private readonly logger = new Logger(LessonVideoScenesService.name);

  constructor(private readonly prisma: PrismaService) {}

  async regenerateForCourse(
    course: {
      crop?: { code: string | null; nameEn: string | null } | null;
      modules: {
        displayOrder: number;
        lessons: { id: string; title: string; mainContent: string | null; displayOrder: number }[];
      }[];
    },
    createdById: string,
    cropKey: string,
  ): Promise<number> {
    let count = 0;
    const modules = [...course.modules].sort((a, b) => a.displayOrder - b.displayOrder);
    for (const [moduleIndex, module] of modules.entries()) {
      const lessons = [...module.lessons].sort((a, b) => a.displayOrder - b.displayOrder);
      for (const [lessonIndex, lesson] of lessons.entries()) {
        const body = lesson.mainContent?.trim();
        if (!body || body.length < 40) continue;
        try {
          const scenes = buildVideoScenesFromLesson({
            lessonId: lesson.id,
            lessonTitle: lesson.title,
            body,
            cropKey,
            moduleOrder: moduleIndex,
            lessonOrder: lessonIndex,
          });
          await this.upsertScenes(lesson.id, scenes, createdById);
          count += 1;
        } catch (error) {
          this.logger.warn(
            `Video scenes for lesson ${lesson.id} (${lesson.title}): ${(error as Error).message}`,
          );
        }
      }
    }
    return count;
  }

  private async upsertScenes(lessonId: string, scenes: StoredVideoScene[], createdById: string) {
    const json = JSON.stringify(scenes);
    if (json.length > 1900) {
      throw new Error('Scene manifest too large for resource description');
    }
    const existing = await this.prisma.lessonResource.findFirst({
      where: { lessonId, title: MM_VIDEO_SCENES_TITLE },
    });
    if (existing) {
      await this.prisma.lessonResource.update({
        where: { id: existing.id },
        data: {
          description: json,
          mimeType: 'application/json',
          resourceType: ResourceType.DOCUMENT,
          contentRef: 'inline:mm-video-scenes',
        },
      });
      return;
    }
    const order =
      ((
        await this.prisma.lessonResource.aggregate({
          where: { lessonId },
          _max: { displayOrder: true },
        })
      )._max.displayOrder ?? -1) + 1;
    await this.prisma.lessonResource.create({
      data: {
        lessonId,
        resourceType: ResourceType.DOCUMENT,
        title: MM_VIDEO_SCENES_TITLE,
        description: json,
        contentRef: 'inline:mm-video-scenes',
        mimeType: 'application/json',
        language: Language.rw,
        displayOrder: order,
        createdById,
      },
    });
  }
}