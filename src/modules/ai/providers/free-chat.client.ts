import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };

export interface MenyaLesson {
  body: string;
  summary: string;
  objectives: string[];
  body_en: string;
  review_notes: string[];
  sources: { source: string; page: number | string; crop?: string; score?: number }[];
  engine: string;
}

/** Models known to work on current Groq free-tier keys (ordered preference). */
const GROQ_MODEL_CANDIDATES = [
  'qwen/qwen3.8-27b',
  'openai/gpt-oss-20b',
  'openai/gpt-oss-120b',
] as const;

/**
 * Lightweight chat client for teaching / course generation outside the BullMQ
 * assistant pipeline. Prefers the Colab menya-rag service when configured, then
 * legacy Groq/Gemini only if MENYA_RAG_BASE_URL is unset, else null (templates).
 */
@Injectable()
export class FreeChatClient {
  private readonly logger = new Logger(FreeChatClient.name);

  constructor(private readonly config: ConfigService) {}

  get providerLabel(): string | null {
    if (this.menyaRagBaseUrl) return 'MenyaMuhinzi models (Qwen3-4B + NLLB, approved knowledge base)';
    if (this.groqKey) return 'groq';
    if (this.geminiKey) return 'gemini';
    return null;
  }

  private get menyaRagBaseUrl(): string {
    return (
      this.config.get<string>('ai.menyaRagBaseUrl') ??
      process.env.MENYA_RAG_BASE_URL ??
      ''
    )
      .trim()
      .replace(/\/+$/, '');
  }

  private get menyaRagApiKey(): string {
    return (
      this.config.get<string>('ai.menyaRagApiKey') ??
      process.env.MENYA_RAG_API_KEY ??
      ''
    ).trim();
  }

  private get menyaRagTimeoutMs(): number {
    const raw =
      this.config.get<number>('ai.menyaRagTimeoutMs') ?? process.env.MENYA_RAG_TIMEOUT_MS;
    const parsed = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 180_000;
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
    if (this.menyaRagBaseUrl) {
      try {
        return await this.menyaRag(messages, 'rw');
      } catch (error) {
        this.logger.warn(`Menya RAG (Kinyarwanda) failed: ${(error as Error).message}`);
        return null;
      }
    }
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
    if (this.menyaRagBaseUrl) {
      try {
        return await this.menyaRag(messages, 'en');
      } catch (error) {
        this.logger.warn(`Menya RAG failed: ${(error as Error).message}`);
        return null;
      }
    }
    if (this.groqKey) return this.groq(messages, options);
    if (this.geminiKey) return this.gemini(messages, options);
    return null;
  }

  /**
   * Rewrites lesson markdown in Kinyarwanda only. Uses Gemini/Groq directly — not the farmer Q&A RAG endpoint.
   */
  async rewriteLessonKinyarwanda(input: {
    lessonTitle: string;
    wordTarget: number;
    body: string;
  }): Promise<string | null> {
    const messages: ChatMessage[] = [
      {
        role: 'system',
        content:
          'Wandika no gukosora amasomo y\'ubuhinzi mu Kinyarwanda GUSA. Nta magambo y\'Icyongereza (keretse cm, kg, L, % n\'imibare). ' +
          'Komeza imiterere ya Markdown: igice cy\'intangiriro, amagambo "## ", intambwe zanditse "1. ", bullet "- ", n\'amagambo ' +
          '> **Icyitonderwa:**, > **Inama:**, > **Urugero:**, > **Ingenzi:**. ' +
          'Siba interuro zisubiramo; ongeraho ibisobanuro by\'ingirakamaro n\'intambwe z\'ibikorwa ku muhinzi wo mu Rwanda. ' +
          'Ntushiremo izina ry\'imiti cyangwa ingano y\'ifumbire yihariye ku murima. ' +
          'Simbura amazina y\'icyongereza y\'ibimera (urugero: parsley, fennel, stew) mu Kinyarwanda. ' +
          'Urasabwa kurangiza isomo ryuzuye — ntitureke interuro zidasanzwe.',
      },
      {
        role: 'user',
        content: `Isomo: ${input.lessonTitle}
Uburebure bugenewe: nibura interuro ${Math.max(12, Math.round(input.wordTarget / 35))} cyangwa amagambo ~${input.wordTarget}.

Andika URUPAPURO rw'isomo ryanozwe (nta JSON):

${input.body.slice(0, 12_000)}`,
      },
    ];
    if (this.geminiKey) {
      try {
        return await this.gemini(messages, { maxTokens: 2400, temperature: 0.35 });
      } catch (error) {
        this.logger.warn(`Gemini lesson rewrite failed: ${(error as Error).message}`);
      }
    }
    if (this.groqKey) return this.groq(messages, { maxTokens: 2000, temperature: 0.3 });
    return null;
  }

