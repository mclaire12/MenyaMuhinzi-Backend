import { LESSON_BODY_FORMAT } from '../course-generation/course-generation-filler.service';
import {
  lessonPlainText,
  lessonSpeechSections,
  lessonSpeechText,
  plainInline,
} from './lesson-speech';
import { buildLessonScriptParts } from './telephony-learning.service';

const generated = `Inyanya zikenera amazi ahagije kugira ngo zere neza.

## Igihe cyo kuhira

Uhira mu gitondo cyangwa nimugoroba. **Ntukuhire** ku zuba ryinshi.

1. Reba ko ubutaka bwumye.
2. Suka amazi ku *gitsinsi* cy'igihingwa
3. Ntugatose amababi.

> **Icyitonderwa:** Amazi menshi atera indwara z'imizi.

### Ibikoresho

- Indobo
- Ijerekani ifite utwobo

> **Urugero:** Mu Bugesera, abahinzi buhira kabiri mu cyumweru mu gihe cy'izuba.

---

| Igihe | Amazi |
|-------|-------|
| Izuba | Litiro 2 |

Soma byinshi kuri [MINAGRI](https://www.minagri.gov.rw) cyangwa https://example.rw/info.`;

describe('lesson speech (text sent to the Kinyarwanda voice)', () => {
  it('removes every Markdown symbol but keeps the words and sentence punctuation', () => {
    const text = lessonPlainText(generated);
    expect(text).not.toMatch(/[#*_`|>~]/);
    expect(text).not.toMatch(/https?:|www\./);
    expect(text).toContain('Ntukuhire ku zuba ryinshi.');
    expect(text).toContain("Suka amazi ku gitsinsi cy'igihingwa.");
    expect(text).toContain("Icyitonderwa: Amazi menshi atera indwara z'imizi.");
    expect(text).toContain('Soma byinshi kuri MINAGRI cyangwa');
    expect(text).toContain('Izuba, Litiro 2.');
  });

  it('reads each heading once, followed by its content, with pauses between items', () => {
    const sections = lessonSpeechSections(generated);
    expect(sections.map((section) => section.title)).toEqual([
      '',
      'Igihe cyo kuhira',
      'Ibikoresho',
    ]);
    expect(sections[1]!.text).toBe(
      "Uhira mu gitondo cyangwa nimugoroba. Ntukuhire ku zuba ryinshi. Reba ko ubutaka bwumye. Suka amazi ku gitsinsi cy'igihingwa. Ntugatose amababi. Icyitonderwa: Amazi menshi atera indwara z'imizi.",
    );
    // List items without punctuation still end with a pause.
    expect(sections[2]!.text).toMatch(/^Indobo\. Ijerekani ifite utwobo\./);
  });

  it('starts with the lesson title read naturally', () => {
    expect(lessonSpeechText('**Kuhira** inyanya', '## Intangiriro\nAmazi ni ingenzi')).toBe(
      'Kuhira inyanya. Intangiriro. Amazi ni ingenzi.',
    );
  });

  it('keeps meaningful punctuation and plain text untouched', () => {
    expect(plainInline('Ese ubutaka burumye? Yego: buhire, buhoro.')).toBe(
      'Ese ubutaka burumye? Yego: buhire, buhoro.',
    );
    expect(lessonPlainText('Amazi ni ingenzi')).toBe('Amazi ni ingenzi.');
    expect(lessonPlainText(null)).toBe('');
  });

  it('skips code blocks and callout markers', () => {
    expect(lessonPlainText('```json\n{"a":1}\n```\n> [!TIP] Hinga ku gihe')).toBe(
      'Inama: Hinga ku gihe.',
    );
  });
});

describe('IVR lesson script parts', () => {
  const parts = buildLessonScriptParts({
    title: 'Kuhira inyanya',
    description: 'Uko wuhira **inyanya** neza.',
    mainContent: generated,
    learningObjectives: ['Kumenya igihe cyo kuhira'],
  });

  it('greets with the title, then the summary, the sections and the closing', () => {
    expect(parts[0]!.text).toBe('Muraho! Aha ni MenyaMuhinzi. Isomo: Kuhira inyanya.');
    expect(parts[1]!.text).toBe('Uko wuhira inyanya neza.');
    expect(parts.at(-1)!.kind).toBe('outro');
    expect(parts.find((part) => part.title === 'Igihe cyo kuhira')!.text).toMatch(
      /^Igihe cyo kuhira\. Uhira/,
    );
  });

  it('never speaks formatting characters', () => {
    for (const part of parts) expect(part.text).not.toMatch(/[#*_`|>~]/);
  });

  it('reads objectives only when the lesson has no text yet', () => {
    expect(parts.some((part) => part.kind === 'objective')).toBe(false);
    const empty = buildLessonScriptParts({
      title: 'Kuhira',
      description: null,
      mainContent: null,
      learningObjectives: ['- Kumenya igihe cyo kuhira'],
    });
    expect(empty.map((part) => part.text)).toContain('Kumenya igihe cyo kuhira.');
  });

  it('splits long sections at sentence ends', () => {
    const long = buildLessonScriptParts({
      title: 'T',
      description: null,
      mainContent: Array.from(
        { length: 40 },
        (_, i) => `Interuro ya ${i} ivuga ku buhinzi bw'inyanya.`,
      ).join(' '),
      learningObjectives: [],
    });
    const body = long.filter((part) => part.kind === 'body');
    expect(body.length).toBeGreaterThan(1);
    for (const part of body) {
      expect(part.text.length).toBeLessThanOrEqual(600);
      expect(part.text).toMatch(/\.$/);
    }
  });
});

describe('course generator body format', () => {
  it('asks for headings, numbered steps and highlighted callouts the app can render', () => {
    expect(LESSON_BODY_FORMAT).toContain('## ');
    expect(LESSON_BODY_FORMAT).toContain('> **Icyitonderwa:**');
    expect(LESSON_BODY_FORMAT).toContain('numbered list');
  });
});
