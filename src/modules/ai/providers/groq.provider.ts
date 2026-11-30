import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AiProviderError,
  type AiGenerationInput,
  type AiGenerationResult,
  type AiProvider,
} from '../orchestration/ai.interfaces';

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';

/**
 * Free-tier chat provider (Groq OpenAI-compatible API).
 * Credentials come only from GROQ_API_KEY — never from model records or the browser.
 * Swap this provider later without changing orchestrator contracts.
 */
@Injectable()
export class GroqAiProvider implements AiProvider {
  readonly id = 'groq';
  private readonly logger = new Logger(GroqAiProvider.name);

  constructor(private readonly config: ConfigService) {}

  get isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  private get apiKey(): string {
    return (this.config.get<string>('GROQ_API_KEY') ?? process.env.GROQ_API_KEY ?? '').trim();
  }

  async generate(input: AiGenerationInput): Promise<AiGenerationResult> {
    const key = this.apiKey;
    if (!key) {
      throw new AiProviderError(
        'GROQ_API_KEY is not set. Add a free Groq key to the backend .env.',
        false,
        'AI_PROVIDER_NOT_CONFIGURED',
      );
    }

    const configured =
      (this.config.get<string>('GROQ_MODEL') ?? process.env.GROQ_MODEL ?? '').trim() ||
      input.model.modelName ||
      'qwen/qwen3.8-27b';
    const candidates = [
      ...new Set(
        [configured, 'qwen/qwen3.8-27b', 'openai/gpt-oss-20b', 'openai/gpt-oss-120b'].filter(
          Boolean,
        ),
      ),
    ].filter((model) => !/llama-3\.[13]|llama-3\.3-70b/i.test(model));
    const temperature =
      typeof input.parameters?.['temperature'] === 'number'
        ? (input.parameters['temperature'] as number)
        : 0.4;
    const maxTokens =
      input.model.maxOutputTokens ??
      (typeof input.parameters?.['maxOutputTokens'] === 'number'
        ? (input.parameters['maxOutputTokens'] as number)
        : 2048);

    const messages = [
      { role: 'system' as const, content: input.prompt.system },
      ...input.prompt.messages.map((turn) => ({
        role: turn.role,
        content: turn.content,
      })),
    ];

    let lastError = 'Groq request failed';
    for (const model of candidates) {
      try {
        return await this.completeOnce({ key, model, messages, temperature, maxTokens });
      } catch (error) {
        lastError = (error as Error).message;
        this.logger.warn(`Groq model ${model} failed: ${lastError}`);
        if (
          !/does not exist|do not have access|model_not_found|404|rate limit|429|request too large|payload too large/i.test(
            lastError,
          )
        ) {
          const retryable =
            error instanceof AiProviderError ? error.retryable : /timeout|429|5\d\d/i.test(lastError);
          throw error instanceof AiProviderError
            ? error
            : new AiProviderError(lastError, retryable);
        }
      }
    }
    throw new AiProviderError(lastError, false);
  }

  private async completeOnce(input: {
    key: string;
    model: string;
    messages: { role: string; content: string }[];
    temperature: number;
    maxTokens: number;
  }): Promise<AiGenerationResult> {
    let response: Response;
    try {
      response = await fetch(GROQ_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${input.key}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: input.model,
          messages: input.messages,
          temperature: input.temperature,
          max_tokens: input.maxTokens,
        }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      throw new AiProviderError(`Groq request failed: ${(error as Error).message}`, true);
    }

    const raw = (await response.json().catch(() => ({}))) as {
      error?: { message?: string };
      choices?: { message?: { content?: string; reasoning?: string } }[];
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
      };
    };

    if (!response.ok) {
      const message = raw.error?.message ?? `Groq HTTP ${response.status}`;
      const retryable = response.status === 429 || response.status >= 500;
      throw new AiProviderError(message, retryable);
    }

    const message = raw.choices?.[0]?.message;
    const content = (message?.content || message?.reasoning || '').trim();
    if (!content) {
      throw new AiProviderError('Groq returned an empty completion', true);
    }

    return {
      content,
      usage: {
        inputTokens: raw.usage?.prompt_tokens,
        outputTokens: raw.usage?.completion_tokens,
        totalTokens: raw.usage?.total_tokens,
      },
    };
  }
}
