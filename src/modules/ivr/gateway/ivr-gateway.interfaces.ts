import type { AudioPlaybackCommand } from '../../telephony/audio-provider.interfaces';
import type { LessonPlayback } from '../../telephony/telephony-learning.service';
import type { IvrCallView } from '../menus/ivr-lesson-call';

export const IVR_GATEWAY_PROVIDERS = Symbol('IVR_GATEWAY_PROVIDERS');

export interface NormalizedIvrRequest {
  providerSessionId: string;
  /** Stable provider callback/event identifier used for retry idempotency, when available. */
  requestId?: string;
  callSid?: string;
  phoneNumber: string;
  digits: string;
  isNewSession: boolean;
  /** Recognised speech for this turn (ASR, or the simulator's mock transcript). */
  spokenText?: string;
  /** Phone-side event instead of a key press. */
  event?: 'no-input' | 'lesson-ended';
  /** Lesson playback position (0..1) when the key/event happened. */
  positionFraction?: number;
  /** Subtitle part index reached when the key/event happened. */
  heardPartIndex?: number;
}

export interface IvrGatewayResponse {
  message: string;
  audioUnavailable?: boolean;
  audioCommand?: AudioPlaybackCommand;
  /** Structured lesson voice + subtitle parts for the phone simulator. */
  lessonPlayback?: LessonPlayback;
  continueSession: boolean;
  /** Simulator / ASR: next turn expects spoken text rather than only DTMF. */
  awaitSpokenText?: boolean;
  /** Kinyarwanda (or EN) reply to speak aloud — ask/quiz answers without keypad footer. */
  voiceReply?: string;
  /** In-lesson call view: speech to play, expected input and no-input timeout. */
  call?: IvrCallView;
}

export interface IvrGatewayAdapter {
  readonly id: string;
  readonly isTestDouble?: boolean;
  verify(
    context: {
      headers: Record<string, string | string[] | undefined>;
      body: unknown;
    },
    secret: string,
  ): boolean;
  parse(body: unknown): NormalizedIvrRequest;
  format(response: IvrGatewayResponse): unknown;
}
