import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AiProviderError,
  type AiGenerationInput,
  type AiGenerationResult,
  type AiProvider,
} from '../orchestration/ai.interfaces';

/**
 * Colab / local MenyaMuhinzi ML service (Qwen3-4B + BGE-M3 + FAISS + NLLB).
 * Credentials and base URL come only from MENYA_RAG_* env — never from model records.
 * Does not call Groq, OpenAI, or Gemini.
 */
@Injectable()
export class MenyaRagAiProvider implements AiProvider {
  readonly id = 'menya-rag';
  private readonly logger = new Logger(MenyaRagAiProvider.name);

  constructor(private readonly config: ConfigService) {}

  get isConfigured(): boolean {
    return Boolean(this.baseUrl);
  }

  private get baseUrl(): string {
    return (
      this.config.get<string>('ai.menyaRagBaseUrl') ??
      this.config.get<string>('MENYA_RAG_BASE_URL') ??
      process.env.MENYA_RAG_BASE_URL ??
      ''
    )
      .trim()
      .replace(/\/+$/, '');
  }

  private get apiKey(): string {
    return (
      this.config.get<string>('ai.menyaRagApiKey') ??
      this.config.get<string>('MENYA_RAG_API_KEY') ??
      process.env.MENYA_RAG_API_KEY ??
      ''
    ).trim();
  }

  private get timeoutMs(): number {
    const raw =
      this.config.get<number>('ai.menyaRagTimeoutMs') ??
      this.config.get<string>('MENYA_RAG_TIMEOUT_MS') ??
      process.env.MENYA_RAG_TIMEOUT_MS;
    const parsed = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 180_000;
  }

  async generate(input: AiGenerationInput): Promise<AiGenerationResult> {
    const base = this.baseUrl;
    if (!base) {
      throw new AiProviderError(
        'MENYA_RAG_BASE_URL is not set. Point it at the Colab / local menya-rag service.',
        false,
        'AI_PROVIDER_NOT_CONFIGURED',
      );
    }

    const question = this.extractQuestion(input);
    if (!question) {
      throw new AiProviderError('No user question found in the assembled prompt', false);
    }

    const language = input.language === 'rw' ? 'rw' : 'en';
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const key = this.apiKey;
    if (key) {
      headers.Authorization = `Bearer ${key}`;
    }

    let response: Response;
    try {
      response = await fetch(`${base}/v1/ask`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ question, language, use_web: false }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const message = `Menya RAG request failed: ${(error as Error).message}`;
      const retryable = /timeout|aborted|network|ECONNREFUSED|ETIMEDOUT|fetch failed/i.test(message);
      this.logger.warn(message);
      throw new AiProviderError(message, retryable);
    }

    const raw = (await response.json().catch(() => ({}))) as {
      answer?: string;
      answer_kin?: string;
      answer_en?: string;
      detail?: string | { message?: string };
      error?: string | { message?: string };
    };

    if (!response.ok) {
      const detail =
        (typeof raw.detail === 'string' ? raw.detail : raw.detail?.message) ??
        (typeof raw.error === 'string' ? raw.error : raw.error?.message) ??
        `Menya RAG HTTP ${response.status}`;
      const retryable = response.status === 429 || response.status >= 500;
      throw new AiProviderError(detail, retryable);
    }

    const content = (
      raw.answer?.trim() ||
      (language === 'rw' ? raw.answer_kin?.trim() : undefined) ||
      raw.answer_en?.trim() ||
      ''
    ).trim();

    if (!content) {
      throw new AiProviderError('Menya RAG returned an empty answer', true);
    }

    return { content };
  }

  private extractQuestion(input: AiGenerationInput): string {
    const turns = input.prompt.messages ?? [];
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const turn = turns[i];
      if (turn?.role === 'user' && turn.content?.trim()) {
        return turn.content.trim();
      }
    }
    return '';
  }
}
