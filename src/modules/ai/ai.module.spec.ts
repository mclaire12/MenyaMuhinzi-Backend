import { MODULE_METADATA } from '@nestjs/common/constants';

jest.mock('../knowledge/knowledge.module', () => ({
  KnowledgeModule: class KnowledgeModule {},
}));
jest.mock('./orchestration/approved-knowledge.retriever', () => ({
  ApprovedKnowledgeRetriever: class ApprovedKnowledgeRetriever {},
}));
jest.mock('./orchestration/ai-request.worker', () => ({
  AiRequestWorker: class AiRequestWorker {},
}));
jest.mock('./orchestration/ai-orchestrator.service', () => ({
  AiOrchestratorService: class AiOrchestratorService {},
}));

import { AiModule } from './ai.module';
import { AI_PROVIDERS } from './orchestration/ai.interfaces';
import { GroqAiProvider } from './providers/groq.provider';
import { MenyaRagAiProvider } from './providers/menya-rag.provider';

describe('AiModule', () => {
  it('binds AI_PROVIDERS preferring Menya RAG, with Groq as legacy fallback inject', () => {
    const providers = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AiModule) as unknown[];
    const binding = providers.find(
      (provider): provider is { provide: symbol; useFactory: unknown; inject: unknown[] } =>
        typeof provider === 'object' &&
        provider !== null &&
        (provider as { provide?: unknown }).provide === AI_PROVIDERS,
    );
    expect(binding?.inject).toEqual([MenyaRagAiProvider, GroqAiProvider]);
    expect(typeof binding?.useFactory).toBe('function');
  });

  it('useFactory prefers menya-rag when configured and skips Groq', () => {
    const providers = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AiModule) as unknown[];
    const binding = providers.find(
      (provider): provider is {
        provide: symbol;
        useFactory: (rag: MenyaRagAiProvider, groq: GroqAiProvider) => unknown[];
        inject: unknown[];
      } =>
        typeof provider === 'object' &&
        provider !== null &&
        (provider as { provide?: unknown }).provide === AI_PROVIDERS,
    );
    const rag = { isConfigured: true, id: 'menya-rag' } as MenyaRagAiProvider;
    const groq = { isConfigured: true, id: 'groq' } as GroqAiProvider;
    expect(binding?.useFactory(rag, groq)).toEqual([rag]);
  });
});
