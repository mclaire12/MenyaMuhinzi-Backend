import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { FreeChatClient } from './free-chat.client';

const API = 'https://generativelanguage.googleapis.com/v1beta';

/** Gemini prebuilt voices with a female sound; Sulafat ("warm") is the default for farmers. */
export const FEMALE_VOICES = [
  'Sulafat',
  'Achernar',
  'Vindemiatrix',
  'Aoede',
  'Kore',
  'Leda',
  'Despina',
  'Erinome',
] as const;

const DEFAULT_VOICE = 'Sulafat';
const TTS_STYLE =
  'Umugore w\'Umunyarwandakazi uvuga Ikinyarwanda neza, mu ijwi rituje kandi rishyushye, buhoro kandi bisobanutse, nk\'umwarimu w\'abahinzi.';
const CACHE_LIMIT = 300;

export interface SynthesizedSpeech {
  base64: string;
  mimeType: 'audio/wav';
  voice: string;
}

type ModelInfo = { name: string; supportedGenerationMethods?: string[] };

/**
 * Kinyarwanda speech through the Gemini API:
 *  - text → natural female Kinyarwanda voice (Gemini TTS lists Kinyarwanda as supported)
 *  - farmer recording → Kinyarwanda text (Gemini audio understanding)
 * Model ids are discovered from the key's model list so the service keeps working when
 * Google renames models; GEMINI_TTS_MODEL / GEMINI_STT_MODEL override the choice.
 */
@Injectable()
export class GeminiSpeechService {
  private readonly logger = new Logger(GeminiSpeechService.name);
  private readonly cache = new Map<string, SynthesizedSpeech>();
  private models: Promise<{ tts: string | null; text: string | null }> | null = null;
  private ttsShape: 'voice' | 'prebuilt' = 'voice';
  private styleSupported = true;

  constructor(
    private readonly config: ConfigService,
    private readonly menya: FreeChatClient,
  ) {}

  private get key(): string {
    return (
      this.config.get<string>('GEMINI_API_KEY') ??
      process.env.GEMINI_API_KEY ??
      process.env.GOOGLE_API_KEY ??
      ''
    ).trim();
  }

  /** Gemini key present (used for transcription and as a voice fallback). */
  get configured(): boolean {
    return Boolean(this.key);
  }

  /** Any Kinyarwanda voice available: our MMS model first, Gemini as fallback. */
  get voiceConfigured(): boolean {
    return this.menya.menyaConfigured || this.configured;
  }

  get voice(): string {
    const wanted = (this.config.get<string>('GEMINI_TTS_VOICE') ?? process.env.GEMINI_TTS_VOICE ?? '').trim();
    return wanted || DEFAULT_VOICE;
  }

  async status() {
    if (this.menya.menyaConfigured) {
      const text = this.configured ? (await this.resolveModels()).text : null;
      return { configured: true, tts: 'facebook/mms-tts-kin (MenyaMuhinzi ML service)', text, voice: 'menyamuhinzi-mms-kin' };
    }
    if (!this.configured) return { configured: false, tts: null, text: null, voice: this.voice };
    const models = await this.resolveModels();
    return { configured: true, tts: models.tts, text: models.text, voice: this.voice };
  }

  /** Best available text+audio model (for transcription and Kinyarwanda answers). */
  async textModel(): Promise<string | null> {
    return (await this.resolveModels()).text;
  }

  private resolveModels() {
    if (!this.models) {
      this.models = this.discoverModels().catch((error: Error) => {
        this.logger.warn(`Gemini model discovery failed: ${error.message}`);
        this.models = null;
        return { tts: null, text: null };
      });
    }
    return this.models;
  }

