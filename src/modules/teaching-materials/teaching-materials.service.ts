import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  Language,
  Prisma,
  RecordStatus,
  TeachingMaterialStatus,
} from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { FreeChatClient } from '../ai/providers/free-chat.client';
import type { AuthenticatedUser } from '../auth/auth.types';
import { cropSummarySelect } from '../crops/crop.lookup';
import { FARMER_ROLES, RoleCode } from '../roles/rbac.constants';
import type {
  CreateTeachingMaterialDto,
  GenerateTeachingMaterialDto,
  GeneratedTeachingDraftDto,
  TeachingMaterialResponseDto,
  TeachingSectionDto,
  UpdateTeachingMaterialDto,
} from './dto/teaching-material.dto';

const materialSelect = {
  id: true,
  title: true,
  topic: true,
  audience: true,
  durationMinutes: true,
  language: true,
  sections: true,
  status: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
  crop: { select: cropSummarySelect },
  groups: {
    select: {
      group: { select: { id: true, name: true } },
    },
  },
} satisfies Prisma.TeachingMaterialSelect;

type MaterialRecord = Prisma.TeachingMaterialGetPayload<{ select: typeof materialSelect }>;

@Injectable()
export class TeachingMaterialsService {
  private readonly logger = new Logger(TeachingMaterialsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly chat: FreeChatClient,
  ) {}

  async generate(dto: GenerateTeachingMaterialDto): Promise<GeneratedTeachingDraftDto> {
    const fallback = this.templateDraft(dto);
    try {
      const ai = await this.generateWithAi(dto, fallback);
      if (ai) return ai;
    } catch (error) {
      this.logger.warn(`Teaching AI generate fell back to template: ${(error as Error).message}`);
    }
    return fallback;
  }

  private async generateWithAi(
    dto: GenerateTeachingMaterialDto,
    fallback: GeneratedTeachingDraftDto,
  ): Promise<GeneratedTeachingDraftDto | null> {
    if (!this.chat.providerLabel) return null;
    const language = fallback.language;
    const raw = await this.chat.complete(
      [
        {
          role: 'system',
          content:
            language === Language.en
              ? 'You help agricultural facilitators in Rwanda prepare safe, practical in-person training. Never invent pesticide or fertilizer doses. Reply with JSON only.'
              : 'Ufasha abafashamyumvire mu Rwanda gutegura inyigisho z’ubuhinzi zitekanye. Ntushiremo ingano z’imiti cyangwa ifumbire. Subiza JSON gusa.',
        },
        {
          role: 'user',
          content: `Create a ${dto.durationMinutes}-minute training outline.
Topic: ${dto.topic}
Audience: ${fallback.audience}
Language: ${language}
Objectives: ${dto.objectives?.trim() || 'practical farm application'}
Extra instructions: ${dto.instructions?.trim() || 'none'}

Return JSON:
{"title":"...","sections":[{"id":"opening","title":"...","kind":"intro","body":"..."},{"id":"objectives","title":"...","kind":"objectives","body":"..."},{"id":"practice","title":"...","kind":"practice","body":"..."},{"id":"discussion","title":"...","kind":"discussion","body":"..."},{"id":"close","title":"...","kind":"close","body":"..."}]}`,
        },
      ],
      { maxTokens: 2200, temperature: 0.35 },
    );
    if (!raw) return null;
    const parsed = this.parseTeachingJson(raw);
    if (!parsed?.sections?.length) return null;
    return {
      ...fallback,
      title: parsed.title?.trim() || fallback.title,
      sections: parsed.sections.map((section, index) => ({
        id: section.id?.trim() || `sec-${index + 1}`,
        title: section.title?.trim() || `Section ${index + 1}`,
        kind: section.kind?.trim() || 'custom',
        body: section.body?.trim() || '',
      })),
    };
  }

