import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AiProviderError,
  type AiGenerationInput,
  type AiGenerationResult,
  type AiProvider,
} from '../orchestration/ai.interfaces';
import { GeminiSpeechService } from './gemini-speech.service';

const API = 'https://generativelanguage.googleapis.com/v1beta';
/** Fastest model with good Kinyarwanda in tests (about 3 s per answer). */
const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const TIMEOUT_MS = 45_000;

/**
 * Farmer assistant answers from Google Gemini (free tier, GEMINI_API_KEY). Gemini Flash
 * writes good Kinyarwanda and English and answers in a few seconds, which a phone call
 * ("baza") needs; the CPU menya-rag service stays as the fallback model.
 *
 * The full assembled prompt is sent: system instructions, safety policies, approved
 * knowledge, the lesson the farmer is on, and the conversation so far.
 */
@Injectable()
export class GeminiAiProvider implements AiProvider {
  readonly id = 'gemini';
  private readonly logger = new Logger(GeminiAiProvider.name);
  /** Some models reject thinkingConfig; remembered after the first refusal. */
  private thinkingSupported = true;

  constructor(
    private readonly config: ConfigService,
    private readonly speech: GeminiSpeechService,
  ) {}

  private get apiKey(): string {
    return (this.config.get<string>('GEMINI_API_KEY') ?? process.env.GEMINI_API_KEY ?? '').trim();
  }

  get isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  /** GEMINI_CHAT_MODEL, else the model record's name, else the newest available Flash. */
  private async modelName(recordName: string): Promise<string> {
    const env = (this.config.get<string>('GEMINI_CHAT_MODEL') ?? process.env.GEMINI_CHAT_MODEL ?? '').trim();
    if (env) return env;
    if (recordName && recordName !== 'auto') return recordName;
    const discovered = await this.speech.textModel().catch(() => null);
    return discovered || DEFAULT_MODEL;
  }

  async generate(input: AiGenerationInput): Promise<AiGenerationResult> {
    const key = this.apiKey;
    if (!key) {
      throw new AiProviderError(
        'GEMINI_API_KEY is not set. Add a free key from Google AI Studio to the backend .env.',
        false,
        'AI_PROVIDER_NOT_CONFIGURED',
      );
    }
    const model = await this.modelName(input.model.modelName);
    const temperature =
      typeof input.parameters?.['temperature'] === 'number'
        ? (input.parameters['temperature'] as number)
        : 0.4;
    const maxOutputTokens =
      (typeof input.parameters?.['maxOutputTokens'] === 'number'
        ? (input.parameters['maxOutputTokens'] as number)
        : undefined) ??
      input.model.maxOutputTokens ??
      1200;

    const languageRule =
      input.language === 'rw'
        ? "\n\nSubiza mu Kinyarwanda gusa, mu magambo yoroshye umuhinzi yumva, mu nteruro ngufi."
        : '\n\nAnswer in clear, simple English with short sentences.';
    const contents = input.prompt.messages
      .filter((turn) => turn.content?.trim())
      .map((turn) => ({
        role: turn.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: turn.content }],
      }));
    if (!contents.length) {
      throw new AiProviderError('No user question found in the assembled prompt', false);
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const generationConfig: Record<string, unknown> = { temperature, maxOutputTokens };
      // No hidden "thinking": faster answers, and the token budget goes to the answer itself.
      if (this.thinkingSupported) generationConfig.thinkingConfig = { thinkingBudget: 0 };

      let response: Response;
      try {
        response = await fetch(`${API}/models/${model}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: `${input.prompt.system}${languageRule}` }] },
            contents,
            generationConfig,
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (error) {
        throw new AiProviderError(`Gemini request failed: ${(error as Error).message}`, true);
      }

      const body = (await response.json().catch(() => ({}))) as {
        error?: { message?: string };
        promptFeedback?: { blockReason?: string };
        candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
      };

      if (!response.ok) {
        const message = body.error?.message ?? `Gemini HTTP ${response.status}`;
        // Some models (e.g. Flash-Lite) reject thinkingConfig with a generic "invalid argument".
        if (response.status === 400 && this.thinkingSupported) {
          this.thinkingSupported = false;
          continue;
        }
        this.logger.warn(`Gemini ${model} failed: ${message}`);
        // Daily free quota used up: retrying cannot help, so the fallback model answers now.
        const quotaGone = response.status === 429 && /quota/i.test(message);
        throw new AiProviderError(
          message,
          !quotaGone && (response.status === 429 || response.status >= 500),
        );
      }

      const text = (body.candidates?.[0]?.content?.parts ?? [])
        .filter((part) => !part.thought && part.text)
        .map((part) => part.text)
        .join('')
        .trim();
      if (!text) {
        const reason = body.promptFeedback?.blockReason ?? body.candidates?.[0]?.finishReason ?? 'empty';
        throw new AiProviderError(`Gemini returned no answer (${reason})`, false);
      }
      return {
        content: text,
        usage: {
          inputTokens: body.usageMetadata?.promptTokenCount,
          outputTokens: body.usageMetadata?.candidatesTokenCount,
          totalTokens: body.usageMetadata?.totalTokenCount,
        },
      };
    }
    throw new AiProviderError('Gemini request failed', false);
  }
}
