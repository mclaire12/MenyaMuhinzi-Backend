import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import {
  LearningChannel,
  TelephonyEndReason,
  TelephonySessionStatus,
} from '../../generated/prisma/client';
import { AiConversationsService } from '../ai/conversations/ai-conversations.service';
import { FreeChatClient } from '../ai/providers/free-chat.client';
import { GeminiSpeechService } from '../ai/providers/gemini-speech.service';
import { FarmerIdentityService } from '../telephony/farmer-identity.service';
import { TelephonyLearningService } from '../telephony/telephony-learning.service';
import { TelephonySettingsService } from '../telephony/telephony-settings.service';
import { TELEPHONY_CHANNEL } from '../telephony/telephony.constants';
import type {
  IvrGatewayAdapter,
  IvrGatewayResponse,
  NormalizedIvrRequest,
} from './gateway/ivr-gateway.interfaces';
import { IvrGatewayRegistry } from './gateway/ivr-gateway.registry';
import {
  handleIvrInput,
  initialIvrState,
  lessonHandoffState,
  type IvrMenuStep,
} from './menus/ivr-menu.engine';
import {
  askMoreStep,
  callText,
  LESSON_CALL_CODES,
  quizQuestionStep,
  quizReadyStep,
  quizResultSpeech,
  returnStep,
  type LessonCallStep,
} from './menus/ivr-lesson-call';
import { lessonPlainText } from '../telephony/lesson-speech';
import { generateVoiceQuiz, gradeVoiceAnswer, heardLessonText } from '../telephony/voice-quiz';

/** The answer as the voice reads it: the same words, without formatting symbols. */
function spokenAnswer(answer: string): string {
  return lessonPlainText(answer) || answer;
}
import { IvrAudioService } from './ivr-audio.service';
import { IvrSessionService } from './ivr-session.service';

const MENU_PAGE_SIZE = 8;

/** In-app phone simulator — never talks to a telecom network. */
const SIMULATOR_ADAPTER: IvrGatewayAdapter = {
  id: 'simulator',
  isTestDouble: true,
  verify: () => true,
  parse: (body) => body as NormalizedIvrRequest,
  format: (response) => response,
};

