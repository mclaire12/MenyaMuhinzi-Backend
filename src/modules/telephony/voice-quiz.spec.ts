import {
  fallbackGrade,
  generateVoiceQuiz,
  gradeVoiceAnswer,
  heardLessonText,
  parseQuizQuestions,
  questionCount,
} from './voice-quiz';
import type { LessonScriptPart } from './telephony-learning.service';

const parts: LessonScriptPart[] = [
  { kind: 'intro', title: 'Intangiriro', text: 'Muraho! Aha ni MenyaMuhinzi.' },
  {
    kind: 'section',
    title: 'Ubutaka',
    text: "Tegura ubutaka neza mbere yo gutera amashu, ushyiremo ifumbire y'imborera.",
  },
  {
    kind: 'section',
    title: 'Kuhira',
    text: "Uhira amashu buri munsi mu gitondo cyangwa nimugoroba mu gihe cy'izuba ryinshi.",
  },
  { kind: 'outro', title: 'Iherezo', text: 'Isomo rirangiye.' },
];

const silentChat = { complete: async () => null };

describe('voice quiz helpers', () => {
  it('uses only the parts already heard, without intro/outro', () => {
    expect(heardLessonText(parts, 1)).toContain('Tegura ubutaka');
    expect(heardLessonText(parts, 1)).not.toContain('Uhira');
    expect(heardLessonText(parts, 1)).not.toContain('Muraho');
    expect(heardLessonText(parts)).toContain('Uhira');
  });

  it('asks nothing when too little was heard and at most three questions', () => {
    expect(questionCount(heardLessonText(parts, 0))).toBe(0);
    expect(questionCount(heardLessonText(parts))).toBe(2);
    expect(questionCount(Array.from({ length: 6 }, () => 'x'.repeat(40)).join('\n'))).toBe(3);
  });

  it('parses AI JSON (array or wrapped, with fences or think tags)', () => {
    expect(parseQuizQuestions('```json\n[{"question":"Q?","expected":"A"}]\n```', 3)).toEqual([
      { question: 'Q?', expected: 'A' },
    ]);
    expect(
      parseQuizQuestions('<think>x</think>{"questions":[{"question":"Q","answer":"A"}]}', 3),
    ).toEqual([{ question: 'Q', expected: 'A' }]);
    // One requested question often comes back as a bare object.
    expect(parseQuizQuestions('{\n "question": "Q?",\n "expected": "A"\n}', 1)).toEqual([
      { question: 'Q?', expected: 'A' },
    ]);
    // …or several objects without an enclosing array.
    expect(
      parseQuizQuestions('{"question":"Q1","expected":"A1"}\n{"question":"Q2 {x}","expected":"A2"}', 3),
    ).toEqual([
      { question: 'Q1', expected: 'A1' },
      { question: 'Q2 {x}', expected: 'A2' },
    ]);
    expect(parseQuizQuestions('not json', 3)).toEqual([]);
  });

  it('falls back to template questions from the heard content without AI', async () => {
    const questions = await generateVoiceQuiz({
      lessonTitle: 'Amashu',
      heardText: heardLessonText(parts, 1),
      language: 'rw',
      chat: silentChat,
    });
    expect(questions).toHaveLength(1);
    expect(questions[0].question).toContain('Tegura ubutaka');
  });

  it('grades by meaning with AI and by keywords without it', async () => {
    const ai = { complete: async () => '{"correct": true, "feedback": "Ni byo"}' };
    await expect(
      gradeVoiceAnswer({
        question: 'Q',
        expected: 'A',
        answer: 'B',
        lessonText: '',
        language: 'rw',
        chat: ai,
      }),
    ).resolves.toEqual({ correct: true, feedback: 'Ni byo' });

    expect(
      fallbackGrade('Uhira mu gitondo cyangwa nimugoroba', 'nuhira mu gitondo', 'rw').correct,
    ).toBe(true);
    expect(fallbackGrade('Uhira mu gitondo cyangwa nimugoroba', 'sinzi', 'rw').correct).toBe(false);
  });
});
