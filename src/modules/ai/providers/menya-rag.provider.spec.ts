import { ConfigService } from '@nestjs/config';
import { Language } from '../../../generated/prisma/client';
import { AiProviderError, type AiGenerationInput } from '../orchestration/ai.interfaces';
import { MenyaRagAiProvider } from './menya-rag.provider';

const baseInput = (): AiGenerationInput => ({
  model: {
    id: 'model-1',
    provider: 'menya-rag',
    modelName: 'Qwen/Qwen3-4B-Instruct-2507',
    modelVersion: 'latest',
    maxOutputTokens: 2048,
  },
  prompt: {
    system: 'You are a farmer assistant.',
    messages: [
      { role: 'user', content: 'Earlier turn' },
      { role: 'assistant', content: 'Prior reply' },
      { role: 'user', content: 'What pests attack cabbage?' },
    ],
    promptVersionIds: [],
    policyVersionIds: [],
    missingVariables: [],
  },
  parameters: null,
  language: Language.en,
  requestId: 'req-1',
});

describe('MenyaRagAiProvider', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  function providerWith(env: Record<string, string | undefined>): MenyaRagAiProvider {
    const config = {
      get: (key: string) => {
        if (key === 'ai.menyaRagBaseUrl') return env.MENYA_RAG_BASE_URL;
        if (key === 'ai.menyaRagApiKey') return env.MENYA_RAG_API_KEY;
        if (key === 'ai.menyaRagTimeoutMs')
          return env.MENYA_RAG_TIMEOUT_MS ? Number(env.MENYA_RAG_TIMEOUT_MS) : undefined;
        return env[key];
      },
    } as unknown as ConfigService;
    return new MenyaRagAiProvider(config);
  }

  it('isConfigured only when MENYA_RAG_BASE_URL is set', () => {
    expect(providerWith({}).isConfigured).toBe(false);
    expect(providerWith({ MENYA_RAG_BASE_URL: 'http://127.0.0.1:8088' }).isConfigured).toBe(true);
  });

  it('POSTs /v1/ask and maps answer on success', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ answer: 'Cabbage aphids and diamondback moth.' }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const provider = providerWith({
      MENYA_RAG_BASE_URL: 'http://127.0.0.1:8088/',
      MENYA_RAG_API_KEY: 'secret',
    });
    const result = await provider.generate(baseInput());

    expect(result.content).toBe('Cabbage aphids and diamondback moth.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:8088/v1/ask');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer secret');
    expect(JSON.parse(init.body as string)).toEqual({
      question: 'What pests attack cabbage?',
      language: 'en',
      use_web: false,
    });
  });

  it('prefers answer_kin for rw when answer is missing', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ answer_kin: 'Inyama zibasira amashu.', answer_en: 'Pests.' }),
    }) as unknown as typeof fetch;

    const provider = providerWith({ MENYA_RAG_BASE_URL: 'http://127.0.0.1:8088' });
    const input = baseInput();
    input.language = Language.rw;
    const result = await provider.generate(input);
    expect(result.content).toBe('Inyama zibasira amashu.');
  });

  it('throws retryable AiProviderError on HTTP 503', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ detail: 'GPU cold start' }),
    }) as unknown as typeof fetch;

    const provider = providerWith({ MENYA_RAG_BASE_URL: 'http://127.0.0.1:8088' });
    await expect(provider.generate(baseInput())).rejects.toMatchObject({
      name: 'AiProviderError',
      retryable: true,
      message: 'GPU cold start',
    } satisfies Partial<AiProviderError>);
  });

  it('throws non-retryable AiProviderError when base URL is missing', async () => {
    const provider = providerWith({});
    await expect(provider.generate(baseInput())).rejects.toMatchObject({
      name: 'AiProviderError',
      retryable: false,
      code: 'AI_PROVIDER_NOT_CONFIGURED',
    });
  });
});