  private async discoverModels(): Promise<{ tts: string | null; text: string | null }> {
    const envTts = (process.env.GEMINI_TTS_MODEL ?? '').trim();
    const envText = (process.env.GEMINI_STT_MODEL ?? process.env.GEMINI_MODEL ?? '').trim();
    if (!this.configured) return { tts: null, text: null };
    const names: string[] = [];
    let pageToken = '';
    for (let page = 0; page < 5; page += 1) {
      const response = await fetch(
        `${API}/models?pageSize=200${pageToken ? `&pageToken=${pageToken}` : ''}`,
        { headers: { 'x-goog-api-key': this.key }, signal: AbortSignal.timeout(15_000) },
      );
      const body = (await response.json().catch(() => ({}))) as {
        models?: ModelInfo[];
        nextPageToken?: string;
        error?: { message?: string };
      };
      if (!response.ok) throw new Error(body.error?.message ?? `HTTP ${response.status}`);
      for (const model of body.models ?? []) {
        if (model.supportedGenerationMethods?.includes('generateContent')) {
          names.push(model.name.replace(/^models\//, ''));
        }
      }
      if (!body.nextPageToken) break;
      pageToken = body.nextPageToken;
    }
    const version = (name: string) => Number(name.match(/gemini-(\d+(?:\.\d+)?)/)?.[1] ?? 0);
    const newest = (list: string[]) =>
      [...list].sort((a, b) => version(b) - version(a) || a.length - b.length)[0] ?? null;
    const tts =
      envTts ||
      newest(names.filter((n) => /flash-tts/.test(n) && !/lite/.test(n))) ||
      newest(names.filter((n) => /tts/.test(n)));
    const text =
      envText ||
      newest(names.filter((n) => /^gemini-[\d.]+-flash$/.test(n))) ||
      newest(names.filter((n) => /^gemini-[\d.]+-flash(-latest)?$/.test(n) || /flash-latest$/.test(n))) ||
      newest(names.filter((n) => /flash/.test(n) && !/tts|image|live|lite|embedding|audio/.test(n)));
    this.logger.log(`Gemini speech models: tts=${tts ?? '-'} text=${text ?? '-'}`);
    return { tts: tts ?? null, text: text ?? null };
  }

  /** Female Kinyarwanda voice as WAV (base64); null when Gemini is unavailable. */
  async synthesize(text: string, voice = this.voice): Promise<SynthesizedSpeech | null> {
    const clean = text.replace(/\s+/g, ' ').trim().slice(0, 2500);
    if (!clean) return null;
    if (this.menya.menyaConfigured) {
      const key = createHash('sha256').update(`menya|${clean}`).digest('hex');
      const hit = this.cache.get(key);
      if (hit) return hit;
      try {
        const own = await this.menya.menyaSpeech(clean);
        if (own) {
          const result: SynthesizedSpeech = { base64: own.wav.toString('base64'), mimeType: 'audio/wav', voice: own.model };
          if (this.cache.size >= CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value as string);
          this.cache.set(key, result);
          return result;
        }
      } catch (error) {
        this.logger.warn(`MenyaMuhinzi voice failed: ${(error as Error).message}`);
      }
    }
    if (!this.configured) return null;
    const cacheKey = createHash('sha256').update(`${voice}|${clean}`).digest('hex');
    const cached = this.cache.get(cacheKey);
    if (cached) return cached;
    const { tts } = await this.resolveModels();
    if (!tts) return null;

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const voiceConfig =
        this.ttsShape === 'voice'
          ? { voice }
          : { prebuiltVoiceConfig: { voiceName: voice } };
      const part: Record<string, unknown> = { text: clean };
      if (this.styleSupported) part.speech_metadata = { style: TTS_STYLE };
      const response = await fetch(`${API}/models/${tts}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.key },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [part] }],
          generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig } },
        }),
        signal: AbortSignal.timeout(60_000),
      });
      const body = (await response.json().catch(() => ({}))) as {
        error?: { message?: string };
        candidates?: { content?: { parts?: { inlineData?: { data?: string; mimeType?: string } }[] } }[];
      };
      if (!response.ok) {
        const message = body.error?.message ?? `HTTP ${response.status}`;
        // Older TTS models use a different voice shape and no style field: adapt and retry.
        if (response.status === 400 && this.styleSupported && /speech_metadata|style|Unknown name/i.test(message)) {
          this.styleSupported = false;
          continue;
        }
        if (response.status === 400 && this.ttsShape === 'voice' && /voice/i.test(message)) {
          this.ttsShape = 'prebuilt';
          continue;
        }
        this.logger.warn(`Gemini TTS failed: ${message}`);
        return null;
      }
      const inline = body.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
      if (!inline?.data) {
        this.logger.warn('Gemini TTS returned no audio');
        return null;
      }
      const audio = Buffer.from(inline.data, 'base64');
      const wav = audio.subarray(0, 4).toString('ascii') === 'RIFF' ? audio : pcmToWav(audio, sampleRate(inline.mimeType));
      const result: SynthesizedSpeech = { base64: wav.toString('base64'), mimeType: 'audio/wav', voice };
      if (this.cache.size >= CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value as string);
      this.cache.set(cacheKey, result);
      return result;
    }
    return null;
  }

  /** What the farmer said, as Kinyarwanda text; null when nothing usable was heard. */
  async transcribe(base64: string, mimeType: string): Promise<string | null> {
    if (!base64) return null;
    if (this.menya.menyaConfigured) {
      try {
        const own = await this.menya.menyaTranscribe(base64, mimeType);
        if (own) return own;
      } catch (error) {
        this.logger.warn(`MenyaMuhinzi transcription failed: ${(error as Error).message}`);
      }
    }
    if (!this.configured) return null;
    const model = await this.textModel();
    if (!model) return null;
    const response = await fetch(`${API}/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.key },
      body: JSON.stringify({
        systemInstruction: {
          parts: [
            {
              text:
                "Uri umwanditsi w'amajwi y'Ikinyarwanda. Andika neza ijambo ku rindi ibyo umuhinzi yavuze, mu Kinyarwanda gikwiye (cyangwa Icyongereza niba ari cyo yavuze). " +
                'Ntusubize ikibazo, ntusobanure, ntiwongereho ikintu. Niba nta jambo ryumvikana, garura gusa: <nta_jwi>',
            },
          ],
        },
        contents: [
          {
            role: 'user',
            parts: [
              { inlineData: { mimeType, data: base64 } },
              { text: 'Andika ibyo yavuze.' },
            ],
          },
        ],
        generationConfig: { temperature: 0, maxOutputTokens: 400 },
      }),
      signal: AbortSignal.timeout(60_000),
    });
    const body = (await response.json().catch(() => ({}))) as {
      error?: { message?: string };
      candidates?: { content?: { parts?: { text?: string }[] } }[];
    };
    if (!response.ok) {
      this.logger.warn(`Gemini transcription failed: ${body.error?.message ?? response.status}`);
      return null;
    }
    const text = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('').trim() ?? '';
    if (!text || /<nta_jwi>/i.test(text)) return null;
    return text.replace(/^["“]|["”]$/g, '').trim();
  }
}

function sampleRate(mimeType?: string): number {
  const match = mimeType?.match(/rate=(\d+)/);
  return match ? Number(match[1]) : 24000;
}

/** Wraps 16-bit mono little-endian PCM in a WAV header. */
export function pcmToWav(pcm: Buffer, rate = 24000): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
