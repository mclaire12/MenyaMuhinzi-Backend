import { Language } from '../../generated/prisma/client';
import type { LessonScriptPart } from './telephony-learning.service';

export interface VoiceQuizQuestion {
  question: string;
  expected: string;
}

export interface VoiceQuizGrade {
  correct: boolean;
  feedback: string;
}

type Chat = {
  complete: (
    messages: { role: 'system' | 'user'; content: string }[],
    options?: { maxTokens?: number; temperature?: number },
  ) => Promise<string | null>;
};

const MIN_HEARD_CHARS = 40;
const MAX_QUESTIONS = 3;

/**
 * Lesson text the farmer has actually heard: subtitle parts 0..heardPartIndex
 * (whole lesson when the index is undefined). Intro/outro carry no teaching content.
 */
export function heardLessonText(parts: LessonScriptPart[], heardPartIndex?: number): string {
  const last =
    heardPartIndex === undefined ? parts.length - 1 : Math.min(heardPartIndex, parts.length - 1);
  return parts
    .slice(0, last + 1)
    .filter((part) => part.kind !== 'intro' && part.kind !== 'outro')
    .map((part) => part.text.trim())
    .filter(Boolean)
    .join('\n');
}

/** One question per ~section heard, at most three, none when too little was heard. */
export function questionCount(heardText: string): number {
  if (heardText.length < MIN_HEARD_CHARS) return 0;
  const sections = heardText.split('\n').filter((line) => line.trim().length >= 30).length;
  return Math.max(1, Math.min(MAX_QUESTIONS, sections));
}

function extractJson(raw: string | null): unknown {
  if (!raw) return null;
  const cleaned = raw
    .replace(/<think>[\s\S]*?<\/think>/g, '')
    .replace(/```(?:json)?/g, '')
    .trim();
  const start = cleaned.search(/[[{]/);
  if (start < 0) return null;
  const open = cleaned[start];
  const end = cleaned.lastIndexOf(open === '[' ? ']' : '}');
  if (end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    // Some models list objects one after another ("{..}\n{..}") instead of an array.
    const objects = topLevelObjects(cleaned)
      .map((chunk) => {
        try {
          return JSON.parse(chunk) as unknown;
        } catch {
          return null;
        }
      })
      .filter((value) => value !== null);
    return objects.length ? objects : null;
  }
}

/** Splits text into its top-level `{...}` blocks, respecting quoted strings. */
function topLevelObjects(text: string): string[] {
  const blocks: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (char === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) blocks.push(text.slice(start, i + 1));
    }
  }
  return blocks;
}

export function parseQuizQuestions(raw: string | null, count: number): VoiceQuizQuestion[] {
  const parsed = extractJson(raw);
  // Models answer with an array, { questions: [...] }, or — for one question — a bare object.
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object'
      ? Array.isArray((parsed as { questions?: unknown }).questions)
        ? (parsed as { questions: unknown[] }).questions
        : [parsed]
      : [];
  return list
    .map((item) => {
      const value = item as { question?: unknown; expected?: unknown; answer?: unknown };
      const question = typeof value.question === 'string' ? value.question.trim() : '';
      const expected =
        typeof value.expected === 'string'
          ? value.expected.trim()
          : typeof value.answer === 'string'
            ? value.answer.trim()
            : '';
      return { question, expected };
    })
    .filter((item) => item.question && item.expected)
    .slice(0, count);
}

/** Template questions when no AI provider answers: one per heard section. */
export function fallbackQuizQuestions(
  heardText: string,
  count: number,
  language: Language,
): VoiceQuizQuestion[] {
  const sections = heardText
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length >= 30);
  return sections.slice(0, count).map((section) => {
    const firstSentence = (section.split(/(?<=[.!?])\s+/)[0] ?? section).trim();
    const topic = firstSentence
      .split(/\s+/)
      .slice(0, 6)
      .join(' ')
      .replace(/[.,;:!?]+$/, '');
    return {
      question:
        language === Language.rw
          ? `Mu magambo make, ni iki wize ku bijyanye na "${topic}"?`
          : `In a few words, what did you learn about "${topic}"?`,
      expected: firstSentence.slice(0, 220),
    };
  });
}

function significantWords(textValue: string): string[] {
  return textValue
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 3);
}

/** Keyword overlap grading used when no AI provider is available. */
export function fallbackGrade(
  expected: string,
  answer: string,
  language: Language,
): VoiceQuizGrade {
  const wanted = new Set(significantWords(expected));
  const given = significantWords(answer);
  // Kinyarwanda adds prefixes ("uhira" → "nuhira"), so match word stems both ways.
  const overlap = [...wanted].filter((word) =>
    given.some((candidate) => candidate.includes(word) || word.includes(candidate)),
  ).length;
  const correct = wanted.size > 0 && overlap / wanted.size >= 0.3;
  return {
    correct,
    feedback: correct
      ? language === Language.rw
        ? 'Ni byo.'
        : 'Correct.'
      : language === Language.rw
        ? 'Si byo neza.'
        : 'Not quite.',
  };
}

export async function generateVoiceQuiz(input: {
  lessonTitle: string;
  heardText: string;
  language: Language;
  chat: Chat;
}): Promise<VoiceQuizQuestion[]> {
  const count = questionCount(input.heardText);
  if (!count) return [];
  const rw = input.language === Language.rw;
  let raw: string | null = null;
  try {
    raw = await input.chat.complete(
      [
        {
          role: 'system',
          content: rw
            ? `Uri umwarimu w'ubuhinzi. Isuzumabumenyi rireba niba umuhinzi yibuka ibyo ISOMO ryavuze. Tegura ibibazo ${count} bigufi mu Kinyarwanda, bishingiye GUSA ku gice cy'isomo umuhinzi yumvise, n'iyo isomo ryaba ryoroshye. Ntugenzure ukuri kw'isomo kandi ntugire ikindi usubiza. Buri kibazo gisubizwa mu magambo make mu ijwi; "expected" ni igisubizo gito kivuye mu isomo. Garura JSON gusa, urutonde rw'ibintu ${count}: [{"question":"...","expected":"..."}].`
            : `You are an agricultural teacher. The assessment checks whether the farmer remembers what THE LESSON said. Write ${count} short spoken questions based ONLY on the lesson part the farmer heard, even if the lesson is simple. Do not judge the lesson's accuracy and do not refuse. Each must be answerable in a few spoken words; "expected" is a short answer taken from the lesson. Return JSON only, an array of exactly ${count} items: [{"question":"...","expected":"..."}].`,
        },
        {
          role: 'user',
          content: `Lesson: ${input.lessonTitle}\nHeard so far:\n${input.heardText.slice(0, 2400)}`,
        },
      ],
      { maxTokens: 500, temperature: 0.3 },
    );
  } catch {
    raw = null;
  }
  const questions = parseQuizQuestions(raw, count);
  return questions.length
    ? questions
    : fallbackQuizQuestions(input.heardText, count, input.language);
}