  private parseTeachingJson(raw: string): {
    title?: string;
    sections?: { id?: string; title?: string; kind?: string; body?: string }[];
  } | null {
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]) as {
        title?: string;
        sections?: { id?: string; title?: string; kind?: string; body?: string }[];
      };
    } catch {
      return null;
    }
  }

  private templateDraft(dto: GenerateTeachingMaterialDto): GeneratedTeachingDraftDto {
    const language = dto.language ?? Language.rw;
    const audience = (dto.audience ?? 'beginner').trim() || 'beginner';
    const topic = dto.topic.trim();
    const title =
      language === Language.en
        ? `Training: ${topic}`
        : `Inyigisho: ${topic}`;
    const objectives =
      dto.objectives?.trim() ||
      (language === Language.en
        ? 'Farmers leave able to apply the practice safely on their plots.'
        : 'Abahinzi basiga bashobora gukoresha ubu buryo neza mu mirima yabo.');
    const instructions = dto.instructions?.trim();
    const sections: TeachingSectionDto[] =
      language === Language.en
        ? [
            {
              id: 'opening',
              title: 'Opening',
              kind: 'intro',
              body: `Welcome the group. Introduce the topic: ${topic}. Confirm everyone can hear and see the demonstration area.`,
            },
            {
              id: 'objectives',
              title: 'Session objectives',
              kind: 'objectives',
              body: objectives,
            },
            {
              id: 'practice',
              title: 'Practice steps',
              kind: 'practice',
              body:
                instructions ||
                `Walk through the practice for ${topic} step by step. Invite two volunteers to demonstrate while others observe. Do not invent pesticide or fertilizer doses.`,
            },
            {
              id: 'discussion',
              title: 'Discussion',
              kind: 'discussion',
              body: 'Ask what is already working on farmers’ plots and what barriers they face. Capture local examples.',
            },
            {
              id: 'close',
              title: 'Closing and follow-up',
              kind: 'close',
              body: `Summarise the key actions for ${topic}. Agree who will try the practice before the next meeting (${dto.durationMinutes} minute session).`,
            },
          ]
        : [
            {
              id: 'opening',
              title: 'Gutangira',
              kind: 'intro',
              body: `Murisanga abahinzi. Menyesha icyo muziga: ${topic}. Reba ko bose bumva kandi babona aho mwigisha.`,
            },
            {
              id: 'objectives',
              title: 'Intego z’inyigisho',
              kind: 'objectives',
              body: objectives,
            },
            {
              id: 'practice',
              title: 'Intambwe zo gukora',
              kind: 'practice',
              body:
                instructions ||
                `Sobanura intambwe za ${topic} ku buryo bworoshye. Tuma abahinzi babiri bakore n’abandi bareba. Ntushiremo ingano z’imiti cyangwa ifumbire zidafite isoko.`,
            },
            {
              id: 'discussion',
              title: 'Ikiganiro',
              kind: 'discussion',
              body: 'Baza icyo basanzwe bakora neza n’imbogamizi bahura nazo. Andika ingero zabo.',
            },
            {
              id: 'close',
              title: 'Gusoza n’ibikurikiye',
              kind: 'close',
              body: `Subiramo ibikorwa by’ingenzi kuri ${topic}. Muvugane n’uzagerageza imbere y’inama ikurikira (iminota ${dto.durationMinutes}).`,
            },
          ];

    return {
      title,
      topic,
      audience,
      durationMinutes: dto.durationMinutes,
      language,
      cropId: dto.cropId ?? null,
      sections,
    };
  }

  async create(
    dto: CreateTeachingMaterialDto,
    actor: AuthenticatedUser,
  ): Promise<TeachingMaterialResponseDto> {
    this.assertFacilitator(actor);
    const material = await this.prisma.teachingMaterial.create({
      data: {
        title: dto.title.trim(),
        topic: dto.topic.trim(),
        audience: dto.audience.trim(),
        durationMinutes: dto.durationMinutes,
        language: dto.language ?? Language.rw,
        cropId: dto.cropId ?? null,
        sections: dto.sections as unknown as Prisma.InputJsonValue,
        createdById: actor.id,
        status: TeachingMaterialStatus.DRAFT,
      },
      select: materialSelect,
    });
    return toResponse(material);
  }

  async listMine(actor: AuthenticatedUser): Promise<TeachingMaterialResponseDto[]> {
    this.assertFacilitator(actor);
    const rows = await this.prisma.teachingMaterial.findMany({
      where: { createdById: actor.id },
      select: materialSelect,
      orderBy: { updatedAt: 'desc' },
    });
    return rows.map(toResponse);
  }

  async listForMe(actor: AuthenticatedUser): Promise<TeachingMaterialResponseDto[]> {
    if (!actor.roles.some((role) => (FARMER_ROLES as readonly string[]).includes(role))) {
      throw new ForbiddenException('Only farmers can list published materials for their groups');
    }
    const rows = await this.prisma.teachingMaterial.findMany({
      where: {
        status: TeachingMaterialStatus.PUBLISHED,
        groups: {
          some: {
            group: {
              status: RecordStatus.ACTIVE,
              members: { some: { userId: actor.id } },
            },
          },
        },
      },
      select: materialSelect,
      orderBy: { updatedAt: 'desc' },
    });
    return rows.map(toResponse);
  }

  async findOne(id: string, actor: AuthenticatedUser): Promise<TeachingMaterialResponseDto> {
    const material = await this.prisma.teachingMaterial.findUnique({
      where: { id },
      select: materialSelect,
    });
    if (!material) throw new NotFoundException('Teaching material not found');
    await this.assertCanView(material, actor);
    return toResponse(material);
  }

  async update(
    id: string,
    dto: UpdateTeachingMaterialDto,
    actor: AuthenticatedUser,
  ): Promise<TeachingMaterialResponseDto> {
    const existing = await this.requireOwned(id, actor);
    if (existing.status === TeachingMaterialStatus.ARCHIVED) {
      throw new ForbiddenException('Restore the material before editing it');
    }
    const material = await this.prisma.teachingMaterial.update({
      where: { id },
      data: {
        title: dto.title?.trim(),
        topic: dto.topic?.trim(),
        audience: dto.audience?.trim(),
        durationMinutes: dto.durationMinutes,
        language: dto.language,
        cropId: dto.cropId === undefined ? undefined : dto.cropId,
        sections: dto.sections
          ? (dto.sections as unknown as Prisma.InputJsonValue)
          : undefined,
      },
      select: materialSelect,
    });
    return toResponse(material);
  }

  async archive(id: string, actor: AuthenticatedUser): Promise<TeachingMaterialResponseDto> {
    await this.requireOwned(id, actor);
    const material = await this.prisma.teachingMaterial.update({
      where: { id },
      data: { status: TeachingMaterialStatus.ARCHIVED },
      select: materialSelect,
    });
    return toResponse(material);
  }

  async restore(id: string, actor: AuthenticatedUser): Promise<TeachingMaterialResponseDto> {
    const existing = await this.requireOwned(id, actor);
    const status =
      existing.groups.length > 0
        ? TeachingMaterialStatus.PUBLISHED
        : TeachingMaterialStatus.DRAFT;
    const material = await this.prisma.teachingMaterial.update({
      where: { id },
      data: { status },
      select: materialSelect,
    });
    return toResponse(material);
  }

  async publishToGroups(
    id: string,
    groupIds: string[],
    actor: AuthenticatedUser,
  ): Promise<TeachingMaterialResponseDto> {
    await this.requireOwned(id, actor);
    const ownedGroups = await this.prisma.facilitatorGroup.findMany({
      where: {
        facilitatorId: actor.id,
        status: RecordStatus.ACTIVE,
        id: { in: groupIds },
      },
      select: { id: true },
    });
    if (!ownedGroups.length) {
      throw new ForbiddenException('Choose at least one of your active groups');
    }
    const allowed = ownedGroups.map((group) => group.id);
    await this.prisma.$transaction(async (tx) => {
      await tx.teachingMaterialGroup.deleteMany({ where: { materialId: id } });
      await tx.teachingMaterialGroup.createMany({
        data: allowed.map((groupId) => ({
          materialId: id,
          groupId,
          publishedById: actor.id,
        })),
      });
      await tx.teachingMaterial.update({
        where: { id },
        data: { status: TeachingMaterialStatus.PUBLISHED },
      });
    });
    return this.findOne(id, actor);
  }

  private assertFacilitator(actor: AuthenticatedUser) {
    if (!actor.roles.includes(RoleCode.Facilitator) && !actor.roles.includes(RoleCode.Admin)) {
      throw new ForbiddenException('Facilitator role required');
    }
  }

  private async requireOwned(id: string, actor: AuthenticatedUser): Promise<MaterialRecord> {
    this.assertFacilitator(actor);
    const material = await this.prisma.teachingMaterial.findUnique({
      where: { id },
      select: materialSelect,
    });
    if (!material) throw new NotFoundException('Teaching material not found');
    if (
      material.createdById !== actor.id &&
      !actor.roles.includes(RoleCode.Admin)
    ) {
      throw new ForbiddenException('You can only manage your own teaching materials');
    }
    return material;
  }

  private async assertCanView(material: MaterialRecord, actor: AuthenticatedUser) {
    if (material.createdById === actor.id || actor.roles.includes(RoleCode.Admin)) return;
    if (material.status !== TeachingMaterialStatus.PUBLISHED) {
      throw new ForbiddenException('This material is not published');
    }
    const member = await this.prisma.facilitatorGroupMember.findFirst({
      where: {
        userId: actor.id,
        groupId: { in: material.groups.map((row) => row.group.id) },
      },
      select: { groupId: true },
    });
    if (!member) throw new ForbiddenException('This material is not shared with your groups');
  }
}

function toResponse(material: MaterialRecord): TeachingMaterialResponseDto {
  return {
    id: material.id,
    title: material.title,
    topic: material.topic,
    audience: material.audience,
    durationMinutes: material.durationMinutes,
    language: material.language,
    crop: material.crop,
    sections: (material.sections as unknown as TeachingSectionDto[]) ?? [],
    status: material.status,
    groups: material.groups.map((row) => ({ id: row.group.id, name: row.group.name })),
    createdById: material.createdById,
    createdAt: material.createdAt,
    updatedAt: material.updatedAt,
  };
}
