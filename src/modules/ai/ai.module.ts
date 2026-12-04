import { Module } from '@nestjs/common';
import { KnowledgeModule } from '../knowledge/knowledge.module';
import { AiAssistantsService } from './assistants/ai-assistants.service';
import {
  AdminAiAssistantsController,
  AdminAiModelConfigurationsController,
  AdminAiModelsController,
} from './controllers/admin-ai-config.controller';
import {
  AdminAiOversightController,
  AdminAiPromptsController,
  AdminAiSafetyPoliciesController,
  AdminAiUsageController,
} from './controllers/admin-ai-content.controller';
import {
  AiAssistantsController,
  AiConversationsController,
  AiRequestsController,
} from './controllers/ai.controller';
import { AiConversationsService } from './conversations/ai-conversations.service';
import { AiRequestsService } from './conversations/ai-requests.service';
import { AiModelConfigurationsService } from './models/ai-model-configurations.service';
import { AiModelsService } from './models/ai-models.service';
import { AiOrchestratorService } from './orchestration/ai-orchestrator.service';
import { AiProviderRegistry } from './orchestration/ai-provider.registry';
import { AiRequestWorker } from './orchestration/ai-request.worker';
import {
  AI_PROVIDERS,
  CONTEXT_BUILDER,
  KNOWLEDGE_RETRIEVER,
  PROMPT_ASSEMBLER,
  RESPONSE_VALIDATOR,
  type AiProvider,
} from './orchestration/ai.interfaces';
import { ApprovedKnowledgeRetriever } from './orchestration/approved-knowledge.retriever';
import { DefaultContextBuilder } from './orchestration/context-builder';
import { TemplatePromptAssembler } from './orchestration/prompt-assembler';
import { BasicResponseValidator } from './orchestration/response-validator';
import { FreeChatClient } from './providers/free-chat.client';
import { GeminiSpeechService } from './providers/gemini-speech.service';
import { GeminiAiProvider } from './providers/gemini.provider';
import { GroqAiProvider } from './providers/groq.provider';
import { MenyaRagAiProvider } from './providers/menya-rag.provider';
import { AiPromptsService } from './prompts/ai-prompts.service';
import { AiSafetyPoliciesService } from './safety/ai-safety-policies.service';
import { AiUsageService } from './usage/ai-usage.service';

@Module({
  imports: [KnowledgeModule],
  controllers: [
    AdminAiAssistantsController,
    AdminAiModelsController,
    AdminAiModelConfigurationsController,
    AdminAiPromptsController,
    AdminAiSafetyPoliciesController,
    AdminAiUsageController,
    AdminAiOversightController,
    AiAssistantsController,
    AiConversationsController,
    AiRequestsController,
  ],
  providers: [
    AiAssistantsService,
    AiModelsService,
    AiModelConfigurationsService,
    AiPromptsService,
    AiSafetyPoliciesService,
    AiConversationsService,
    AiRequestsService,
    AiUsageService,
    AiProviderRegistry,
    AiOrchestratorService,
    AiRequestWorker,
    MenyaRagAiProvider,
    GroqAiProvider,
    GeminiAiProvider,
    FreeChatClient,
    GeminiSpeechService,
    {
      provide: AI_PROVIDERS,
      useFactory: (
        rag: MenyaRagAiProvider,
        groq: GroqAiProvider,
        gemini: GeminiAiProvider,
      ): AiProvider[] => {
        const providers: AiProvider[] = [];
        // Gemini (GEMINI_API_KEY): fast Kinyarwanda/English answers. Which model answers is
        // chosen by the assistant's model configuration (primary, then fallback).
        if (gemini.isConfigured) providers.push(gemini);
        if (rag.isConfigured) providers.push(rag); // Colab first
        // Do NOT bind Groq when menya-rag is configured — user wants Colab only
        else if (groq.isConfigured) providers.push(groq); // legacy fallback only if Colab URL unset
        return providers;
      },
      inject: [MenyaRagAiProvider, GroqAiProvider, GeminiAiProvider],
    },
    { provide: KNOWLEDGE_RETRIEVER, useClass: ApprovedKnowledgeRetriever },
    { provide: CONTEXT_BUILDER, useClass: DefaultContextBuilder },
    { provide: PROMPT_ASSEMBLER, useClass: TemplatePromptAssembler },
    { provide: RESPONSE_VALIDATOR, useClass: BasicResponseValidator },
  ],
  exports: [AiOrchestratorService, AiConversationsService, FreeChatClient, GeminiSpeechService],
})
export class AiModule {}
