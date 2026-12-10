import { parseGeneratedMcqs } from './course-assessment-generator';

describe('parseGeneratedMcqs', () => {
  it('parses a fenced JSON array', () => {
    const raw = `\`\`\`json
[{"text":"Q1?","options":["A","B","C","D"],"correctIndex":2,"explanation":"Because."}]
\`\`\``;
    expect(parseGeneratedMcqs(raw)).toEqual([
      {
        text: 'Q1?',
        options: ['A', 'B', 'C', 'D'],
        correctIndex: 2,
        explanation: 'Because.',
      },
    ]);
  });

  it('accepts objects with a questions key', () => {
    const raw = JSON.stringify({
      questions: [{ question: 'Ni iki?', options: ['1', '2'], correctIndex: 1 }],
    });
    expect(parseGeneratedMcqs(raw)).toEqual([
      { text: 'Ni iki?', options: ['1', '2'], correctIndex: 1, explanation: undefined },
    ]);
  });
});