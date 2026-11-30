import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };

/** Models known to work on current Groq free-tier keys (ordered preference). */
const GROQ_MODEL_CANDIDATES = [
  'qwen/qwen3.8-27b',
  'openai/gpt-oss-20b',
  'openai/gpt-oss-120b',
] as const;

/**
 * Lightweight chat client for teaching / course generation outside the BullMQ
 * assistant pipeline. Prefers Groq (free), then Gemini (free), then returns null
 * so callers can fall back to templates.
 */
@Injectable()
export class FreeChatClient {
  private readonly logger = new Logger(FreeChatClient.name);

  constructor(private readonly config: ConfigService) {}

  get providerLabel(): string | null {
    if (this.groqKey) return 'groq';
    if (this.geminiKey) return 'gemini';
    return null;
  }

  private get groqKey(): string {
    return (this.config.get<string>('GROQ_API_KEY') ?? process.env.GROQ_API_KEY ?? '').trim();
  }

  private get geminiKey(): string {
    return (
      this.config.get<string>('GEMINI_API_KEY') ??
      process.env.GEMINI_API_KEY ??
      process.env.GOOGLE_API_KEY ??
      ''
    ).trim();
  }

  private groqModels(): string[] {
    const preferred = (
      this.config.get<string>('GROQ_MODEL') ??
      process.env.GROQ_MODEL ??
      GROQ_MODEL_CANDIDATES[0]
    ).trim();
    return [
      ...new Set(
        [preferred, ...GROQ_MODEL_CANDIDATES].filter(
          (model) => Boolean(model) && !/llama-3\.[13]|llama-3\.3-70b/i.test(model),
        ),
      ),
    ];
  }

  /**
   * Kinyarwanda-facing text (farmer answers, quiz questions): Gemini writes far better
   * Kinyarwanda than the Groq models, so use it first when a key exists.
   */
  async completePreferGemini(
    messages: ChatMessage[],
    options?: { maxTokens?: number; temperature?: number },
    model?: string | null,
  ) {
    if (this.geminiKey) {
      try {
        return await this.gemini(messages, options, model ?? undefined);
      } catch (error) {
        this.logger.warn(`Gemini (Kinyarwanda) failed, falling back: ${(error as Error).message}`);
      }
    }
    if (this.groqKey) return this.groq(messages, options);
    return null;
  }

  async complete(messages: ChatMessage[], options?: { maxTokens?: number; temperature?: number }) {
    if (this.groqKey) return this.groq(messages, options);
    if (this.geminiKey) return this.gemini(messages, options);
    return null;
  }

  private async groq(
    messages: ChatMessage[],
    options?: { maxTokens?: number; temperature?: number },
  ): Promise<string> {
    let lastError = 'Groq request failed';
    for (const model of this.groqModels()) {
      try {
        const content = await this.groqOnce(model, messages, options);
        if (content) return content;
        lastError = `Groq model ${model} returned empty content`;
      } catch (error) {
        lastError = (error as Error).message;
        this.logger.warn(`Groq model ${model} failed: ${lastError}`);
        // Try next candidate when the model is missing, inaccessible, or rate-limited.
        if (
          !/does not exist|do not have access|model_not_found|404|rate limit|429|request too large|payload too large/i.test(
            lastError,
          )
        ) {
          throw error;
        }
      }
    }
    throw new Error(lastError);
  }

  private async groqOnce(
    model: string,
    messages: ChatMessage[],
    options?: { maxTokens?: number; temperature?: number },
  ): Promise<string> {
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.groqKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: options?.temperature ?? 0.4,
        max_tokens: options?.maxTokens ?? 2500,
      }),
      signal: AbortSignal.timeout(90_000),
    });
    const raw = (await response.json().catch(() => ({}))) as {
      error?: { message?: string };
      choices?: { message?: { content?: string; reasoning?: string } }[];
    };
    if (!response.ok) {
      throw new Error(raw.error?.message ?? `Groq HTTP ${response.status}`);
    }
    const message = raw.choices?.[0]?.message;
    const content = (message?.content || message?.reasoning || '').trim();
    if (!content) throw new Error('Groq returned empty content');
    return content;
  }

  private async gemini(
    messages: ChatMessage[],
    options?: { maxTokens?: number; temperature?: number },
    modelOverride?: string,
  ): Promise<string> {
    const model = modelOverride || process.env.GEMINI_MODEL?.trim() || 'gemini-2.0-flash';
    const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
    const contents = messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(this.geminiKey)}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: system ? { parts: [{ text: system }] } : undefined,
        contents,
        generationConfig: {
          temperature: options?.temperature ?? 0.4,
          maxOutputTokens: options?.maxTokens ?? 2500,
        },
      }),
      signal: AbortSignal.timeout(90_000),
    });
    const raw = (await response.json().catch(() => ({}))) as {
      error?: { message?: string };
      candidates?: { content?: { parts?: { text?: string }[] } }[];
    };
    if (!response.ok) {
      this.logger.warn(`Gemini chat failed: ${raw.error?.message ?? response.status}`);
      throw new Error(raw.error?.message ?? `Gemini HTTP ${response.status}`);
    }
    const content = raw.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('').trim();
    if (!content) throw new Error('Gemini returned empty content');
    return content;
  }
}