export async function gradeVoiceAnswer(input: {
  question: string;
  expected: string;
  answer: string;
  lessonText: string;
  language: Language;
  chat: Chat;
}): Promise<VoiceQuizGrade> {
  const rw = input.language === Language.rw;
  let raw: string | null = null;
  try {
    raw = await input.chat.complete(
      [
        {
          role: 'system',
          content: rw
            ? `Uri umwarimu w'ubuhinzi. Reba niba igisubizo cy'umuhinzi gihuye n'igisubizo cyitezwe (ibisobanuro bihuye birahagije, amagambo ashobora gutandukana). Garura JSON gusa: {"correct":true|false,"feedback":"interuro imwe mu Kinyarwanda"}.`
            : `You are an agricultural teacher. Decide whether the farmer's answer matches the expected answer in meaning (wording may differ). Return JSON only: {"correct":true|false,"feedback":"one short sentence"}.`,
        },
        {
          role: 'user',
          content: `Lesson notes:\n${input.lessonText.slice(0, 1500)}\n\nQuestion: ${input.question}\nExpected: ${input.expected}\nFarmer answer: ${input.answer}`,
        },
      ],
      { maxTokens: 160, temperature: 0 },
    );
  } catch {
    raw = null;
  }
  const parsed = extractJson(raw) as { correct?: unknown; feedback?: unknown } | null;
  if (parsed && typeof parsed.correct === 'boolean') {
    return {
      correct: parsed.correct,
      feedback: typeof parsed.feedback === 'string' ? parsed.feedback.trim() : '',
    };
  }
  return fallbackGrade(input.expected, input.answer, input.language);
}
