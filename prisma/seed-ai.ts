import type { PrismaClient } from '../src/generated/prisma/client';
import {
  AiCapability,
  AiPromptCategory,
  AiRecordStatus,
  Language,
  RecordStatus,
} from '../src/generated/prisma/client';
import { RoleCode } from '../src/modules/roles/rbac.constants';

/**
 * Idempotently seeds a Groq chat model, farmer assistant, system prompt and
 * active model configuration so the free Groq provider can answer once
 * GROQ_API_KEY is set.
 */
export async function seedAi(prisma: PrismaClient): Promise<void> {
  const admin =
    (await prisma.user.findFirst({
      where: { roles: { some: { role: { code: RoleCode.Admin } } } },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    })) ??
    (await prisma.user.findFirst({ select: { id: true }, orderBy: { createdAt: 'asc' } }));
  if (!admin) {
    console.log('No user available to own AI seed records: skipped');
    return;
  }

  const model = await prisma.aiModel.upsert({
    where: {
      provider_modelName_modelVersion: {
        provider: 'groq',
        modelName: 'openai/gpt-oss-20b',
        modelVersion: 'latest',
      },
    },
    update: {
      displayName: 'Groq GPT-OSS 20B (free)',
      status: AiRecordStatus.ACTIVE,
      capabilities: [AiCapability.TEXT_GENERATION],
      supportedLanguages: [Language.rw, Language.en],
      maxOutputTokens: 4096,
      contextWindowTokens: 128000,
    },
    create: {
      provider: 'groq',
      modelName: 'openai/gpt-oss-20b',
      modelVersion: 'latest',
      displayName: 'Groq GPT-OSS 20B (free)',
      capabilities: [AiCapability.TEXT_GENERATION],
      supportedLanguages: [Language.rw, Language.en],
      maxOutputTokens: 4096,
      contextWindowTokens: 128000,
      status: AiRecordStatus.ACTIVE,
      createdById: admin.id,
      versions: {
        create: {
          version: 1,
          snapshot: { provider: 'groq', modelName: 'openai/gpt-oss-20b' },
          changeNote: 'Initial seed',
          changedById: admin.id,
        },
      },
    },
  });

  let prompt = await prisma.aiPromptTemplate.findUnique({ where: { code: 'FARMER_ASSISTANT_SYSTEM' } });
  if (!prompt) {
    prompt = await prisma.aiPromptTemplate.create({
      data: {
        code: 'FARMER_ASSISTANT_SYSTEM',
        name: 'Farmer assistant system prompt',
        description: 'Default system instructions for the MenyaMuhinzi farmer assistant',
        category: AiPromptCategory.AGRICULTURAL_ASSISTANCE,
        language: Language.rw,
        purpose: 'Answer farmer questions safely in Kinyarwanda or English',
        status: AiRecordStatus.ACTIVE,
        createdById: admin.id,
      },
    });
  }

  let promptVersion = await prisma.aiPromptVersion.findFirst({
    where: { templateId: prompt.id },
    orderBy: { versionNumber: 'desc' },
  });
  if (!promptVersion) {
    promptVersion = await prisma.aiPromptVersion.create({
      data: {
        templateId: prompt.id,
        versionNumber: 1,
        content: `Uri umufasha w'ubuhinzi wa MenyaMuhinzi.
- Subiza mu rurimi umuhinzi yakoresheje (Kinyarwanda cyangwa Icyongereza).
- Tanga inama z'ubuhinzi zishoboka mu Rwanda, ku buryo bworoshye.
- Niba udafite amakuru ahagije, emera kandi usabe ibisobanuro.
- Ntugire ingano z'imiti, ifumbire cyangwa ubuvuzi bw'imiti niba zidafite isoko.
- Ntugire inama zishobora kugira ingaruka ku buzima cyangwa ubutaka.`,
        changeNote: 'Initial seed',
        createdById: admin.id,
      },
    });
  }

  if (!prompt.defaultVersionId || prompt.status !== AiRecordStatus.ACTIVE) {
    await prisma.aiPromptTemplate.update({
      where: { id: prompt.id },
      data: {
        status: AiRecordStatus.ACTIVE,
        defaultVersionId: promptVersion.id,
        latestVersionNumber: promptVersion.versionNumber,
      },
    });
  }

  let assistant = await prisma.aiAssistant.findUnique({ where: { code: 'FARMER_GENERAL' } });
  if (!assistant) {
    assistant = await prisma.aiAssistant.create({
      data: {
        code: 'FARMER_GENERAL',
        name: 'Umufasha w’ubuhinzi',
        assistantType: 'GENERAL_AGRICULTURE',
        purpose: 'Help smartphone and basic-phone farmers with crop and learning questions',
        description: 'Default MenyaMuhinzi farmer assistant powered by Groq (free tier).',
        supportedLanguages: [Language.rw, Language.en],
        defaultLanguage: Language.rw,
        allowedRoles: [
          RoleCode.SmartphoneFarmer,
          RoleCode.BasicPhoneFarmer,
          RoleCode.Facilitator,
          RoleCode.Admin,
        ],
        knowledgeAccess: false,
        requireSourceReferences: false,
        status: AiRecordStatus.ACTIVE,
        createdById: admin.id,
        versions: {
          create: {
            version: 1,
            snapshot: { code: 'FARMER_GENERAL' },
            changeNote: 'Initial seed',
            changedById: admin.id,
          },
        },
      },
    });
  } else if (assistant.status !== AiRecordStatus.ACTIVE) {
    assistant = await prisma.aiAssistant.update({
      where: { id: assistant.id },
      data: { status: AiRecordStatus.ACTIVE },
    });
  }

  await prisma.aiAssistantPrompt.upsert({
    where: {
      assistantId_templateId: { assistantId: assistant.id, templateId: prompt.id },
    },
    update: { pinnedVersionId: promptVersion.id, position: 0 },
    create: {
      assistantId: assistant.id,
      templateId: prompt.id,
      pinnedVersionId: promptVersion.id,
      position: 0,
    },
  });

  const activeConfig = await prisma.aiAssistantModelConfiguration.findFirst({
    where: { assistantId: assistant.id, status: RecordStatus.ACTIVE },
  });
  if (!activeConfig) {
    const latest = await prisma.aiAssistantModelConfiguration.findFirst({
      where: { assistantId: assistant.id },
      orderBy: { version: 'desc' },
    });
    await prisma.aiAssistantModelConfiguration.create({
      data: {
        assistantId: assistant.id,
        version: (latest?.version ?? 0) + 1,
        primaryModelId: model.id,
        requiredCapabilities: [AiCapability.TEXT_GENERATION],
        parameters: { temperature: 0.4, maxOutputTokens: 1200 },
        status: RecordStatus.ACTIVE,
        effectiveFrom: new Date(),
        changeNote: 'Seed Groq free model for farmer assistant',
        createdById: admin.id,
      },
    });
  } else if (activeConfig.primaryModelId !== model.id) {
    await prisma.aiAssistantModelConfiguration.update({
      where: { id: activeConfig.id },
      data: { primaryModelId: model.id },
    });
  }
}
