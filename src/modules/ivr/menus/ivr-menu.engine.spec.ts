import {
  handleIvrInput,
  initialIvrState,
  lessonHandoffState,
  type IvrMenuContext,
  type IvrSessionState,
} from './ivr-menu.engine';
import {
  CONFIRM_TIMEOUT_SEC,
  parseYesNo,
  quizReadyStep,
  quizResultSpeech,
  spokenDigit,
} from './ivr-lesson-call';

const context: IvrMenuContext = {
  courses: [],
  progressSummary: '0 active courses',
  audioAvailable: true,
  textLessonMode: true,
};

const playing: IvrSessionState = {
  language: 'rw',
  menuCode: 'LESSON',
  lessonId: 'lesson-1',
  courseId: 'course-1',
};

describe('ivr menu engine', () => {
  it('offers language selection in the preferred language', () => {
    const step = handleIvrInput(initialIvrState('rw'), '', context);
    expect(step.message).toContain('Kinyarwanda');
  });

  describe('menu layout (same as USSD *675#: one numbered option per line)', () => {
    const courses = Array.from({ length: 10 }, (_, index) => ({
      id: `c${index + 1}`,
      title: `Isomo ${index + 1}`,
      cropId: 'x',
      activeEnrollment: false,
      completedEnrollment: false,
    }));
    const lines = (message: string) => message.split('\n');

    it('shows the welcome and language menus one option per line', () => {
      expect(lines(handleIvrInput(initialIvrState('rw'), '', context).message)).toEqual([
        'MENYAMUHINZI',
        'Murakaza neza!',
        'Hitamo ururimi:',
        '1. Kinyarwanda',
        '2. Icyongereza',
      ]);
      const main: IvrSessionState = { language: 'rw', menuCode: 'MAIN' };
      expect(lines(handleIvrInput(main, '5', context).message)).toEqual([
        'Hitamo ururimi:',
        '1. Kinyarwanda',
        '2. Icyongereza',
        '0. Gusubira inyuma',
      ]);
    });

    it('shows the main menu like USSD, in both languages', () => {
      const rw = handleIvrInput(initialIvrState('rw'), '1', context);
      expect(rw.state.menuCode).toBe('MAIN');
      expect(lines(rw.message)).toEqual([
        'MENYAMUHINZI',
        'Hitamo serivisi:',
        '1. Kwiga imboga',
        '2. Amasomo nize',
        '3. Komeza aho nari ngeze',
        '4. Aho ngeze mu myigire',
        '5. Guhindura ururimi',
        '6. Ubufasha',
        '0. Gusohoka',
      ]);
      const en = handleIvrInput(initialIvrState('rw'), '2', context);
      expect(lines(en.message)).toContain('1. Learn vegetables');
      expect(lines(en.message).at(-1)).toBe('0. Exit');
    });

    it('lists courses one per line with paging and a way back', () => {
      const ctx = { ...context, courses };
      const main: IvrSessionState = { language: 'rw', menuCode: 'MAIN' };
      const first = handleIvrInput(main, '1', ctx);
      expect(lines(first.message)).toEqual([
        ...courses.slice(0, 8).map((course, index) => `${index + 1}. ${course.title}`),
        '9. Ibikurikira',
        '0. Gusubira kuri menu',
      ]);
      const second = handleIvrInput(first.state, '9', ctx);
      expect(lines(second.message)).toEqual(['1. Isomo 9', '2. Isomo 10', '0. Gusubira kuri menu']);

      const confirm = handleIvrInput(first.state, '2', ctx);
      expect(confirm.state.menuCode).toBe('COURSE_CONFIRM');
      expect(lines(confirm.message)).toEqual(['Isomo 2', '1. Kwiyandikisha', '0. Gusubira inyuma']);
    });

    it('puts notices above the main menu and repeats the menu after an invalid choice', () => {
      const main: IvrSessionState = { language: 'rw', menuCode: 'MAIN' };
      const progress = lines(handleIvrInput(main, '4', context).message);
      expect(progress[0]).toBe('0 active courses');
      expect(progress).toContain('1. Kwiga imboga');

      const help = lines(handleIvrInput(main, '6', context).message);
      expect(help).toEqual(
        expect.arrayContaining(['8. Baza ikibazo', '9. Ikizamini', '*. Rangiza']),
      );

      const wrong = handleIvrInput(main, '7', context);
      expect(wrong.state.menuCode).toBe('MAIN');
      expect(lines(wrong.message)[0]).toBe('Hitamo neza. Gerageza nanone.');
      expect(lines(wrong.message)).toContain('6. Ubufasha');

      const list = handleIvrInput(main, '1', { ...context, courses }).state;
      const wrongItem = lines(
        handleIvrInput(list, '9', { ...context, courses: courses.slice(0, 3) }).message,
      );
      expect(wrongItem).toEqual([
        'Hitamo neza. Gerageza nanone.',
        '1. Isomo 1',
        '2. Isomo 2',
        '3. Isomo 3',
        '0. Gusubira kuri menu',
      ]);
    });
  });

  it('reports audio unavailable when choosing a lesson without a voice provider', () => {
    const course = {
      id: 'c',
      title: 'T',
      cropId: 'x',
      activeEnrollment: true,
      completedEnrollment: false,
    };
    const noAudio: IvrMenuContext = {
      courses: [course],
      modules: [{ id: 'm', title: 'M' }],
      lessons: [{ id: 'l', title: 'L' }],
      progressSummary: '',
      audioAvailable: false,
    };
    let state: IvrSessionState = { language: 'en', menuCode: 'MAIN' };
    state = handleIvrInput(state, '1', noAudio).state;
    state = handleIvrInput(state, '1', noAudio).state;
    state = handleIvrInput(state, '1', noAudio).state;
    const step = handleIvrInput(state, '1', noAudio);
    expect(step.message).toContain('Audio is unavailable');
    expect(step.action).toBeUndefined();
  });

  it('ends the call on digit 0 from MAIN', () => {
    const step = handleIvrInput({ language: 'rw', menuCode: 'MAIN' }, '0', context);
    expect(step.continueSession).toBe(false);
  });

  it('starts from a USSD lesson handoff with the key hints spoken', () => {
    const step = handleIvrInput(lessonHandoffState('rw', 'course-1', 'lesson-1'), '', context);
    expect(step.action).toEqual({ type: 'play-lesson', lessonId: 'lesson-1', fresh: true });
    expect(step.call?.phase).toBe('playing');
    expect(step.call?.speech).toContain('umunani');
  });

  it('listens for a spoken answer on every prompt that expects one, not while the lesson plays', () => {
    const confirm = handleIvrInput(playing, '8', { ...context, positionFraction: 0.3 });
    expect(confirm.call?.expect).toBe('yes-no');
    expect(confirm.call?.listen).toEqual({
      endSilenceMs: 900,
      maxSeconds: 8,
      noSpeechSec: CONFIRM_TIMEOUT_SEC,
      keysEndListening: true,
    });
    const ask = handleIvrInput(confirm.state, '', { ...context, spokenText: 'yego' });
    expect(ask.call?.expect).toBe('speech');
    expect(ask.call?.listen?.endSilenceMs).toBe(1500);
    const after = handleIvrInput(playing, '', { ...context, event: 'lesson-ended' });
    expect(after.call?.expect).toBe('digit');
    expect(after.call?.listen).toBeDefined();
    expect(
      handleIvrInput(lessonHandoffState('rw', 'c', 'l'), '', context).call?.listen,
    ).toBeUndefined();
  });

  describe('key 8 during the lesson', () => {
    it('asks for confirmation and remembers where the lesson paused', () => {
      const step = handleIvrInput(playing, '8', {
        ...context,
        positionFraction: 0.4,
        heardPartIndex: 3,
      });
      expect(step.state.menuCode).toBe('LESSON_CONFIRM');
      expect(step.call?.speech).toContain('Ese urifuza kubaza ikibazo?');
      expect(step.call?.expect).toBe('yes-no');
      expect(step.call?.noInputTimeoutSec).toBe(CONFIRM_TIMEOUT_SEC);
      expect(step.state.resumeAt).toBe(0.4);
      expect(step.state.heardPartIndex).toBe(3);
    });

    it('yes → "Baza ikibazo cyawe" → answer → asks for another question', () => {
      const confirm = handleIvrInput(playing, '8', { ...context, positionFraction: 0.4 });
      const ask = handleIvrInput(confirm.state, '', { ...context, spokenText: 'Yego' });
      expect(ask.state.menuCode).toBe('ASK_QUESTION');
      expect(ask.call?.speech).toContain('Baza ikibazo cyawe');
      expect(ask.call?.expect).toBe('speech');

      const asked = handleIvrInput(ask.state, '', { ...context, spokenText: 'Ni ryari nuhira?' });
      expect(asked.action).toEqual({
        type: 'ask-question',
        lessonId: 'lesson-1',
        question: 'Ni ryari nuhira?',
      });
      expect(asked.state.menuCode).toBe('ASK_MORE');

      const more = handleIvrInput(asked.state, '', { ...context, spokenText: 'yego' });
      expect(more.state.menuCode).toBe('ASK_QUESTION');
    });

    it('no more questions → resumes exactly where it paused', () => {
      const confirm = handleIvrInput(playing, '8', { ...context, positionFraction: 0.55 });
      const ask = handleIvrInput(confirm.state, '1', context);
      const asked = handleIvrInput(ask.state, '', { ...context, spokenText: 'Ikibazo?' });
      const done = handleIvrInput(asked.state, '', { ...context, spokenText: 'Oya' });
      expect(done.call?.phase).toBe('playing');
      expect(done.call?.resumeAt).toBe(0.55);
      expect(done.call?.speech).toContain('Reka dukomeze isomo');
    });

    it('oya / hoya / no → "Reka dukomeze isomo" and resume', () => {
      for (const word of ['Oya', 'hoya', 'no']) {
        const confirm = handleIvrInput(playing, '8', { ...context, positionFraction: 0.3 });
        const step = handleIvrInput(confirm.state, '', { ...context, spokenText: word });
        expect(step.call?.phase).toBe('playing');
        expect(step.call?.resumeAt).toBe(0.3);
        expect(step.call?.speech).toContain('Reka dukomeze isomo');
      }
    });

    it('silence after the question (key pressed by mistake) resumes the lesson', () => {
      const confirm = handleIvrInput(playing, '8', { ...context, positionFraction: 0.2 });
      const step = handleIvrInput(confirm.state, '', { ...context, event: 'no-input' });
      expect(step.call?.phase).toBe('playing');
      expect(step.call?.resumeAt).toBe(0.2);
    });

    it('re-asks once when the reply is unclear, then continues the lesson', () => {
      const confirm = handleIvrInput(playing, '8', { ...context, positionFraction: 0.2 });
      const again = handleIvrInput(confirm.state, '', { ...context, spokenText: 'mmm' });
      expect(again.state.menuCode).toBe('LESSON_CONFIRM');
      expect(again.call?.speech).toContain('Ntabwo numvise neza');
      const resumed = handleIvrInput(again.state, '', { ...context, spokenText: 'eee' });
      expect(resumed.call?.phase).toBe('playing');
    });

    it('silence while recording the question resumes the lesson', () => {
      const confirm = handleIvrInput(playing, '8', { ...context, positionFraction: 0.6 });
      const ask = handleIvrInput(confirm.state, '', { ...context, spokenText: 'yego' });
      const step = handleIvrInput(ask.state, '', { ...context, event: 'no-input' });
      expect(step.call?.phase).toBe('playing');
      expect(step.call?.resumeAt).toBe(0.6);
    });
  });

  describe('key 9 during the lesson', () => {
    it('asks for confirmation, then prepares questions from what was heard', () => {
      const confirm = handleIvrInput(playing, '9', {
        ...context,
        positionFraction: 0.5,
        heardPartIndex: 2,
      });
      expect(confirm.call?.speech).toContain('Ese urifuza gukora isuzumabumenyi?');
      const start = handleIvrInput(confirm.state, '', { ...context, spokenText: 'Yigo' });
      expect(start.action).toEqual({
        type: 'start-voice-quiz',
        lessonId: 'lesson-1',
        heardPartIndex: 2,
      });
    });

    it('asks questions one by one and sends each answer to be kept', () => {
      const confirm = handleIvrInput(playing, '9', {
        ...context,
        positionFraction: 0.5,
        heardPartIndex: 2,
      });
      const start = handleIvrInput(confirm.state, '1', context);
      const ready = quizReadyStep(
        start.state,
        [
          { question: 'Q1?', expected: 'A1' },
          { question: 'Q2?', expected: 'A2' },
        ],
        50,
      );
      expect(ready.call.phase).toBe('quiz-question');
      expect(ready.call.speech).toContain('Ikibazo cya 1: Q1?');
      expect(ready.call.quiz).toEqual({ index: 1, total: 2 });

      const answered = handleIvrInput(ready.state as IvrSessionState, '', {
        ...context,
        spokenText: 'A1',
      });
      expect(answered.action).toEqual({
        type: 'answer-voice-quiz',
        lessonId: 'lesson-1',
        answer: 'A1',
      });
    });

    it('repeats a question once on silence, then records it as unanswered', () => {
      const ready = quizReadyStep(
        { ...playing, menuCode: 'VOICE_QUIZ' },
        [{ question: 'Q1?', expected: 'A1' }],
        40,
      );
      const repeat = handleIvrInput(ready.state as IvrSessionState, '', {
        ...context,
        event: 'no-input',
      });
      expect(repeat.call?.speech).toContain('Ndongere nkubaze');
      const skipped = handleIvrInput(repeat.state, '', { ...context, event: 'no-input' });
      expect(skipped.action).toEqual({
        type: 'answer-voice-quiz',
        lessonId: 'lesson-1',
        answer: null,
      });
    });

    it('says when too little of the lesson was heard', () => {
      const step = quizReadyStep({ ...playing, resumeAt: 0.05, returnTo: 'lesson' }, [], 5);
      expect(step.call.phase).toBe('playing');
      expect(step.call.speech).toContain('Ntabwo uragera kure');
    });

    it('speaks the score and the right answers for missed questions', () => {
      const speech = quizResultSpeech('rw', [
        { question: 'Q1', expected: 'A1', answer: 'A1', correct: true, feedback: '' },
        { question: 'Q2', expected: 'A2', answer: null, correct: false, feedback: '' },
      ]);
      expect(speech).toContain('Wabonye 1 kuri 2');
      expect(speech).toContain('amanota 50 ku ijana');
      expect(speech).toContain('Ku kibazo cya 2, igisubizo ni: A2');
    });
  });

  describe('key 0 during the lesson', () => {
    it('yes restarts the lesson from the beginning', () => {
      const confirm = handleIvrInput(playing, '0', { ...context, positionFraction: 0.7 });
      expect(confirm.call?.speech).toContain('Ese urifuza ko dusubiramo isomo?');
      const step = handleIvrInput(confirm.state, '', { ...context, spokenText: 'yes' });
      expect(step.call?.phase).toBe('playing');
      expect(step.call?.resumeAt).toBe(0);
      expect(step.action).toEqual({ type: 'play-lesson', lessonId: 'lesson-1', fresh: false });
    });

    it('no or silence continues where the lesson was', () => {
      const confirm = handleIvrInput(playing, '0', { ...context, positionFraction: 0.7 });
      expect(handleIvrInput(confirm.state, '2', context).call?.resumeAt).toBe(0.7);
      expect(
        handleIvrInput(confirm.state, '', { ...context, event: 'no-input' }).call?.resumeAt,
      ).toBe(0.7);
    });
  });

  describe('after the lesson', () => {
    const next = { courseId: 'course-1', lessonId: 'lesson-2', title: 'Kuhira' };
    const finish = () =>
      handleIvrInput(playing, '', {
        ...context,
        event: 'lesson-ended',
        positionFraction: 1,
        nextLesson: next,
      });

    it('marks the lesson finished and speaks the four options', () => {
      const step = finish();
      expect(step.action).toEqual({ type: 'lesson-finished', lessonId: 'lesson-1' });
      expect(step.state.menuCode).toBe('AFTER_LESSON');
      expect(step.call?.speech).toContain('gusubiramo isomo, kanda zeru');
      expect(step.call?.speech).toContain('kubaza ibibazo ku isomo, kanda umunani');
      expect(step.call?.speech).toContain('gukora isuzumabumenyi, kanda icyenda');
      expect(step.call?.speech).toContain('kwiga isomo rikurikira, kanda rimwe');
      expect(step.call?.speech).toContain('Ushobora no kuvuga icyo wifuza');
    });

    it('accepts the choice by voice as well as by key (voice first, keys still work)', () => {
      const after = finish().state;
      const say = (spokenText: string) =>
        handleIvrInput(after, '', { ...context, spokenText, nextLesson: next });
      expect(say('Ndashaka gusubiramo isomo').call?.phase).toBe('playing');
      expect(say('Ndashaka kubaza ikibazo').state.menuCode).toBe('ASK_QUESTION');
      expect(say('isuzumabumenyi').call?.phase).toBe('working');
      expect(say('isomo rikurikira').action).toEqual({
        type: 'next-lesson',
        courseId: 'course-1',
        lessonId: 'lesson-2',
      });
      expect(say('soza').call?.phase).toBe('ended');
      expect(say('umunani').state.menuCode).toBe('ASK_QUESTION');
      expect(say('ibitoki byeze').state.menuCode).toBe('AFTER_LESSON');
      expect(handleIvrInput(after, '8', context).state.menuCode).toBe('ASK_QUESTION');
    });

    it('1 goes straight to the next lesson', () => {
      const step = handleIvrInput(finish().state, '1', { ...context, nextLesson: next });
      expect(step.action).toEqual({
        type: 'next-lesson',
        courseId: 'course-1',
        lessonId: 'lesson-2',
      });
      expect(step.state.lessonId).toBe('lesson-2');
      expect(step.call?.speech).toContain('Kuhira');
    });

    it('8 and 9 work without a confirmation question and return to the menu', () => {
      const after = finish().state;
      const ask = handleIvrInput(after, '8', { ...context, nextLesson: next });
      expect(ask.state.menuCode).toBe('ASK_QUESTION');
      const asked = handleIvrInput(ask.state, '', { ...context, spokenText: 'Ikibazo' });
      const back = handleIvrInput(asked.state, '', { ...context, spokenText: 'oya' });
      expect(back.state.menuCode).toBe('AFTER_LESSON');

      const quiz = handleIvrInput(after, '9', { ...context, nextLesson: next });
      expect(quiz.action).toEqual({
        type: 'start-voice-quiz',
        lessonId: 'lesson-1',
        heardPartIndex: undefined,
      });
    });

    it('0 replays the lesson from the start', () => {
      const step = handleIvrInput(finish().state, '0', { ...context, nextLesson: next });
      expect(step.call?.resumeAt).toBe(0);
      expect(step.state.menuCode).toBe('LESSON');
    });

    it('does not offer 1 when there is no next lesson', () => {
      const step = handleIvrInput(playing, '', {
        ...context,
        event: 'lesson-ended',
        nextLesson: null,
      });
      expect(step.call?.speech).not.toContain('kanda rimwe');
      const pressed = handleIvrInput(step.state, '1', { ...context, nextLesson: null });
      expect(pressed.call?.speech).toContain('Nta rindi somo');
    });

    it('repeats the menu on silence and ends the call after three silences', () => {
      let state = finish().state;
      for (let i = 0; i < 2; i += 1) {
        const step = handleIvrInput(state, '', { ...context, event: 'no-input', nextLesson: next });
        expect(step.continueSession).toBe(true);
        state = step.state;
      }
      const last = handleIvrInput(state, '', { ...context, event: 'no-input', nextLesson: next });
      expect(last.continueSession).toBe(false);
    });

    it('# ends the call', () => {
      expect(handleIvrInput(finish().state, '#', context).continueSession).toBe(false);
    });
  });

  it('understands yes/no in Kinyarwanda and English, by voice or keypad', () => {
    expect(parseYesNo('Yego', '')).toBe('yes');
    expect(parseYesNo('yigo cyane', '')).toBe('yes');
    expect(parseYesNo('Yes.', '')).toBe('yes');
    expect(parseYesNo('Oya', '')).toBe('no');
    expect(parseYesNo('hoya', '')).toBe('no');
    expect(parseYesNo('No', '')).toBe('no');
    expect(parseYesNo('', '1')).toBe('yes');
    expect(parseYesNo('', '2')).toBe('no');
    expect(parseYesNo('ndabona', '')).toBeNull();
    expect(spokenDigit('umunani')).toBe('8');
  });
});
