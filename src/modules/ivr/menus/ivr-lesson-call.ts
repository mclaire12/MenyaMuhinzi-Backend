import type { Language } from '../../../generated/prisma/client';

/**
 * In-lesson IVR call behaviour (after the farmer answers the MenyaMuhinzi call).
 *
 * During the lesson the farmer only has the keypad and their voice:
 *   8 → "Ese urifuza kubaza ikibazo?"         yes → record question → spoken answer → "another question?"
 *   9 → "Ese urifuza gukora isuzumabumenyi?"  yes → spoken questions about what was heard so far → score
 *   0 → "Ese urifuza ko dusubiramo isomo?"    yes → restart the lesson from the beginning
 *   No / no reply within a few seconds → "Reka dukomeze isomo." and the lesson resumes where it paused.
 * When the lesson ends: 0 repeat, 8 ask, 9 assessment, 1 next lesson, # end call (no confirmation).
 *
 * Everything returned here is spoken (`speech`); the simulator may also display it.
 */

export type LessonCallCode =
  'LESSON' | 'LESSON_CONFIRM' | 'ASK_QUESTION' | 'ASK_MORE' | 'VOICE_QUIZ' | 'AFTER_LESSON';

export const LESSON_CALL_CODES: readonly string[] = [
  'LESSON',
  'LESSON_CONFIRM',
  'ASK_QUESTION',
  'ASK_MORE',
  'VOICE_QUIZ',
  'AFTER_LESSON',
];

export type ConfirmKind = 'ask' | 'quiz' | 'repeat';
export type CallReturn = 'lesson' | 'after';

export type CallPhase =
  | 'playing'
  | 'confirm'
  | 'asking'
  | 'ask-more'
  | 'quiz-question'
  | 'after-lesson'
  | 'working'
  | 'ended';

export type CallExpect = 'none' | 'digit' | 'yes-no' | 'speech';

/**
 * How to capture the farmer's spoken answer. Voice is the default answer for every prompt
 * that expects one; keys stay available. The phone simulator detects the end of speech in
 * the browser; a telecom adapter maps these to its own recorder (e.g. silence-trimmed
 * recording that finishes on a key, or speech gathering with an end-of-speech timeout).
 */
export interface IvrListen {
  /** Silence after speech that ends the answer (no Send button). */
  endSilenceMs: number;
  /** Longest answer accepted. */
  maxSeconds: number;
  /** Silence before any speech after which the turn reports `no-input`. */
  noSpeechSec: number;
  /** A key press also ends listening and is sent as the answer. */
  keysEndListening: true;
}

export interface IvrCallView {
  phase: CallPhase;
  /** What MenyaMuhinzi says (always played as voice). */
  speech: string;
  expect: CallExpect;
  /** Seconds of silence (after the speech ends) before the client reports `no-input`. */
  noInputTimeoutSec?: number;
  /** playing: lesson position to resume from, as a fraction 0..1 of the lesson audio. */
  resumeAt?: number;
  confirm?: ConfirmKind;
  quiz?: { index: number; total: number };
  keys: { key: string; label: string }[];
  /** Present whenever an answer is expected: listen for the farmer's voice by default. */
  listen?: IvrListen;
}

export interface VoiceQuizItem {
  question: string;
  expected: string;
}

export interface VoiceQuizAnswer extends VoiceQuizItem {
  /** Null when the farmer gave no answer. */
  answer: string | null;
  correct: boolean;
  feedback: string;
}

export interface LessonCallState {
  language: Language;
  menuCode: string;
  courseId?: string;
  lessonId?: string;
  courseCompleted?: boolean;
  learningSessionId?: string;
  /** Lesson position (0..1) to return to after a confirm / question / quiz. */
  resumeAt?: number;
  /** Index of the subtitle part the farmer had reached (quiz uses parts 0..index). */
  heardPartIndex?: number;
  pendingConfirm?: ConfirmKind;
  unclearCount?: number;
  returnTo?: CallReturn;
  quizItems?: VoiceQuizItem[];
  quizIndex?: number;
  quizAnswers?: VoiceQuizAnswer[];
  quizSilence?: number;
  quizHeardPercent?: number;
  afterSilence?: number;
  lessonFinished?: boolean;
  /** False once we know the course has no lesson after this one. */
  hasNextLesson?: boolean;
  /** The farmer's AI conversation for questions asked in this call (keeps follow-ups in context). */
  aiConversationId?: string;
}