@Injectable()
export class IvrGatewayService {
  constructor(
    private readonly registry: IvrGatewayRegistry,
    private readonly sessions: IvrSessionService,
    private readonly farmers: FarmerIdentityService,
    private readonly learning: TelephonyLearningService,
    private readonly settings: TelephonySettingsService,
    private readonly audio: IvrAudioService,
    private readonly chat: FreeChatClient,
    private readonly speech: GeminiSpeechService,
    private readonly conversations: AiConversationsService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Staff phone-simulator turn. Uses real farmer identity, enrollments and progress
   * without a telecom callback signature. Lessons play as spoken text when no audio
   * provider is configured. Optional startLesson jumps straight into a lesson after USSD.
   */
  async simulate(input: {
    phoneNumber: string;
    digits?: string;
    sessionId?: string;
    /** Continue an existing IVR simulate call (BFF-safe name). */
    telephonySessionId?: string;
    spokenText?: string;
    startLesson?: { courseId: string; lessonId: string };
    event?: 'no-input' | 'lesson-ended';
    positionFraction?: number;
    heardPartIndex?: number;
    /** Farmer's recorded voice (base64); transcribed to Kinyarwanda text when no spokenText. */
    spokenAudioBase64?: string;
    spokenAudioMimeType?: string;
  }): Promise<{
    /** Prefer telephonySessionId — BFF strips generic sessionId keys. */
    telephonySessionId: string;
    sessionId: string;
    message: string;
    continueSession: boolean;
    audioUnavailable: boolean;
    awaitSpokenText?: boolean;
    lessonPlayback?: IvrGatewayResponse['lessonPlayback'];
    voiceReply?: string;
    call?: IvrGatewayResponse['call'];
    /** What the service understood from the farmer's recording (null = nothing understood). */
    heardText?: string | null;
    farmer: { id: string; phoneNumber: string } | null;
  }> {
    const prior = input.telephonySessionId?.trim() || input.sessionId?.trim();
    const telephonySessionId = prior || randomUUID();
    const farmer = await this.farmers.tryResolveByPhone(input.phoneNumber);
    let spokenText = input.spokenText;
    let heardText: string | null | undefined;
    if (!spokenText?.trim() && input.spokenAudioBase64) {
      heardText = await this.speech.transcribe(
        input.spokenAudioBase64,
        input.spokenAudioMimeType || 'audio/wav',
      );
      spokenText = heardText ?? '';
    }
    const formatted = (await this.runTurn(
      SIMULATOR_ADAPTER,
      {
        providerSessionId: telephonySessionId,
        phoneNumber: input.phoneNumber,
        digits: input.digits ?? '',
        isNewSession: !prior,
        requestId: randomUUID(),
        spokenText,
        startLesson: input.startLesson,
        event: input.event,
        positionFraction: input.positionFraction,
        heardPartIndex: input.heardPartIndex,
      },
    )) as IvrGatewayResponse;
    return {
      telephonySessionId,
      sessionId: telephonySessionId,
      message: formatted.message,
      continueSession: formatted.continueSession,
      audioUnavailable: Boolean(formatted.audioUnavailable),
      awaitSpokenText: formatted.awaitSpokenText,
      lessonPlayback: formatted.lessonPlayback,
      voiceReply: formatted.voiceReply,
      call: formatted.call,
      ...(heardText !== undefined ? { heardText } : {}),
      farmer: farmer
        ? { id: farmer.actor.id, phoneNumber: farmer.phoneNumber }
        : null,
    };
  }

  async handleCallback(
    providerId: string | undefined,
    headers: Record<string, string | string[] | undefined>,
    body: unknown,
  ): Promise<unknown> {
    const adapter = this.registry.resolve(providerId);
    const secret = this.config.get<string>('ivr.callbackSecret', { infer: true }) ?? '';
    if (!secret || !adapter.verify({ headers, body }, secret)) {
      throw new UnauthorizedException('Invalid IVR callback signature');
    }
    return this.runTurn(adapter, adapter.parse(body));
  }

  private async runTurn(
    adapter: IvrGatewayAdapter,
    request: NormalizedIvrRequest & {
      startLesson?: { courseId: string; lessonId: string };
    },
  ): Promise<unknown> {
    const channel = await this.settings.get(TELEPHONY_CHANNEL.Ivr);
    if (!channel.isEnabled) {
      return adapter.format({
        message: 'IVR learning is not enabled.',
        continueSession: false,
        audioUnavailable: true,
      });
    }

    if (
      !request.providerSessionId ||
      request.providerSessionId.length > 128 ||
      !request.phoneNumber ||
      request.phoneNumber.length > 32 ||
      request.digits.length > 128 ||
      !/^[0-9*#]*$/.test(request.digits) ||
      (request.requestId !== undefined && (!request.requestId || request.requestId.length > 128))
    ) {
      throw new BadRequestException('Invalid normalized IVR callback payload');
    }
    const inputHash = request.requestId
      ? this.sessions.hashInput(adapter.id, request.providerSessionId, request.requestId)
      : undefined;
    let session = await this.sessions.findActive(adapter.id, request.providerSessionId);
    const farmer = await this.farmers.tryResolveByPhone(request.phoneNumber);
    if (
      session &&
      (!farmer || session.userId !== farmer.actor.id || session.phoneNumber !== farmer.phoneNumber)
    ) {
      if (session.learningSessionId && farmer) {
        await this.learning.closeLessonSession(session.learningSessionId, farmer.actor, false);
      }
      await this.sessions.end(session.id, TelephonyEndReason.ERROR);
      throw new ForbiddenException('IVR session identity does not match');
    }

    if (session && this.sessions.isExpired(session, channel.sessionTtlSeconds)) {
      if (farmer && session.learningSessionId) {
        await this.learning.closeLessonSession(session.learningSessionId, farmer.actor, false);
      }
      await this.sessions.end(
        session.id,
        TelephonyEndReason.TIMEOUT,
        TelephonySessionStatus.EXPIRED,
      );
      return adapter.format({
        message: 'Session expired. Start a new call.',
        continueSession: false,
        audioUnavailable: !this.audio.hasProvider,
      });
    }
    if (!farmer) {
      return adapter.format({
        message: 'No active registered farmer was found for this number.',
        continueSession: false,
        audioUnavailable: !this.audio.hasProvider,
      });
    }

    if (session && this.sessions.isDuplicate(session, inputHash)) {
      return adapter.format({
        message: 'Request already processed. Continue with the next menu selection.',
        continueSession: true,
        audioUnavailable: !this.audio.hasProvider,
      });
    }

    if (!session && request.isNewSession) {
      const handoff = request.startLesson;
      // Same lesson state as choosing the lesson in the IVR menu (Tangira IVR), including
      // whether the course is already completed (replays then do not reopen progress).
      const handoffCourse = handoff
        ? (await this.learning.listCourses(farmer.actor)).find((course) => course.id === handoff.courseId)
        : undefined;
      const initial = handoff
        ? {
            ...lessonHandoffState(farmer.preferredLanguage, handoff.courseId, handoff.lessonId),
            courseCompleted: handoffCourse?.completedEnrollment,
          }
        : initialIvrState(farmer.preferredLanguage);
      session = await this.sessions.create({
        providerId: adapter.id,
        providerSessionId: request.providerSessionId,
        callSid: request.callSid,
        phoneNumber: farmer.phoneNumber,
        userId: farmer.actor.id,
        language: farmer.preferredLanguage,
        state: initial,
        isTestData: Boolean(adapter.isTestDouble),
        ttlSeconds: channel.sessionTtlSeconds,
      });
    } else if (!session) {
      throw new NotFoundException('IVR session not found');
    }

    // Admin simulator only: spoken-text lessons when no voice provider is registered.
    const textLessonMode = adapter.id === SIMULATOR_ADAPTER.id && !this.audio.hasProvider;
    const state = this.sessions.parseState(session);
    const courses = await this.learning.listCourses(farmer.actor);
    const progressSummary = await this.learning.progressSummary(farmer.actor, state.language);
    const continuation =
      state.menuCode === 'MAIN' && request.digits.trim() === '3'
        ? await this.learning.continueLearning(farmer.actor)
        : undefined;
    const input = request.digits.trim().slice(-1);
    const selectedCourse =
      (state.menuCode === 'COURSE_LIST' || state.menuCode === 'MY_COURSES') && input
        ? (state.menuCode === 'MY_COURSES'
            ? courses.filter((course) => course.activeEnrollment || course.completedEnrollment)
            : courses)[(state.coursePage ?? 0) * MENU_PAGE_SIZE + Number.parseInt(input, 10) - 1]
        : undefined;
    const selectedModule =
      state.menuCode === 'MODULE_LIST' && input
        ? (state.moduleOptions ?? [])[
            (state.modulePage ?? 0) * MENU_PAGE_SIZE + Number.parseInt(input, 10) - 1
          ]
        : undefined;
    const inLessonCall = LESSON_CALL_CODES.includes(state.menuCode);
    const modules = inLessonCall
      ? []
      : selectedCourse?.activeEnrollment || selectedCourse?.completedEnrollment
        ? await this.learning.listModules(selectedCourse.id, farmer.actor)
        : state.courseId
          ? await this.learning.listModules(state.courseId, farmer.actor)
          : [];
    const moduleId = selectedModule?.id ?? state.moduleId;
    const lessons =
      !inLessonCall && moduleId ? await this.learning.listLessons(moduleId, farmer.actor) : [];

    // Remember how far the farmer listened whenever the phone reports a position.
    if (
      state.menuCode === 'LESSON' &&
      state.lessonId &&
      !state.courseCompleted &&
      request.positionFraction !== undefined
    ) {
      await this.learning.saveListeningProgress(
        state.lessonId,
        request.positionFraction,
        farmer.actor,
      );
    }

    const needsNextLesson =
      Boolean(state.courseId && state.lessonId) &&
      (state.menuCode === 'AFTER_LESSON' ||
        (state.menuCode === 'LESSON' && request.event === 'lesson-ended'));
    const nextLesson = needsNextLesson
      ? await this.learning.nextLessonInCourse(state.courseId!, state.lessonId!, farmer.actor)
      : undefined;

    let step: IvrMenuStep = handleIvrInput(state, request.digits, {
      courses,
      modules,
      lessons,
      continuation: continuation ?? undefined,
      progressSummary,
      audioAvailable: this.audio.hasProvider,
      textLessonMode,
      spokenText: request.spokenText,
      event: request.event,
      positionFraction: request.positionFraction,
      heardPartIndex: request.heardPartIndex,
      nextLesson,
    });

    let learningSessionId = session.learningSessionId;
    let audioCommand: IvrGatewayResponse['audioCommand'];
    let lessonPlayback: IvrGatewayResponse['lessonPlayback'];
    let voiceReply: string | undefined;
    const language = step.state.language;
    const playbackFor = async (lessonId: string) => {
      if (!lessonPlayback || lessonPlayback.lessonId !== lessonId) {
        lessonPlayback = await this.learning.lessonPlayback(lessonId, farmer.actor);
      }
      return lessonPlayback;
    };
    const action = step.action;
    // Farmer-facing Kinyarwanda: Gemini first (better Kinyarwanda), Groq as fallback.
    const textModel = await this.speech.textModel().catch(() => null);
    const kinyarwandaChat = {
      complete: (
        messages: { role: 'system' | 'user'; content: string }[],
        options?: { maxTokens?: number; temperature?: number },
      ) => this.chat.completePreferGemini(messages, options, textModel),
    };

    if (action?.type === 'enroll') {
      await this.learning.enroll(action.courseId, farmer.actor);
    } else if (action?.type === 'play-lesson' || action?.type === 'next-lesson') {
      if (action.type === 'next-lesson') {
        await this.learning.closeLessonSession(learningSessionId, farmer.actor, false);
        learningSessionId = null;
      }
      const fresh = action.type === 'next-lesson' || action.fresh;
      if (fresh && !step.state.courseCompleted) {
        try {
          learningSessionId = await this.learning.startLesson(
            action.lessonId,
            LearningChannel.IVR,
            farmer.actor,
          );
          step.state.learningSessionId = learningSessionId;
        } catch {
          // Not enrolled / not startable: the lesson still plays, progress is skipped.
        }
        if (step.call) {
          const saved = await this.learning.savedListeningFraction(action.lessonId, farmer.actor);
          if (saved > 0) {
            step.state.resumeAt = saved;
            step.call.resumeAt = saved;
            step.call.speech = `${callText(language).resumeSaved} ${step.call.speech}`.trim();
            step.message = step.call.speech;
          }
        }
      }
      await playbackFor(action.lessonId);
    } else if (action?.type === 'lesson-finished') {
      if (!step.state.courseCompleted) {
        try {
          await this.learning.markLessonComplete(action.lessonId, LearningChannel.IVR, farmer.actor);
        } catch {
          // Already completed or enrollment inactive; the call continues.
        }
      }
      await this.learning.closeLessonSession(learningSessionId, farmer.actor, true);
      learningSessionId = null;
      step.state.learningSessionId = undefined;
    } else if (action?.type === 'ask-question') {
      // Same assistant, knowledge base, prompts and answer format as the smartphone chat.
      // One answer: shown as text (voiceReply) and spoken in the call (its words only).
      const playback = await playbackFor(action.lessonId);
      const asked = await this.conversations
        .askNow({
          actor: farmer.actor,
          question: action.question,
          language,
          title: `${language === 'rw' ? 'Ikibazo mu ihamagara' : 'Call question'}: ${playback.title}`,
          lessonId: action.lessonId,
          conversationId: step.state.aiConversationId,
        })
        .catch(() => ({ conversationId: null, answer: null }));
      const answer = asked.answer ?? callText(language).noAnswer;
      voiceReply = answer;
      step = this.fromCall(
        askMoreStep(
          {
            ...step.state,
            unclearCount: 0,
            aiConversationId: asked.conversationId ?? step.state.aiConversationId,
          },
          spokenAnswer(answer),
        ),
      );
    } else if (action?.type === 'start-voice-quiz') {
      const playback = await playbackFor(action.lessonId);
      const heardText = heardLessonText(playback.parts, action.heardPartIndex);
      const items = await generateVoiceQuiz({
        lessonTitle: playback.title,
        heardText,
        language,
        chat: kinyarwandaChat,
      });
      const heardPercent =
        action.heardPartIndex === undefined ? 100 : Math.round((step.state.resumeAt ?? 0) * 100);
      step = this.fromCall(quizReadyStep(step.state, items, heardPercent));
    } else if (action?.type === 'answer-voice-quiz') {
      const playback = await playbackFor(action.lessonId);
      const items = step.state.quizItems ?? [];
      const index = step.state.quizIndex ?? 0;
      const item = items[index];
      if (item) {
        const grade = action.answer
          ? await gradeVoiceAnswer({
              question: item.question,
              expected: item.expected,
              answer: action.answer,
              lessonText: heardLessonText(playback.parts),
              language,
              chat: kinyarwandaChat,
            })
          : { correct: false, feedback: '' };
        const answers = [
          ...(step.state.quizAnswers ?? []),
          { ...item, answer: action.answer, correct: grade.correct, feedback: grade.feedback },
        ];
        if (index + 1 < items.length) {
          step = this.fromCall(
            quizQuestionStep(
              { ...step.state, quizAnswers: answers, quizIndex: index + 1, quizSilence: 0 },
              callText(language).noted,
            ),
          );
        } else {
          await this.learning.recordVoiceQuizAttempt({
            actor: farmer.actor,
            courseId: step.state.courseId,
            lessonId: action.lessonId,
            ivrSessionId: session.id,
            trigger: step.state.returnTo === 'after' ? 'AFTER_LESSON' : 'DURING_LESSON',
            heardPercent: step.state.quizHeardPercent ?? 0,
            items: answers,
            isTestData: Boolean(adapter.isTestDouble),
          });
          const speech = quizResultSpeech(language, answers);
          voiceReply = speech;
          step = this.fromCall(
            returnStep(
              { ...step.state, quizItems: undefined, quizAnswers: undefined, quizIndex: undefined },
              speech,
            ),
          );
        }
      }
    }

    // Resuming the lesson always ships the lesson voice + subtitles.
    if (step.call?.phase === 'playing' && step.state.lessonId) {
      const playback = await playbackFor(step.state.lessonId);
      if (playback.audioUrl) {
        audioCommand = { kind: 'play-url', url: playback.audioUrl };
      } else if (!textLessonMode) {
        audioCommand = await this.audio.buildLessonCommand(step.state.lessonId, language);
      } else {
        audioCommand = {
          kind: 'play-text',
          text: playback.parts.map((part) => part.text).join(' '),
          message: step.message,
        };
      }
    }

    if (!step.continueSession) {
      await this.learning.closeLessonSession(learningSessionId, farmer.actor, false);
      await this.sessions.end(session.id, TelephonyEndReason.USER_EXIT);
    } else {
      await this.sessions.touch(session, {
        menuCode: step.state.menuCode,
        state: step.state,
        inputHash,
        ttlSeconds: channel.sessionTtlSeconds,
        learningSessionId,
      });
    }

    const hasHostedAudio =
      Boolean(lessonPlayback?.audioUrl) || audioCommand?.kind === 'play-url';
    const response: IvrGatewayResponse = {
      message: step.message,
      continueSession: step.continueSession,
      // Text-to-speech fallback still counts as unavailable when no audio provider is wired.
      audioUnavailable:
        audioCommand?.kind === 'unavailable' ||
        (!hasHostedAudio && !this.audio.hasProvider),
      audioCommand,
      lessonPlayback,
      awaitSpokenText: step.awaitSpokenText,
      voiceReply,
      call: step.call,
    };
    return adapter.format(response);
  }

  private fromCall(step: LessonCallStep): IvrMenuStep {
    return {
      message: step.call.speech,
      state: step.state as IvrMenuStep['state'],
      continueSession: step.continueSession,
      awaitSpokenText: step.awaitSpokenText,
      playLesson: step.call.phase === 'playing',
      call: step.call,
      action: step.action,
    };
  }
}
