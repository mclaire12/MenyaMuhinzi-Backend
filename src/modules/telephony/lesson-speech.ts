/**
 * Turns lesson text (Markdown written by the course generator or an editor) into what a
 * voice should say: the words only, no formatting symbols, with sentence marks so the voice
 * pauses naturally. Punctuation that matters for speech (. , : ; ? !) is kept.
 */

export interface SpokenSection {
  /** Heading of the section, spoken first ("" when the text has no headings). */
  title: string;
  /** The section's educational content, ready for text-to-speech. */
  text: string;
}

/** Callout labels the generator uses for highlighted information (> **Icyitonderwa:** …). */
const CALLOUT_KINDS: Record<string, string> = {
  warning: 'Icyitonderwa',
  caution: 'Icyitonderwa',
  important: 'Ingenzi',
  note: 'Icyitonderwa',
  tip: 'Inama',
  example: 'Urugero',
};

/** Inline Markdown → plain words. */
export function plainInline(value: string): string {
  return (
    value
      // images: keep nothing (alt text is a description of a picture, not lesson speech)
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      // links: keep the visible words
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      // bare URLs and e-mail-like technical strings are not read aloud
      .replace(/\bhttps?:\/\/\S+/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      // inline code, bold, italic, strike-through (keep the words)
      .replace(/`([^`]*)`/g, '$1')
      .replace(/(\*\*|__)(.+?)\1/g, '$2')
      .replace(/(^|[\s(])[*_]([^*_\s][^*_]*?)[*_](?=[\s).,:;!?]|$)/g, '$1$2')
      .replace(/~~(.+?)~~/g, '$1')
      // any formatting characters left over
      .replace(/[*_#`~|>]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/** Ends a spoken line with a sentence mark so the voice pauses before the next one. */
export function asSentence(value: string): string {
  const text = value
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[,;:]+$/, '');
  if (!text) return '';
  return /[.!?…]$/.test(text) ? text : `${text}.`;
}

/** One Markdown line → spoken words ("" for lines that carry no lesson content). */
function spokenLine(line: string): string {
  let text = line.trim();
  if (!text) return '';
  // horizontal rules, table separators, code fences
  if (/^([-*_=]\s*){3,}$/.test(text) || /^\|?\s*:?-{2,}/.test(text) || /^(```|~~~)/.test(text)) {
    return '';
  }
  // blockquote / callout markers: "> [!TIP] text" or "> **Inama:** text"
  text = text.replace(/^(>\s*)+/, '');
  const callout = text.match(/^\[!(\w+)\]\s*(.*)$/);
  if (callout) {
    const label = CALLOUT_KINDS[callout[1]!.toLowerCase()];
    text = label ? `${label}: ${callout[2] ?? ''}` : (callout[2] ?? '');
  }
  // list markers: "-", "*", "+", "•", "1.", "1)", "a)"
  text = text.replace(/^([-*+•]|\d{1,3}[.)]|[a-z][.)])\s+/i, '');
  // checkboxes
  text = text.replace(/^\[[ xX]\]\s+/, '');
  // table rows: cells become a short list
  if (text.includes('|')) {
    text = text
      .split('|')
      .map((cell) => cell.trim())
      .filter(Boolean)
      .join(', ');
  }
  return asSentence(plainInline(text));
}

/**
 * Splits lesson Markdown into spoken sections: each heading starts a section whose title is
 * read first, followed by its content. Text before the first heading forms an untitled
 * section. Sections without any content are dropped.
 */
export function lessonSpeechSections(markdown: string | null | undefined): SpokenSection[] {
  const lines = (markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
  const sections: { title: string; lines: string[] }[] = [{ title: '', lines: [] }];
  let inCode = false;
  for (const raw of lines) {
    if (/^\s*(```|~~~)/.test(raw)) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    const heading = raw.match(/^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/);
    if (heading) {
      sections.push({ title: plainInline(heading[1] ?? ''), lines: [] });
      continue;
    }
    sections.at(-1)!.lines.push(raw);
  }
  return sections
    .map((section) => ({
      title: section.title.replace(/[.:;,]+$/, '').trim(),
      text: section.lines.map(spokenLine).filter(Boolean).join(' '),
    }))
    .filter((section) => section.text.length > 0);
}

/** Lesson content as plain sentences (headings kept as short sentences), e.g. for USSD screens. */
export function lessonPlainText(markdown: string | null | undefined): string {
  return lessonSpeechSections(markdown)
    .map((section) =>
      [section.title ? asSentence(section.title) : '', section.text].filter(Boolean).join(' '),
    )
    .join(' ');
}

/** All of a lesson's spoken text: the title, then each section heading and its content. */
export function lessonSpeechText(title: string, markdown: string | null | undefined): string {
  return [
    asSentence(plainInline(title)),
    ...lessonSpeechSections(markdown).map((section) =>
      [section.title ? asSentence(section.title) : '', section.text].filter(Boolean).join(' '),
    ),
  ]
    .filter(Boolean)
    .join(' ');
}
