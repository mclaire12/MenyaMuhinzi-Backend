import { hasEnglishLeak, lessonWordTarget, sanitizeLessonMarkdown } from './lesson-kin-polish';

describe('lesson-kin-polish', () => {
  it('detects mixed English in Kinyarwanda lesson text', () => {
    const sample =
      'Karoti rich in beta-carotene, which helps the body make vitamin A.';
    expect(hasEnglishLeak(sample)).toBe(true);
  });

  it('does not flag mostly Kinyarwanda text', () => {
    expect(
      hasEnglishLeak('Karoti ni imboga ikungahaye ku ntungamubiri kandi ifasha ubuzima bwiza.'),
    ).toBe(false);
  });

  it('sanitizes escaped newlines', () => {
    expect(sanitizeLessonMarkdown('Umurongo 1\\n\\nUmurongo 2')).toContain('\n\n');
  });

  it('raises Menya word target for longer lessons', () => {
    expect(lessonWordTarget(30, true)).toBeGreaterThanOrEqual(320);
    expect(lessonWordTarget(8, false)).toBeGreaterThanOrEqual(260);
  });
});