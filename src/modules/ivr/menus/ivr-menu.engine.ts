import type { Language } from '../../../generated/prisma/client';
import type {
  TelephonyCourseOption,
  TelephonyLessonOption,
  TelephonyModuleOption,
} from '../../telephony/telephony-learning.service';
import {
  handleLessonCall,
  LESSON_CALL_CODES,
  startLessonStep,
  type IvrCallView,
  type LessonCallAction,
  type LessonCallCode,
  type LessonCallState,
  type LessonCallStep,
} from './ivr-lesson-call';

export type IvrMenuCode =
  | 'LANGUAGE'
  | 'MAIN'
  | 'COURSE_LIST'
  | 'MY_COURSES'
  | 'COURSE_CONFIRM'
  | 'MODULE_LIST'
  | 'LESSON_LIST'
  | LessonCallCode;

export interface IvrSessionState extends Omit<LessonCallState, 'menuCode'> {
  menuCode: IvrMenuCode;
  moduleId?: string;
  coursePage?: number;
  modulePage?: number;
  lessonPage?: number;
  courseOptions?: TelephonyCourseOption[];
  moduleOptions?: TelephonyModuleOption[];
  lessonOptions?: TelephonyLessonOption[];
}

export type IvrMenuAction = { type: 'enroll'; courseId: string } | LessonCallAction;

export interface IvrMenuStep {
  message: string;
  state: IvrSessionState;
  continueSession: boolean;
  playLesson?: boolean;
  awaitSpokenText?: boolean;
  /** Structured in-lesson call view (speech, expected input, timeouts). */
  call?: IvrCallView;
  action?: IvrMenuAction;
}

export interface IvrMenuContext {
  courses: TelephonyCourseOption[];
  modules?: TelephonyModuleOption[];
  lessons?: TelephonyLessonOption[];
  continuation?: { courseId: string; lessonId: string };
  progressSummary: string;
  audioAvailable: boolean;
  /** When true, lessons are spoken as text (phone simulator / no voice provider). */
  textLessonMode?: boolean;
  /** Spoken text from ASR or the phone simulator (question, yes/no, quiz answer). */
  spokenText?: string;
  /** Phone-side events: silence after a prompt, or the lesson audio reached its end. */
  event?: 'no-input' | 'lesson-ended';
  /** Lesson position (0..1) when the key was pressed. */
  positionFraction?: number;
  /** Subtitle part reached when the key was pressed. */
  heardPartIndex?: number;
  /** Lesson after the current one in course order, when known. */
  nextLesson?: { courseId: string; lessonId: string; title: string } | null;
}

const PAGE_SIZE = 8;

export function initialIvrState(language: Language): IvrSessionState {
  return { language, menuCode: 'LANGUAGE' };
}

/** Jump straight into a lesson after a USSD handoff. */
export function lessonHandoffState(
  language: Language,
  courseId: string,
  lessonId: string,
): IvrSessionState {
  return { language, menuCode: 'LESSON', courseId, lessonId };
}