  /** True when the MenyaMuhinzi ML service (our Qwen3-4B + NLLB + MMS voice) is configured. */
  get menyaConfigured(): boolean {
    return Boolean(this.menyaRagBaseUrl);
  }

  private menyaHeaders(): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.menyaRagApiKey) headers.Authorization = `Bearer ${this.menyaRagApiKey}`;
    return headers;
  }

  /**
   * One sub-chapter written by the ML service from the approved knowledge index
   * (Qwen3-4B), translated to Kinyarwanda by NLLB + the MenyaMuhinzi glossary.
   */
  async menyaLesson(input: {
    courseTitle: string;
    moduleTitle: string;
    lessonTitle: string;
    lessonHint: string | null;
    crop: string | null;
    language: 'rw' | 'en';
    wordTarget: number;
  }): Promise<MenyaLesson> {
    // Same lesson logic on the ZeroGPU lesson writer first (seconds instead of minutes); the CPU
    // ML service below stays the fallback.
    if (this.lessonGpuUrl) {
      try {
        return await this.menyaLessonGpu(input);
      } catch (error) {
        this.logger.warn(`GPU lesson writer failed, using the CPU ML service: ${(error as Error).message}`);
      }
    }
    return this.menyaLessonCpu(input);
  }

  /** True when lessons go to the ZeroGPU lesson writer (several can run at the same time). */
  get lessonGpuConfigured(): boolean {
    return Boolean(this.lessonGpuUrl);
  }

  private get lessonGpuUrl(): string {
    return (process.env.MENYA_LESSON_GPU_URL ?? '').trim().replace(/\/$/, '');
  }

  private lessonPayload(input: Parameters<FreeChatClient['menyaLesson']>[0]) {
    return {
      course_title: input.courseTitle.slice(0, 300),
      module_title: input.moduleTitle.slice(0, 300),
      lesson_title: input.lessonTitle.slice(0, 300),
      lesson_hint: input.lessonHint?.slice(0, 1000) || null,
      crop: input.crop,
      language: input.language,
      word_target: input.wordTarget,
    };
  }

  private normalizeLesson(raw: Partial<MenyaLesson>): MenyaLesson {
    if (!raw.body?.trim()) throw new Error('Menya lesson writer returned an empty lesson');
    return {
      body: raw.body.trim(),
      summary: raw.summary?.trim() ?? '',
      objectives: Array.isArray(raw.objectives) ? raw.objectives : [],
      body_en: raw.body_en ?? '',
      review_notes: Array.isArray(raw.review_notes) ? raw.review_notes : [],
      sources: Array.isArray(raw.sources) ? raw.sources : [],
      engine: raw.engine ?? 'menyamuhinzi',
    };
  }

  /** Gradio API of the ZeroGPU Space; the HF token makes the call use the PRO GPU quota. */
  private async menyaLessonGpu(input: Parameters<FreeChatClient['menyaLesson']>[0]): Promise<MenyaLesson> {
    const token = (process.env.MENYA_LESSON_HF_TOKEN ?? '').trim();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const request = JSON.stringify({ ...this.lessonPayload(input), api_key: this.menyaRagApiKey || undefined });
    const submit = await fetch(`${this.lessonGpuUrl}/gradio_api/call/write_lesson`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ data: [request] }),
      signal: AbortSignal.timeout(60_000),
    });
    const queued = (await submit.json().catch(() => ({}))) as { event_id?: string };
    if (!submit.ok || !queued.event_id) throw new Error(`submit HTTP ${submit.status}`);
    const stream = await fetch(`${this.lessonGpuUrl}/gradio_api/call/write_lesson/${queued.event_id}`, {
      headers,
      signal: AbortSignal.timeout(900_000),
    });
    const text = await stream.text();
    const done = text.match(/event:\s*complete\s*\ndata:\s*(.+)/);
    if (!done) {
      const failed = text.match(/event:\s*error\s*\ndata:\s*(.*)/);
      throw new Error(`GPU writer error: ${failed?.[1]?.slice(0, 300) || text.slice(-300) || stream.status}`);
    }
    const [payload] = JSON.parse(done[1]) as [string];
    const raw = JSON.parse(payload) as Partial<MenyaLesson> & { error?: string; seconds?: number };
    if (raw.error) throw new Error(raw.error);
    this.logger.log(`GPU lesson "${input.lessonTitle}" written in ${raw.seconds ?? '?'}s`);
    return this.normalizeLesson(raw);
  }

  private async menyaLessonCpu(input: Parameters<FreeChatClient['menyaLesson']>[0]): Promise<MenyaLesson> {
    // Background job + polling: a lesson can take minutes, longer than proxy/tunnel time limits.
    const submit = await fetch(`${this.menyaRagBaseUrl}/v1/lesson/jobs`, {
      method: 'POST',
      headers: this.menyaHeaders(),
      body: JSON.stringify({
        course_title: input.courseTitle.slice(0, 300),
        module_title: input.moduleTitle.slice(0, 300),
        lesson_title: input.lessonTitle.slice(0, 300),
        lesson_hint: input.lessonHint?.slice(0, 1000) || null,
        crop: input.crop,
        language: input.language,
        word_target: input.wordTarget,
      }),
      signal: AbortSignal.timeout(60_000),
    });
    const job = (await submit.json().catch(() => ({}))) as { job_id?: string; detail?: unknown };
    if (!submit.ok || !job.job_id) {
      throw new Error(`Menya lesson writer: ${typeof job.detail === 'string' ? job.detail : `HTTP ${submit.status}`}`);
    }
    const deadline = Date.now() + Math.max(this.menyaRagTimeoutMs, 600_000);
    let raw: Partial<MenyaLesson> = {};
    for (;;) {
      if (Date.now() > deadline) throw new Error('Menya lesson writer: timed out waiting for the lesson');
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      const poll = await fetch(`${this.menyaRagBaseUrl}/v1/lesson/jobs/${job.job_id}`, {
        headers: this.menyaHeaders(),
        signal: AbortSignal.timeout(30_000),
      }).catch(() => null);
      if (!poll?.ok) continue; // transient tunnel/network hiccup: keep waiting
      const state = (await poll.json()) as { status: string; result?: Partial<MenyaLesson>; error?: string };
      if (state.status === 'failed') throw new Error(`Menya lesson writer: ${state.error ?? 'failed'}`);
      if (state.status === 'done') {
        raw = state.result ?? {};
        break;
      }
    }
    if (!raw.body?.trim()) throw new Error('Menya lesson writer returned an empty lesson');
    return {
      body: raw.body.trim(),
      summary: raw.summary?.trim() ?? '',
      objectives: Array.isArray(raw.objectives) ? raw.objectives : [],
      body_en: raw.body_en ?? '',
      review_notes: Array.isArray(raw.review_notes) ? raw.review_notes : [],
      sources: Array.isArray(raw.sources) ? raw.sources : [],
      engine: raw.engine ?? 'menyamuhinzi',
    };
  }

  /** Kinyarwanda speech from our MMS voice model as WAV bytes; null when unavailable. */
  async menyaSpeech(text: string): Promise<{ wav: Buffer; model: string } | null> {
    if (!this.menyaRagBaseUrl) return null;
    const response = await fetch(`${this.menyaRagBaseUrl}/v1/tts`, {
      method: 'POST',
      headers: this.menyaHeaders(),
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok) {
      this.logger.warn(`Menya voice failed: HTTP ${response.status}`);
      return null;
    }
    const wav = Buffer.from(await response.arrayBuffer());
    if (wav.length < 100) return null;
    return { wav, model: response.headers.get('x-voice-model') ?? 'facebook/mms-tts-kin' };
  }

  /** Kinyarwanda transcription from our NeMo STT model (nvidia/stt_rw_conformer_transducer_large); null when unavailable. */
  async menyaTranscribe(base64: string, mimeType: string): Promise<string | null> {
    if (!this.menyaRagBaseUrl || !base64) return null;
    const response = await fetch(`${this.menyaRagBaseUrl}/v1/stt`, {
      method: 'POST',
      headers: this.menyaHeaders(),
      body: JSON.stringify({ audio_base64: base64, mime_type: mimeType }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok) {
      this.logger.warn(`Menya transcription failed: HTTP ${response.status}`);
      return null;
    }
    const body = (await response.json().catch(() => ({}))) as { text?: string };
    return body.text?.trim() || null;
  }

  /** Route side-path generation through Colab /v1/ask (not cloud LLMs). */
  private async menyaRag(messages: ChatMessage[], language: 'rw' | 'en'): Promise<string | null> {
    const question =
      [...messages].reverse().find((m) => m.role === 'user')?.content?.trim() ||
      messages.map((m) => m.content).join('\n').trim();
    if (!question) return null;

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.menyaRagApiKey) {
      headers.Authorization = `Bearer ${this.menyaRagApiKey}`;
    }

    const response = await fetch(`${this.menyaRagBaseUrl}/v1/ask`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ question, language, use_web: false }),
      signal: AbortSignal.timeout(this.menyaRagTimeoutMs),
    });
    const raw = (await response.json().catch(() => ({}))) as {
      answer?: string;
      answer_kin?: string;
      answer_en?: string;
      detail?: string;
    };
    if (!response.ok) {
      throw new Error(raw.detail ?? `Menya RAG HTTP ${response.status}`);
    }
    const content =
      raw.answer?.trim() ||
      (language === 'rw' ? raw.answer_kin?.trim() : undefined) ||
      raw.answer_en?.trim() ||
      '';
    return content || null;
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