export type LessonCallAction =
  | { type: 'play-lesson'; lessonId: string; fresh: boolean }
  | { type: 'ask-question'; lessonId: string; question: string }
  | { type: 'start-voice-quiz'; lessonId: string; heardPartIndex?: number }
  | { type: 'answer-voice-quiz'; lessonId: string; answer: string | null }
  | { type: 'lesson-finished'; lessonId: string }
  | { type: 'next-lesson'; courseId: string; lessonId: string };

export interface LessonCallContext {
  event?: 'no-input' | 'lesson-ended';
  spokenText?: string;
  /** Position reported by the phone when a key was pressed (0..1). */
  positionFraction?: number;
  heardPartIndex?: number;
  nextLesson?: { courseId: string; lessonId: string; title: string } | null;
}

export interface LessonCallStep {
  state: LessonCallState;
  call: IvrCallView;
  continueSession: boolean;
  awaitSpokenText?: boolean;
  action?: LessonCallAction;
}

export const CONFIRM_TIMEOUT_SEC = 5;
export const SPEECH_TIMEOUT_SEC = 30;
export const AFTER_MENU_TIMEOUT_SEC = 10;
const AFTER_MENU_MAX_SILENCE = 3;

/** Ends spoken text with exactly one sentence mark so voices pause naturally. */
function sentence(value: string): string {
  const trimmed = value.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

const text = {
  rw: {
    confirm: {
      ask: 'Ese urifuza kubaza ikibazo?',
      quiz: 'Ese urifuza gukora isuzumabumenyi?',
      repeat: 'Ese urifuza ko dusubiramo isomo?',
    } satisfies Record<ConfirmKind, string>,
    yesNoHint: 'Vuga yego cyangwa oya. Ushobora no gukanda rimwe kuri yego, kabiri kuri oya.',
    unclear: 'Ntabwo numvise neza.',
    resume: 'Reka dukomeze isomo.',
    restart: 'Reka dusubiremo isomo kuva mu ntangiriro.',
    askNow: 'Baza ikibazo cyawe.',
    noQuestion: 'Ntitwumvise ikibazo.',
    noAnswer:
      "Ntabwo nabashije kubona igisubizo cyizewe ubu. Baza umujyanama w'ubuhinzi cyangwa agronome, cyangwa ugerageze nyuma.",
    anotherQuestion: 'Ese hari ikindi kibazo ufite?',
    thinking: 'Tegereza gato, turimo gushaka igisubizo.',
    preparingQuiz: 'Tegereza gato, turimo gutegura ibibazo.',
    tooEarly:
      "Ntabwo uragera kure mu isomo ku buryo wakora isuzumabumenyi. Banza wumve igice cy'isomo.",
    quizIntro: (n: number) =>
      n === 1
        ? 'Isuzumabumenyi rifite ikibazo kimwe. Subiza mu ijwi.'
        : `Isuzumabumenyi rifite ibibazo ${n}. Subiza buri kibazo mu ijwi.`,
    question: (i: number, q: string) => `Ikibazo cya ${i}: ${q}`,
    repeatQuestion: 'Ntitwumvise igisubizo. Ndongere nkubaze.',
    noted: 'Murakoze.',
    result: (correct: number, total: number, pct: number) =>
      `Isuzumabumenyi rirangiye. Wabonye ${correct} kuri ${total}, ni ukuvuga amanota ${pct} ku ijana.`,
    praise: 'Ni byiza cyane! Komeza utyo.',
    encourage: 'Ni byiza. Komeza wige, uzarushaho kumenya.',
    retry: 'Gerageza gusubiramo isomo kugira ngo urusheho kumva neza.',
    correction: (i: number, expected: string) =>
      `Ku kibazo cya ${i}, igisubizo ni: ${sentence(expected)}`,
    finished: 'Isomo rirangiye. Murakoze kwiga.',
    afterMenu: (hasNext: boolean) =>
      [
        'Niba wifuza gusubiramo isomo, kanda zeru.',
        'Niba wifuza kubaza ibibazo ku isomo, kanda umunani.',
        'Niba wifuza gukora isuzumabumenyi, kanda icyenda.',
        hasNext ? 'Niba wifuza kwiga isomo rikurikira, kanda rimwe.' : '',
        'Kanda diyezi kugira ngo usoze.',
        hasNext
          ? 'Ushobora no kuvuga icyo wifuza: subiramo, baza, isuzuma, isomo rikurikira, cyangwa soza.'
          : 'Ushobora no kuvuga icyo wifuza: subiramo, baza, isuzuma, cyangwa soza.',
      ]
        .filter(Boolean)
        .join(' '),
    noNext:
      "Nta rindi somo rikurikira muri aya masomo. Warangije amasomo yose y'iki gice. Turagushimiye!",
    nextLesson: (title: string) => `Reka twige isomo rikurikira: ${sentence(title)}`,
    keysHint:
      'Mu gihe wiga, kanda umunani ubaze ikibazo, icyenda ukore isuzumabumenyi, cyangwa zeru dusubiremo isomo.',
    resumeSaved: 'Turakomeza aho wari ugeze.',
    invalid: 'Hitamo neza.',
    goodbye: 'Murakoze kwiga na MenyaMuhinzi. Mwirirwe!',
    keys: {
      playing: [
        { key: '8', label: 'Baza ikibazo' },
        { key: '9', label: 'Isuzumabumenyi' },
        { key: '0', label: 'Subiramo isomo' },
        { key: '#', label: 'Soza ikiganiro' },
      ],
      yesNo: [
        { key: '1', label: 'Yego' },
        { key: '2', label: 'Oya' },
        { key: '🎤', label: 'Vuga yego / oya' },
      ],
      speech: [
        { key: '🎤', label: 'Vuga mu ijwi' },
        { key: '#', label: 'Soza ikiganiro' },
      ],
      quiz: [
        { key: '🎤', label: 'Subiza mu ijwi' },
        { key: '*', label: 'Hagarika isuzuma' },
        { key: '#', label: 'Soza ikiganiro' },
      ],
      after: (hasNext: boolean) => [
        { key: '0', label: 'Subiramo isomo' },
        { key: '8', label: 'Baza ibibazo' },
        { key: '9', label: 'Isuzumabumenyi' },
        ...(hasNext ? [{ key: '1', label: 'Isomo rikurikira' }] : []),
        { key: '#', label: 'Soza' },
        { key: '🎤', label: 'Cyangwa vuga icyo ushaka' },
      ],
    },
  },
  en: {
    confirm: {
      ask: 'Would you like to ask a question?',
      quiz: 'Would you like to take an assessment?',
      repeat: 'Would you like to repeat the lesson?',
    } satisfies Record<ConfirmKind, string>,
    yesNoHint: 'Say yes or no. You can also press 1 for yes or 2 for no.',
    unclear: 'I did not understand.',
    resume: "Let's continue the lesson.",
    restart: "Let's repeat the lesson from the beginning.",
    askNow: 'Ask your question.',
    noQuestion: 'We did not hear a question.',
    noAnswer:
      'I could not find a reliable answer right now. Please ask an agronomist or extension officer, or try again later.',
    anotherQuestion: 'Do you have another question?',
    thinking: 'Please wait, we are finding the answer.',
    preparingQuiz: 'Please wait, we are preparing the questions.',
    tooEarly:
      'You have not heard enough of the lesson for an assessment yet. Listen to part of the lesson first.',
    quizIntro: (n: number) =>
      n === 1
        ? 'The assessment has one question. Answer by voice.'
        : `The assessment has ${n} questions. Answer each one by voice.`,
    question: (i: number, q: string) => `Question ${i}: ${q}`,
    repeatQuestion: 'We did not hear an answer. Let me ask again.',
    noted: 'Thank you.',
    result: (correct: number, total: number, pct: number) =>
      `The assessment is finished. You got ${correct} out of ${total}, which is ${pct} percent.`,
    praise: 'Excellent! Keep it up.',
    encourage: 'Good. Keep learning and you will know even more.',
    retry: 'Try repeating the lesson to understand it better.',
    correction: (i: number, expected: string) =>
      `For question ${i}, the answer is: ${sentence(expected)}`,
    finished: 'The lesson is finished. Thank you for learning.',
    afterMenu: (hasNext: boolean) =>
      [
        'To repeat the lesson, press 0.',
        'To ask questions about the lesson, press 8.',
        'To take an assessment, press 9.',
        hasNext ? 'To study the next lesson, press 1.' : '',
        'Press hash to end the call.',
        hasNext
          ? 'You can also say what you want: repeat, ask, assessment, next lesson, or end.'
          : 'You can also say what you want: repeat, ask, assessment, or end.',
      ]
        .filter(Boolean)
        .join(' '),
    noNext:
      'There is no next lesson in this course. You have finished all its lessons. Congratulations!',
    nextLesson: (title: string) => `Let's study the next lesson: ${sentence(title)}`,
    keysHint:
      'While learning, press 8 to ask a question, 9 for an assessment, or 0 to repeat the lesson.',
    resumeSaved: 'Continuing where you left off.',
    invalid: 'Invalid choice.',
    goodbye: 'Thank you for learning with MenyaMuhinzi. Goodbye!',
    keys: {
      playing: [
        { key: '8', label: 'Ask a question' },
        { key: '9', label: 'Assessment' },
        { key: '0', label: 'Repeat lesson' },
        { key: '#', label: 'End call' },
      ],
      yesNo: [
        { key: '1', label: 'Yes' },
        { key: '2', label: 'No' },
        { key: '🎤', label: 'Say yes / no' },
      ],
      speech: [
        { key: '🎤', label: 'Speak' },
        { key: '#', label: 'End call' },
      ],
      quiz: [
        { key: '🎤', label: 'Answer by voice' },
        { key: '*', label: 'Stop assessment' },
        { key: '#', label: 'End call' },
      ],
      after: (hasNext: boolean) => [
        { key: '0', label: 'Repeat lesson' },
        { key: '8', label: 'Ask questions' },
        { key: '9', label: 'Assessment' },
        ...(hasNext ? [{ key: '1', label: 'Next lesson' }] : []),
        { key: '#', label: 'End' },
        { key: '🎤', label: 'Or say what you want' },
      ],
    },
  },
};

export const callText = (language: Language) => text[language === 'en' ? 'en' : 'rw'];

const YES = new Set([
  'yego',
  'yeego',
  'yegoo',
  'yigo',
  'ego',
  'yee',
  'ye',
  'yes',
  'yeah',
  'yep',
  'yup',
  'ok',
  'okay',
  'sure',
  'ndabyifuza',
  'ndashaka',
  'nibyo',
  'cyane',
  'yego cyane',
  'ni byo',
]);
const NO = new Set([
  'oya',
  'oyaa',
  'hoya',
  'hoyaa',
  'oye',
  'no',
  'nope',
  'nah',
  'sinshaka',
  'sinabyifuza',
  'ntabwo',
  'ntashaka',
  'ntabyo',
  'oya oya',
]);

/** Yes/no from the farmer's voice (transcript) or keypad (1 = yes, 2 = no). */
export function parseYesNo(spoken: string | undefined, digit: string): 'yes' | 'no' | null {
  if (digit === '1') return 'yes';
  if (digit === '2') return 'no';
  const normalized = (spoken ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z\s']/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return null;
  if (YES.has(normalized)) return 'yes';
  if (NO.has(normalized)) return 'no';
  for (const word of normalized.split(' ')) {
    if (YES.has(word)) return 'yes';
    if (NO.has(word)) return 'no';
  }
  return null;
}

const SPOKEN_DIGITS: Record<string, string> = {
  zeru: '0',
  zero: '0',
  umunani: '8',
  eight: '8',
  icyenda: '9',
  ikenda: '9',
  nine: '9',
  rimwe: '1',
  one: '1',
  diyezi: '#',
  hash: '#',
};

/** Farmers may say the number instead of pressing it ("umunani" → 8). */
export function spokenDigit(spoken: string | undefined): string {
  const words = (spoken ?? '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/);
  for (const word of words) {
    if (SPOKEN_DIGITS[word]) return SPOKEN_DIGITS[word];
  }
  return '';
}

/** After-lesson choices by meaning, checked in this order (most specific first). */
const SPOKEN_AFTER_CHOICES: [RegExp, string][] = [
  [/\b(soza|sohoka|murabeho|ndarangije|ndahagaritse|exit|goodbye|bye|hang up|end)\b/, '#'],
  [/(subiramo|subiremo|ongera|repeat|again)/, '0'],
  [/(isuzum|ikizamini|quiz|assessment|test)/, '9'],
  [/(baza|ikibazo|ibibazo|question|ask)/, '8'],
  [/(rikurikira|irikurikira|komeza|next|continue)/, '1'],
];

/** After the lesson the farmer may say the number ("umunani") or the action ("subiramo"). */
export function spokenAfterChoice(spoken: string | undefined): string {
  const digit = spokenDigit(spoken);
  if (digit) return digit;
  const normalized = (spoken ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return '';
  return SPOKEN_AFTER_CHOICES.find(([pattern]) => pattern.test(normalized))?.[1] ?? '';
}

function clampFraction(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return Math.min(1, Math.max(0, value));
}

function base(state: LessonCallState): LessonCallState {
  return {
    language: state.language,
    menuCode: state.menuCode,
    courseId: state.courseId,
    lessonId: state.lessonId,
    courseCompleted: state.courseCompleted,
    learningSessionId: state.learningSessionId,
    resumeAt: state.resumeAt,
    heardPartIndex: state.heardPartIndex,
    lessonFinished: state.lessonFinished,
    hasNextLesson: state.hasNextLesson,
    aiConversationId: state.aiConversationId,
  };
}

function view(
  phase: CallPhase,
  speech: string,
  expect: CallExpect,
  keys: IvrCallView['keys'],
  extra: Partial<IvrCallView> = {},
): IvrCallView {
  const call: IvrCallView = { phase, speech, expect, keys, ...extra };
  if (expect !== 'none') call.listen = listenFor(expect, call.noInputTimeoutSec);
  return call;
}

/** Free answers (questions, quiz) may be long and include pauses; short answers end quickly. */
function listenFor(expect: Exclude<CallExpect, 'none'>, noInputTimeoutSec?: number): IvrListen {
  return expect === 'speech'
    ? {
        endSilenceMs: 1500,
        maxSeconds: 45,
        noSpeechSec: noInputTimeoutSec ?? SPEECH_TIMEOUT_SEC,
        keysEndListening: true,
      }
    : {
        endSilenceMs: 900,
        maxSeconds: 8,
        noSpeechSec: noInputTimeoutSec ?? CONFIRM_TIMEOUT_SEC,
        keysEndListening: true,
      };
}

/** Resume the lesson (or go back to the after-lesson menu) with an optional lead-in sentence. */
export function returnStep(state: LessonCallState, leadIn?: string): LessonCallStep {
  const t = callText(state.language);
  const next = base(state);
  if (state.returnTo === 'after' || state.lessonFinished) {
    return afterMenuStep({ ...next, lessonFinished: true }, leadIn);
  }
  return {
    state: { ...next, menuCode: 'LESSON' },
    call: view('playing', [leadIn, t.resume].filter(Boolean).join(' '), 'none', t.keys.playing, {
      resumeAt: state.resumeAt ?? 0,
    }),
    continueSession: true,
  };
}

export function afterMenuStep(state: LessonCallState, leadIn?: string): LessonCallStep {
  const t = callText(state.language);
  const hasNext = state.hasNextLesson !== false;
  return {
    state: {
      ...base(state),
      menuCode: 'AFTER_LESSON',
      lessonFinished: true,
      afterSilence: state.afterSilence ?? 0,
    },
    call: view(
      'after-lesson',
      [leadIn, t.afterMenu(hasNext)].filter(Boolean).join(' '),
      'digit',
      t.keys.after(hasNext),
      {
        noInputTimeoutSec: AFTER_MENU_TIMEOUT_SEC,
      },
    ),
    continueSession: true,
  };
}

function confirmStep(state: LessonCallState, kind: ConfirmKind, prefix?: string): LessonCallStep {
  const t = callText(state.language);
  return {
    state: {
      ...base(state),
      menuCode: 'LESSON_CONFIRM',
      pendingConfirm: kind,
      unclearCount: state.unclearCount ?? 0,
    },
    call: view(
      'confirm',
      [prefix, t.confirm[kind], t.yesNoHint].filter(Boolean).join(' '),
      'yes-no',
      t.keys.yesNo,
      {
        confirm: kind,
        noInputTimeoutSec: CONFIRM_TIMEOUT_SEC,
      },
    ),
    continueSession: true,
    awaitSpokenText: true,
  };
}

function askStep(state: LessonCallState, returnTo: CallReturn, leadIn?: string): LessonCallStep {
  const t = callText(state.language);
  return {
    state: { ...base(state), menuCode: 'ASK_QUESTION', returnTo },
    call: view('asking', [leadIn, t.askNow].filter(Boolean).join(' '), 'speech', t.keys.speech, {
      noInputTimeoutSec: SPEECH_TIMEOUT_SEC,
    }),
    continueSession: true,
    awaitSpokenText: true,
  };
}

function quizStartStep(
  state: LessonCallState,
  returnTo: CallReturn,
  heardPartIndex?: number,
): LessonCallStep {
  const t = callText(state.language);
  return {
    state: {
      ...base(state),
      menuCode: 'VOICE_QUIZ',
      returnTo,
      quizItems: undefined,
      quizIndex: 0,
      quizAnswers: [],
    },
    call: view('working', t.preparingQuiz, 'none', []),
    continueSession: true,
    action: { type: 'start-voice-quiz', lessonId: state.lessonId!, heardPartIndex },
  };
}

function restartStep(state: LessonCallState): LessonCallStep {
  const t = callText(state.language);
  return {
    state: {
      ...base(state),
      menuCode: 'LESSON',
      resumeAt: 0,
      heardPartIndex: 0,
      lessonFinished: false,
    },
    call: view('playing', t.restart, 'none', t.keys.playing, { resumeAt: 0 }),
    continueSession: true,
    action: { type: 'play-lesson', lessonId: state.lessonId!, fresh: false },
  };
}

export function goodbyeStep(state: LessonCallState): LessonCallStep {
  const t = callText(state.language);
  return {
    state: { ...base(state), menuCode: 'MAIN' },
    call: view('ended', t.goodbye, 'none', []),
    continueSession: false,
  };
}

/** Fresh start of a lesson (handoff from USSD, IVR menu selection, continue, next lesson). */
export function startLessonStep(state: LessonCallState, leadIn?: string): LessonCallStep {
  const t = callText(state.language);
  return {
    state: {
      ...base(state),
      menuCode: 'LESSON',
      resumeAt: 0,
      heardPartIndex: 0,
      lessonFinished: false,
    },
    call: view('playing', [leadIn, t.keysHint].filter(Boolean).join(' '), 'none', t.keys.playing, {
      resumeAt: 0,
    }),
    continueSession: true,
    action: { type: 'play-lesson', lessonId: state.lessonId!, fresh: true },
  };
}

export function handleLessonCall(
  state: LessonCallState,
  digits: string,
  context: LessonCallContext,
): LessonCallStep {
  const t = callText(state.language);
  const input = digits.trim().slice(-1);
  const spoken = context.spokenText?.trim() ?? '';
  const event = context.event;
  const lessonId = state.lessonId;
  if (!lessonId) return goodbyeStep(state);

  // `#` ends the call from anywhere inside the lesson call.
  if (input === '#') return goodbyeStep(state);

  switch (state.menuCode) {
    case 'LESSON': {
      const position = clampFraction(context.positionFraction);
      const current: LessonCallState = {
        ...state,
        resumeAt: position ?? state.resumeAt,
        heardPartIndex: Math.max(state.heardPartIndex ?? 0, context.heardPartIndex ?? 0),
        unclearCount: 0,
      };
      if (event === 'lesson-ended') {
        return {
          ...afterMenuStep(
            {
              ...current,
              resumeAt: 0,
              afterSilence: 0,
              hasNextLesson: Boolean(context.nextLesson),
            },
            t.finished,
          ),
          action: { type: 'lesson-finished', lessonId },
        };
      }
      // Handoff / first turn: start playing.
      if (!input && !event) return startLessonStep(current);
      if (input === '8') return confirmStep(current, 'ask');
      if (input === '9') return confirmStep(current, 'quiz');
      if (input === '0') return confirmStep(current, 'repeat');
      // Any other key: keep listening where the farmer was.
      return {
        state: { ...base(current), menuCode: 'LESSON' },
        call: view('playing', '', 'none', t.keys.playing, { resumeAt: current.resumeAt ?? 0 }),
        continueSession: true,
      };
    }

    case 'LESSON_CONFIRM': {
      const kind = state.pendingConfirm ?? 'ask';
      if (event === 'no-input') return returnStep({ ...state, returnTo: 'lesson' });
      const answer = parseYesNo(spoken, input);
      if (answer === null) {
        if ((state.unclearCount ?? 0) >= 1) return returnStep({ ...state, returnTo: 'lesson' });
        return confirmStep(
          { ...state, unclearCount: (state.unclearCount ?? 0) + 1 },
          kind,
          t.unclear,
        );
      }
      if (answer === 'no') return returnStep({ ...state, returnTo: 'lesson' });
      if (kind === 'ask') return askStep(state, 'lesson');
      if (kind === 'quiz') return quizStartStep(state, 'lesson', state.heardPartIndex ?? 0);
      return restartStep(state);
    }

    case 'ASK_QUESTION': {
      if (event === 'no-input' || (!spoken && input === '0')) {
        return returnStep(state, t.noQuestion);
      }
      if (!spoken) return askStep(state, state.returnTo ?? 'lesson');
      return {
        state: { ...base(state), menuCode: 'ASK_MORE', returnTo: state.returnTo },
        call: view('working', t.thinking, 'none', []),
        continueSession: true,
        action: { type: 'ask-question', lessonId, question: spoken },
      };
    }

    case 'ASK_MORE': {
      if (event === 'no-input') return returnStep(state);
      const answer = parseYesNo(spoken, input);
      if (answer === 'yes') return askStep(state, state.returnTo ?? 'lesson');
      if (answer === null && (state.unclearCount ?? 0) < 1) {
        return askMoreStep({ ...state, unclearCount: (state.unclearCount ?? 0) + 1 }, t.unclear);
      }
      return returnStep(state);
    }

    case 'VOICE_QUIZ': {
      const items = state.quizItems ?? [];
      const index = state.quizIndex ?? 0;
      if (!items[index]) return returnStep(state);
      if (input === '*')
        return returnStep({ ...state, quizItems: undefined, quizAnswers: undefined });
      if (event === 'no-input' || !spoken) {
        if ((state.quizSilence ?? 0) < 1) {
          return quizQuestionStep(
            { ...state, quizSilence: (state.quizSilence ?? 0) + 1 },
            t.repeatQuestion,
          );
        }
        return {
          state: { ...state, quizSilence: 0 },
          call: view('working', t.noted, 'none', []),
          continueSession: true,
          action: { type: 'answer-voice-quiz', lessonId, answer: null },
        };
      }
      return {
        state: { ...state, quizSilence: 0 },
        call: view('working', t.noted, 'none', []),
        continueSession: true,
        action: { type: 'answer-voice-quiz', lessonId, answer: spoken },
      };
    }

    case 'AFTER_LESSON': {
      const choice = input || spokenAfterChoice(spoken);
      if (event === 'no-input' || (!choice && !spoken)) {
        const silence = (state.afterSilence ?? 0) + 1;
        if (silence >= AFTER_MENU_MAX_SILENCE) return goodbyeStep(state);
        return afterMenuStep({ ...state, afterSilence: silence });
      }
      const reset = {
        ...state,
        afterSilence: 0,
        returnTo: 'after' as const,
        hasNextLesson: Boolean(context.nextLesson),
      };
      if (choice === '#') return goodbyeStep(state);
      if (choice === '0') return restartStep({ ...reset, lessonFinished: false });
      if (choice === '8') return askStep(reset, 'after');
      if (choice === '9') return quizStartStep(reset, 'after', undefined);
      if (choice === '1') {
        if (!context.nextLesson) return afterMenuStep(reset, t.noNext);
        const next = context.nextLesson;
        return {
          ...startLessonStep(
            {
              language: state.language,
              menuCode: 'LESSON',
              courseId: next.courseId,
              lessonId: next.lessonId,
            },
            t.nextLesson(next.title),
          ),
          action: { type: 'next-lesson', courseId: next.courseId, lessonId: next.lessonId },
        };
      }
      return afterMenuStep(reset, t.invalid);
    }
  }

  return returnStep(state);
}

export function askMoreStep(state: LessonCallState, leadIn?: string): LessonCallStep {
  const t = callText(state.language);
  return {
    state: {
      ...base(state),
      menuCode: 'ASK_MORE',
      returnTo: state.returnTo,
      unclearCount: state.unclearCount ?? 0,
    },
    call: view(
      'ask-more',
      [leadIn, t.anotherQuestion, t.yesNoHint].filter(Boolean).join(' '),
      'yes-no',
      t.keys.yesNo,
      {
        noInputTimeoutSec: CONFIRM_TIMEOUT_SEC,
      },
    ),
    continueSession: true,
    awaitSpokenText: true,
  };
}

export function quizQuestionStep(state: LessonCallState, leadIn?: string): LessonCallStep {
  const t = callText(state.language);
  const items = state.quizItems ?? [];
  const index = state.quizIndex ?? 0;
  const item = items[index];
  if (!item) return returnStep(state);
  return {
    state: { ...state, menuCode: 'VOICE_QUIZ' },
    call: view(
      'quiz-question',
      [leadIn, t.question(index + 1, item.question)].filter(Boolean).join(' '),
      'speech',
      t.keys.quiz,
      {
        quiz: { index: index + 1, total: items.length },
        noInputTimeoutSec: SPEECH_TIMEOUT_SEC,
      },
    ),
    continueSession: true,
    awaitSpokenText: true,
  };
}

/** After the AI generated questions (or found too little content). */
export function quizReadyStep(
  state: LessonCallState,
  items: VoiceQuizItem[],
  heardPercent: number,
): LessonCallStep {
  const t = callText(state.language);
  if (!items.length) return returnStep(state, t.tooEarly);
  return quizQuestionStep(
    {
      ...state,
      menuCode: 'VOICE_QUIZ',
      quizItems: items,
      quizIndex: 0,
      quizAnswers: [],
      quizSilence: 0,
      quizHeardPercent: heardPercent,
    },
    t.quizIntro(items.length),
  );
}

export function quizSummary(answers: VoiceQuizAnswer[]) {
  const total = answers.length;
  const correct = answers.filter((answer) => answer.correct).length;
  const percentage = total ? Math.round((correct / total) * 100) : 0;
  return { total, correct, percentage };
}

/** Speech after the last answer: score, encouragement and the right answers for missed questions. */
export function quizResultSpeech(language: Language, answers: VoiceQuizAnswer[]): string {
  const t = callText(language);
  const { total, correct, percentage } = quizSummary(answers);
  const verdict = percentage >= 80 ? t.praise : percentage >= 50 ? t.encourage : t.retry;
  const corrections = answers
    .map((answer, index) => (answer.correct ? '' : t.correction(index + 1, answer.expected)))
    .filter(Boolean);
  return [t.result(correct, total, percentage), verdict, ...corrections].join(' ');
}
