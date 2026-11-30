import { MODULE_METADATA } from '@nestjs/common/constants';
import { AiModule } from './ai.module';
import { AI_PROVIDERS } from './orchestration/ai.interfaces';
import { GroqAiProvider } from './providers/groq.provider';

describe('AiModule', () => {
  it('binds AI_PROVIDERS from Groq when a free API key is configured', () => {
    const providers = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AiModule) as unknown[];
    const binding = providers.find(
      (provider): provider is { provide: symbol; useFactory: unknown; inject: unknown[] } =>
        typeof provider === 'object' &&
        provider !== null &&
        (provider as { provide?: unknown }).provide === AI_PROVIDERS,
    );
    expect(binding?.inject).toEqual([GroqAiProvider]);
    expect(typeof binding?.useFactory).toBe('function');
  });
});