export function handleIvrInput(
  state: IvrSessionState,
  digits: string,
  context: IvrMenuContext,
): IvrMenuStep {
  if (LESSON_CALL_CODES.includes(state.menuCode)) {
    return fromLessonCall(
      handleLessonCall(state, digits, {
        event: context.event,
        spokenText: context.spokenText,
        positionFraction: context.positionFraction,
        heardPartIndex: context.heardPartIndex,
        nextLesson: context.nextLesson,
      }),
    );
  }
  const input = digits.trim().slice(-1);
  if (state.menuCode === 'LANGUAGE') {
    if (!input) {
      return result(state, welcomePrompt(state.language));
    }
    if (input === '1' || input === '2') {
      const language = input === '1' ? 'rw' : 'en';
      return result({ ...state, language, menuCode: 'MAIN' }, mainPrompt(language));
    }
    if (input === '0') return result({ ...state, menuCode: 'MAIN' }, mainPrompt(state.language));
    return invalid(state, languagePrompt(state.language));
  }

  if (state.menuCode === 'MAIN') {
    if (!input) return result(state, mainPrompt(state.language));
    if (input === '0')
      return result(state, state.language === 'rw' ? 'Murakoze.' : 'Thank you.', false);
    if (input === '1') {
      return listResult(
        { ...state, menuCode: 'COURSE_LIST', coursePage: 0 },
        context.courses,
        state.language,
      );
    }
    if (input === '2') {
      return listResult(
        { ...state, menuCode: 'MY_COURSES', coursePage: 0 },
        context.courses.filter((course) => course.activeEnrollment || course.completedEnrollment),
        state.language,
      );
    }
    if (input === '3') {
      if (!context.continuation) {
        return result(
          state,
          withMainMenu(
            state.language,
            state.language === 'rw' ? 'Nta somo ryo gukomeza.' : 'No lesson to continue.',
          ),
        );
      }
      const nextState = {
        ...state,
        menuCode: 'LESSON' as const,
        courseId: context.continuation.courseId,
        lessonId: context.continuation.lessonId,
      };
      return playStep(nextState, context);
    }
    if (input === '4') return result(state, withMainMenu(state.language, context.progressSummary));
    if (input === '5')
      return result({ ...state, menuCode: 'LANGUAGE' }, languagePrompt(state.language));
    if (input === '6')
      return result(state, withMainMenu(state.language, ...helpLines(state.language)));
    return invalid(state, mainPrompt(state.language));
  }

  if (state.menuCode === 'COURSE_LIST' || state.menuCode === 'MY_COURSES') {
    const options =
      state.menuCode === 'MY_COURSES'
        ? context.courses.filter((course) => course.activeEnrollment || course.completedEnrollment)
        : context.courses;
    return selectFromList(state, input, options, 'coursePage', state.language, (selected) => {
      const nextState = {
        ...state,
        courseId: selected.id,
        courseCompleted: selected.completedEnrollment,
        menuCode:
          selected.activeEnrollment || selected.completedEnrollment
            ? ('MODULE_LIST' as const)
            : ('COURSE_CONFIRM' as const),
        modulePage: 0,
        moduleOptions: context.modules ?? [],
      };
      if (selected.activeEnrollment || selected.completedEnrollment) {
        return listResult(nextState, context.modules ?? [], state.language);
      }
      return result(nextState, confirmPrompt(state.language, selected.title));
    });
  }

  if (state.menuCode === 'COURSE_CONFIRM') {
    if (input === '0') return result({ ...state, menuCode: 'MAIN' }, mainPrompt(state.language));
    if (input !== '1' || !state.courseId) {
      const title = context.courses.find((course) => course.id === state.courseId)?.title;
      return invalid(state, confirmPrompt(state.language, title));
    }
    const nextState = {
      ...state,
      menuCode: 'MODULE_LIST' as const,
      modulePage: 0,
      moduleOptions: context.modules ?? [],
    };
    return {
      ...listResult(nextState, context.modules ?? [], state.language),
      action: { type: 'enroll', courseId: state.courseId },
    };
  }

  if (state.menuCode === 'MODULE_LIST') {
    return selectFromList(
      state,
      input,
      state.moduleOptions ?? [],
      'modulePage',
      state.language,
      (selected) =>
        listResult(
          {
            ...state,
            moduleId: selected.id,
            menuCode: 'LESSON_LIST',
            lessonPage: 0,
            lessonOptions: context.lessons ?? [],
          },
          context.lessons ?? [],
          state.language,
        ),
    );
  }

  if (state.menuCode === 'LESSON_LIST') {
    return selectFromList(
      state,
      input,
      state.lessonOptions ?? [],
      'lessonPage',
      state.language,
      (selected) => playStep({ ...state, lessonId: selected.id, menuCode: 'LESSON' }, context),
    );
  }

  return invalid(state, mainPrompt(state.language));
}

function playStep(state: IvrSessionState, context: IvrMenuContext): IvrMenuStep {
  if (!context.audioAvailable && !context.textLessonMode) {
    return result(
      state,
      state.language === 'rw'
        ? 'Amajwi ntabwo aboneka. Nta serivisi yo gutanga amajwi irashyirwaho.'
        : 'Audio is unavailable. No voice provider is configured.',
    );
  }
  return fromLessonCall(startLessonStep({ ...state, menuCode: 'LESSON' }));
}

function fromLessonCall(step: LessonCallStep): IvrMenuStep {
  return {
    message: step.call.speech,
    state: step.state as IvrSessionState,
    continueSession: step.continueSession,
    awaitSpokenText: step.awaitSpokenText,
    playLesson: step.call.phase === 'playing',
    call: step.call,
    action: step.action,
  };
}

function selectFromList<
  T extends TelephonyCourseOption | TelephonyModuleOption | TelephonyLessonOption,
