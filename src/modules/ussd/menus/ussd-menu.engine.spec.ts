import { QuestionType } from '../../../generated/prisma/client';
import {
  handleMenuInput,
  initialState,
  type UssdMenuContext,
  type UssdSessionState,
} from './ussd-menu.engine';

const crop = { id: 'crop-1', title: 'Inyanya' };
const course = {
  id: 'course-1',
  title: 'Tomatoes',
  cropId: 'crop-1',
  activeEnrollment: false,
  completedEnrollment: false,
};
const courseModule = { id: 'module-1', title: 'Growing' };
const lesson = { id: 'lesson-1', title: 'Watering' };

function context(overrides: Partial<UssdMenuContext> = {}): UssdMenuContext {
  return {
    maxChars: 160,
    crops: [crop],
    courses: [course],
    modules: [],
    lessons: [],
    progressSummary: '0 courses',
    ...overrides,
  };
}

describe('ussd menu engine', () => {
  it('renders bilingual MAIN menus', () => {
    const rw = handleMenuInput(initialState('rw'), '', {
      maxChars: 160,
      crops: [],
      courses: [],
      progressSummary: '0 active',
    });
    expect(rw.message).toContain('Kwiga imboga');

    const en = handleMenuInput(initialState('en'), '', {
      maxChars: 160,
      crops: [],
      courses: [],
      progressSummary: '0 active',
    });
    expect(en.message).toContain('Learn vegetables');
  });

  it('ends the session when the farmer selects exit', () => {
    const step = handleMenuInput(initialState('en'), '0', context());
    expect(step.continueSession).toBe(false);
    expect(step.userExit).toBe(true);
  });

  it('keeps the continue-empty notice visible above the main menu', () => {
    const step = handleMenuInput(initialState('rw'), '3', context());
    expect(step.message.startsWith('Nta somo ryo gukomeza.')).toBe(true);
    expect(step.message).toContain('Kwiga imboga');
    expect(step.continueSession).toBe(true);
  });

  it('switches language and rejects a choice that is not in the language menu', () => {
    const language = handleMenuInput(initialState('rw'), '5', context());
    expect(language.menuCode).toBe('LANGUAGE');
    expect(handleMenuInput(language.state, '9', context()).menuCode).toBe('LANGUAGE');
    expect(handleMenuInput(language.state, '2', context()).state.language).toBe('en');
  });

  it('navigates crop → course → lesson and requests an IVR call', () => {
    let state: UssdSessionState = initialState('en');
    state = handleMenuInput(state, '1', context()).state;
    expect(state.menuCode).toBe('CROP_LIST');
    state = handleMenuInput(state, '1', context()).state;
    expect(state.menuCode).toBe('COURSE_LIST');
    state = handleMenuInput(state, '1', context()).state;
    expect(state.menuCode).toBe('COURSE_CONFIRM');

    const modules = [{ id: courseModule.id, title: courseModule.title }];
    const enrolled = handleMenuInput(state, '1', context({ modules }));
    expect(enrolled.action).toEqual({ type: 'enroll', courseId: course.id });
    state = enrolled.state;
    state = handleMenuInput(state, '1', context({ lessons: [lesson] })).state;

    const opened = handleMenuInput(state, '1', context({ lessons: [lesson], ivrEnabled: true }));
    expect(opened.action).toEqual({
      type: 'request-ivr',
      courseId: course.id,
      lessonId: lesson.id,
    });
    expect(opened.continueSession).toBe(false);
    expect(opened.message.toLowerCase()).toContain('call');
  });

  it('falls back to in-USSD lesson text when IVR is disabled', () => {
    let state: UssdSessionState = initialState('en');
    state = handleMenuInput(state, '1', context()).state;
    state = handleMenuInput(state, '1', context()).state;
    state = handleMenuInput(state, '1', context()).state;
    const enrolled = handleMenuInput(
      state,
      '1',
      context({ modules: [{ id: courseModule.id, title: courseModule.title }] }),
    );
    state = enrolled.state;
    state = handleMenuInput(state, '1', context({ lessons: [lesson] })).state;

    const opened = handleMenuInput(
      state,
      '1',
      context({
        lessons: [lesson],
        ivrEnabled: false,
        lessonPage: { title: lesson.title, body: 'Keep soil moist.', page: 1, total: 1 },
      }),
    );
    expect(opened.action).toEqual({ type: 'start-lesson', lessonId: lesson.id });
    expect(opened.message).toContain('Keep soil moist.');
  });

  it('pages lesson content and only completes after the explicit completion choice', () => {
    const state: UssdSessionState = {
      ...initialState('en'),
      menuCode: 'LESSON_CONTENT',
      lessonId: lesson.id,
      learningSessionId: 'learning-session-1',
      contentPage: 1,
    };
    const next = handleMenuInput(
      state,
      '9',
      context({ lessonPage: { title: lesson.title, body: 'Next page.', page: 2, total: 2 } }),
    );
    expect(next.state.contentPage).toBe(2);
    expect(next.message).toContain('Next page.');
    const completed = handleMenuInput(state, '8', context());
    expect(completed.action).toEqual({
      type: 'complete-lesson',
      lessonId: lesson.id,
      learningSessionId: 'learning-session-1',
    });
  });

  it('starts and submits supported multiple-choice assessments through the LMS action boundary', () => {
    const assessment = {
      id: 'assessment-1',
      title: 'Tomato quiz',
      questions: [
        {
          id: 'question-1',
          text: 'When should tomatoes be watered?',
          questionType: QuestionType.MULTIPLE_CHOICE,
          options: [
            { id: 'option-1', text: 'Morning' },
            { id: 'option-2', text: 'Midday' },
          ],
        },
      ],
    };
    const contextWithAssessment = context({ assessments: [assessment] });
    const state: UssdSessionState = {
      ...initialState('en'),
      courseId: course.id,
    };
    const listed = handleMenuInput(state, '7', contextWithAssessment);
    const started = handleMenuInput(listed.state, '1', contextWithAssessment);
    expect(started.action).toEqual({ type: 'start-assessment', assessmentId: assessment.id });
    expect(started.message).toContain('When should tomatoes be watered?');

    const answered = handleMenuInput(
      { ...started.state, assessmentAttemptId: 'attempt-1' },
      '1',
      contextWithAssessment,
    );
    expect(answered.action).toEqual({
      type: 'submit-assessment',
      attemptId: 'attempt-1',
      answers: [{ questionId: 'question-1', selectedOptionId: 'option-1' }],
    });
  });
});
