/**
 * Detects English leakage in Kinyarwanda lesson bodies (common after NLLB translation)
 * and light markdown cleanup before optional Gemini rewrite.
 */

const EN_STOP = new Set([
  'the',
  'and',
  'with',
  'that',
  'this',
  'from',
  'which',
  'contain',
  'helps',
  'rich',
  'vitamin',
  'fiber',
  'body',
  'make',
  'your',
  'their',
  'they',
  'have',
  'has',
  'are',
  'was',
  'were',
  'for',
  'you',
  'can',
  'will',
]);

/** True when several common English words appear in Latin script (mixed lesson). */
export function hasEnglishLeak(text: string): boolean {
  const words = text.toLowerCase().match(/[a-z]{3,}/g) ?? [];
  let hits = 0;
  for (const word of words) {
    if (EN_STOP.has(word)) hits += 1;
    if (hits >= 2) return true;
  }
  return false;
}

export function sanitizeLessonMarkdown(body: string): string {
  return body
    .replace(/\\n/g, '\n')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function lessonWordTarget(minutes: number, useMenya: boolean): number {
  const m = Math.max(5, minutes || 8);
  if (useMenya) return Math.min(720, Math.max(320, Math.round(m * 52)));
  return Math.min(620, Math.max(260, Math.round(m * 42)));
}