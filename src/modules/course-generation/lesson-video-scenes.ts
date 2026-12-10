export type StoredVideoScene = {
  id: string;
  title: string;
  narration: string;
  image: string;
  seconds: number;
};

export const MM_VIDEO_SCENES_TITLE = 'MM_VIDEO_SCENES';

function stripMarkdown(line: string): string {
  return line
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

function firstSentences(text: string, max = 2): string {
  const clean = stripMarkdown(text);
  const parts = clean.split(/(?<=[.!?])\s+/).filter(Boolean);
  return parts.slice(0, max).join(' ').trim() || clean.slice(0, 220);
}

function splitSections(body: string): { title: string; body: string }[] {
  const sections: { title: string; body: string }[] = [];
  const lines = body.split(/\r?\n/);
  let title = '';
  let chunk: string[] = [];
  const flush = () => {
    const text = chunk.join('\n').trim();
    if (title || text) sections.push({ title: title || 'Isomo', body: text });
    chunk = [];
  };
  for (const line of lines) {
    const head = line.match(/^##\s+(.+)/);
    if (head) {
      flush();
      title = stripMarkdown(head[1]!);
      continue;
    }
    if (line.match(/^###\s+/)) continue;
    chunk.push(line);
  }
  flush();
  if (!sections.length && body.trim()) sections.push({ title: 'Isomo', body: body.trim() });
  return sections;
}

/** Image-led Reba scenes from lesson markdown (no on-screen paragraph dumps). */
export function buildVideoScenesFromLesson(input: {
  lessonId: string;
  lessonTitle: string;
  body: string;
  cropKey: string;
  moduleOrder: number;
  lessonOrder: number;
}): StoredVideoScene[] {
  const crop = input.cropKey || 'tomato';
  const m = input.moduleOrder + 1;
  const l = input.lessonOrder + 1;
  const pool = [
    `media/lessons/${input.lessonId}.jpg`,
    `media/lessons/${crop}-m${m}-l${l}.jpg`,
    `media/lessons/${crop}-m${m}-l${Math.max(1, l === 1 ? 2 : l - 1)}.jpg`,
    `media/lessons/${crop}-m1-l1.jpg`,
  ];

  const sections = splitSections(input.body || input.lessonTitle);
  return sections.map((section, index) => {
    const narration = firstSentences(section.body || input.lessonTitle, 2);
    const seconds = Math.min(45, Math.max(10, Math.round(narration.length / 14) + 8));
    return {
      id: `${input.lessonId}-s${index + 1}`,
      title: section.title,
      narration,
      image: pool[index % pool.length]!,
      seconds,
    };
  });
}