import type { ConfigService } from '@nestjs/config';
import { AiProviderError, type AiGenerationInput } from '../orchestration/ai.interfaces';
import { GeminiAiProvider } from './gemini.provider';
import type { GeminiSpeechService } from './gemini-speech.service';

const config = (values: Record<string, string>) =>
  ({ get: (key: string) => values[key] }) as unknown as ConfigService;
const speech = { textModel: async () => 'gemini-9-flash' } as unknown as GeminiSpeechService;

const input = (language: 'rw' | 'en' = 'rw'): AiGenerationInput =>
  ({
    model: { id: 'm', provider: 'gemini', modelName: 'gemini-3.5-flash-lite', modelVersion: 'latest', maxOutputTokens: 2048 },
    prompt: {
      system: 'Uri umufasha w’ubuhinzi.',
      messages: [
        { role: 'user', content: 'Muraho' },
        { role: 'assistant', content: 'Muraho neza' },
        { role: 'user', content: 'Ni ryari nshobora gutera inyanya?' },
      ],
      promptVersionIds: [],
      policyVersionIds: [],
      missingVariables: [],
    },
    parameters: { temperature: 0.3, maxOutputTokens: 900 },
    language,
    requestId: 'r1',
  }) as unknown as AiGenerationInput;

const reply = (status: number, body: unknown) =>
  ({ ok: status < 400, status, json: async () => body }) as Response;

describe('GeminiAiProvider', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it('is configured only with GEMINI_API_KEY', () => {
    expect(new GeminiAiProvider(config({}), speech).isConfigured).toBe(false);
    expect(new GeminiAiProvider(config({ GEMINI_API_KEY: 'k' }), speech).isConfigured).toBe(true);
  });

  it('sends the assembled prompt and history, asks for Kinyarwanda, and returns the answer', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      reply(200, {
        candidates: [{ content: { parts: [{ text: 'Tera inyanya mu ' }, { text: 'Gashyantare.' }] } }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
      }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    const result = await new GeminiAiProvider(config({ GEMINI_API_KEY: 'k' }), speech).generate(input());

    expect(result).toEqual({
      content: 'Tera inyanya mu Gashyantare.',
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/models/gemini-3.5-flash-lite:generateContent');
    const body = JSON.parse(init.body as string);
    expect(body.systemInstruction.parts[0].text).toContain('Subiza mu Kinyarwanda gusa');
    expect(body.contents.map((c: { role: string }) => c.role)).toEqual(['user', 'model', 'user']);
    expect(body.generationConfig).toMatchObject({ temperature: 0.3, maxOutputTokens: 900 });
  });

  it('retries without thinkingConfig when the model refuses it', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(reply(400, { error: { message: 'Request contains an invalid argument.' } }))
      .mockResolvedValueOnce(reply(200, { candidates: [{ content: { parts: [{ text: 'Yego' }] } }] }));
    global.fetch = fetchMock as unknown as typeof fetch;
    const result = await new GeminiAiProvider(config({ GEMINI_API_KEY: 'k' }), speech).generate(input('en'));

    expect(result.content).toBe('Yego');
    const second = JSON.parse((fetchMock.mock.calls[1] as [string, RequestInit])[1].body as string);
    expect(second.generationConfig.thinkingConfig).toBeUndefined();
  });

  it('retries short rate limits, but hands over to the fallback when the daily quota is gone', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue(reply(429, { error: { message: 'Too many requests' } })) as unknown as typeof fetch;
    await expect(
      new GeminiAiProvider(config({ GEMINI_API_KEY: 'k' }), speech).generate(input()),
    ).rejects.toMatchObject({ retryable: true });
    global.fetch = jest
      .fn()
      .mockResolvedValue(
        reply(429, { error: { message: 'You exceeded your current quota' } }),
      ) as unknown as typeof fetch;
    await expect(
      new GeminiAiProvider(config({ GEMINI_API_KEY: 'k' }), speech).generate(input()),
    ).rejects.toMatchObject({ retryable: false });
    await expect(new GeminiAiProvider(config({}), speech).generate(input())).rejects.toBeInstanceOf(
      AiProviderError,
    );
  });
});
