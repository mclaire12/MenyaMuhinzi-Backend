export type GeneratedMcq = {
  text: string;
  options: string[];
  correctIndex: number;
  explanation?: string;
};

export function parseGeneratedMcqs(raw: string | null | undefined, max = 15): GeneratedMcq[] {
  if (!raw?.trim()) return [];
  let json = raw.trim();
  const fence = json.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) json = fence[1]!.trim();
  const start = json.indexOf('[');
  const end = json.lastIndexOf(']');
  if (start >= 0 && end > start) json = json.slice(start, end + 1);
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  const rows = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { questions?: unknown }).questions)
      ? (parsed as { questions: unknown[] }).questions
      : [];
  const out: GeneratedMcq[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const record = row as Record<string, unknown>;
    const text = String(record.text ?? record.question ?? '').trim();
    const optionsRaw = record.options ?? record.choices ?? record.answers;
    if (!text || !Array.isArray(optionsRaw)) continue;
    const options = optionsRaw
      .map((item) => (typeof item === 'string' ? item : String((item as { text?: string })?.text ?? '')).trim())
      .filter(Boolean);
    if (options.length < 2) continue;
    let correctIndex = Number(record.correctIndex ?? record.correctOptionIndex ?? record.answerIndex ?? -1);
    if (!Number.isInteger(correctIndex) || correctIndex < 0) {
      const key = String(record.correct ?? record.answer ?? '').trim();
      correctIndex = options.findIndex((option) => option === key);
      if (correctIndex < 0 && /^[1-4]$/.test(key)) correctIndex = Number(key) - 1;
    }
    if (correctIndex < 0 || correctIndex >= options.length) continue;
    const explanation = String(record.explanation ?? record.reason ?? '').trim() || undefined;
    out.push({ text, options: options.slice(0, 4), correctIndex, explanation });
    if (out.length >= max) break;
  }
  return out;
}