>(
  state: IvrSessionState,
  input: string,
  options: T[],
  pageProperty: 'coursePage' | 'modulePage' | 'lessonPage',
  language: Language,
  onSelect: (option: T) => IvrMenuStep,
): IvrMenuStep {
  const page = state[pageProperty] ?? 0;
  if (input === '9' && (page + 1) * PAGE_SIZE < options.length) {
    return listResult({ ...state, [pageProperty]: page + 1 }, options, language);
  }
  if (input === '0') return result({ ...state, menuCode: 'MAIN' }, mainPrompt(language));
  const selection = Number.parseInt(input, 10);
  const option = options[page * PAGE_SIZE + selection - 1];
  if (!Number.isInteger(selection) || selection < 1 || selection > PAGE_SIZE || !option)
    return invalid(state, listResult(state, options, language).message);
  return onSelect(option);
}

function listResult(
  state: IvrSessionState,
  options: Array<TelephonyCourseOption | TelephonyModuleOption | TelephonyLessonOption>,
  language: Language,
): IvrMenuStep {
  const property =
    state.menuCode === 'COURSE_LIST' || state.menuCode === 'MY_COURSES'
      ? 'coursePage'
      : state.menuCode === 'MODULE_LIST'
        ? 'modulePage'
        : 'lessonPage';
  const page = state[property] ?? 0;
  const items = options.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const lines = items.length
    ? items.map((item, index) => `${index + 1}. ${item.title}`)
    : [language === 'rw' ? 'Nta masomo aboneka.' : 'Nothing is available.'];
  if ((page + 1) * PAGE_SIZE < options.length) {
    lines.push(language === 'rw' ? '9. Ibikurikira' : '9. More');
  }
  lines.push(language === 'rw' ? '0. Gusubira kuri menu' : '0. Main menu');
  return result(state, menu(lines));
}

/*
 * Menus use the same layout as the USSD channel (*675#): a short heading, then one
 * numbered option per line ("1. Label"). Voice gateways read each line with a pause.
 */
const menu = (lines: string[]): string => lines.filter(Boolean).join('\n');

const MAIN_MENU: Record<Language, string[]> = {
  rw: [
    'MENYAMUHINZI',
    'Hitamo serivisi:',
    '1. Kwiga imboga',
    '2. Amasomo nize',
    '3. Komeza aho nari ngeze',
    '4. Aho ngeze mu myigire',
    '5. Guhindura ururimi',
    '6. Ubufasha',
    '0. Gusohoka',
  ],
  en: [
    'MENYAMUHINZI',
    'Choose a service:',
    '1. Learn vegetables',
    '2. My courses',
    '3. Continue where I stopped',
    '4. My learning progress',
    '5. Change language',
    '6. Help',
    '0. Exit',
  ],
};

function mainPrompt(language: Language): string {
  return menu(MAIN_MENU[language]);
}

/** A notice (progress, help, nothing to continue) above the main menu, as USSD shows it. */
function withMainMenu(language: Language, ...notice: string[]): string {
  return menu([...notice, ...MAIN_MENU[language]]);
}

function welcomePrompt(language: Language): string {
  return language === 'rw'
    ? menu([
        'MENYAMUHINZI',
        'Murakaza neza!',
        'Hitamo ururimi:',
        '1. Kinyarwanda',
        '2. Icyongereza',
      ])
    : menu(['MENYAMUHINZI', 'Welcome!', 'Choose language:', '1. Kinyarwanda', '2. English']);
}

function languagePrompt(language: Language): string {
  return language === 'rw'
    ? menu(['Hitamo ururimi:', '1. Kinyarwanda', '2. Icyongereza', '0. Gusubira inyuma'])
    : menu(['Choose language:', '1. Kinyarwanda', '2. English', '0. Back']);
}

function confirmPrompt(language: Language, title?: string): string {
  return language === 'rw'
    ? menu([title ?? '', '1. Kwiyandikisha', '0. Gusubira inyuma'])
    : menu([title ?? '', '1. Enroll', '0. Back']);
}

function helpLines(language: Language): string[] {
  return language === 'rw'
    ? [
        'Ubufasha: hamagara umufashamyumvire wawe.',
        'Mu isomo:',
        '8. Baza ikibazo',
        '9. Ikizamini',
        '0. Subiramo',
        '*. Rangiza',
      ]
    : [
        'Help: contact your facilitator.',
        'During a lesson:',
        '8. Ask a question',
        '9. Quiz',
        '0. Repeat',
        '*. Finish',
      ];
}

/** Says the choice was not understood, then repeats the current menu (as USSD does). */
function invalid(state: IvrSessionState, prompt: string): IvrMenuStep {
  return result(
    state,
    menu([
      state.language === 'rw'
        ? 'Hitamo neza. Gerageza nanone.'
        : 'Invalid choice. Please try again.',
      prompt,
    ]),
  );
}

function result(state: IvrSessionState, message: string, continueSession = true): IvrMenuStep {
  return { state, message, continueSession };
}
