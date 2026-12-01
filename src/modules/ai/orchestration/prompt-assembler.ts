import { Injectable } from '@nestjs/common';
import type { AssembledPrompt, PromptAssembler, PromptAssemblyInput } from './ai.interfaces';

const PLACEHOLDER = /\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;

/** Placeholder names in a template, in order of first use. */
export function extractVariables(content: string): string[] {
  const names = new Set<string>();
  for (const match of content.matchAll(PLACEHOLDER)) names.add(match[1]);
  return [...names];
}

/**
 * How every farmer answer is organised, for every channel: the same text is shown in the
 * app and read aloud on basic phones (with its formatting removed), so it must be short,
 * focused and structured. Labels follow the answer language.
 */
export function answerFormat(language: string): string {
  const rw = language !== 'English';
  const advice = rw ? 'Inama' : 'Advice';
  const warning = rw ? 'Icyitonderwa' : 'Warning';
  const expert = rw
    ? "umujyanama w'ubuhinzi cyangwa agronome"
    : 'an agronomist or extension officer';
  return [
    'Answer format (always follow it):',
    `- Write in ${language}, with simple words a Rwandan farmer uses every day.`,
    "1. Direct answer: answer the farmer's exact question in 1-2 short sentences first. No greeting, no introduction, do not restate the question.",
    '2. Key points: 2-4 short bullets ("- "), or numbered steps ("1. ") when it is a procedure.',
    `3. Practical advice: one line "> **${advice}:** " saying what the farmer should do now, with a practical example when useful.`,
    `4. Warning: only when there is a real risk, one line "> **${warning}:** ".`,
    '5. Follow-up: only if you need one detail to answer correctly, end with one short question.',
    '- At most 120 words. No headings, tables, emojis or links. Do not repeat information.',
    '- Stay on the question asked. Use the approved knowledge and the lesson when provided.',
    `- Never invent agricultural facts, doses, varieties, prices or statistics. If the information is missing or uncertain, say so plainly and advise consulting ${expert}.`,
  ].join('\n');
}

/**
 * Joins prompt versions and active safety policies into a system prompt and substitutes
 * {{variable}} placeholders. Unknown placeholders are left empty and reported, never guessed.
 * Approved knowledge is always included: in the {{context}} placeholder when a template
 * has one, otherwise in its own section. The shared answer format comes last.
 */
@Injectable()
export class TemplatePromptAssembler implements PromptAssembler {
  assemble(input: PromptAssemblyInput): AssembledPrompt {
    const missing = new Set<string>();
    const used = new Set<string>();
    const render = (content: string) =>
      content.replace(PLACEHOLDER, (_, name: string) => {
        used.add(name);
        const value = input.variables[name];
        if (value === undefined) {
          missing.add(name);
          return '';
        }
        return value;
      });

    const sections = input.parts.map((part) => render(part.content).trim()).filter(Boolean);
    const context = input.variables.context?.trim();
    if (context && !used.has('context')) {
      sections.push(`Approved knowledge (answer from it and cite it):\n${context}`);
    }
    const lesson = input.variables.lessonContext?.trim();
    if (lesson) {
      sections.push(
        `The lesson the farmer is studying (use it when it answers the question):\n${lesson}`,
      );
    }
    if (input.policies.length > 0) {
      const rules = input.policies.map((policy) => {
        const lines = [policy.instructions.trim()];
        for (const restriction of policy.restrictions) lines.push(`- ${restriction}`);
        return lines.join('\n');
      });
      sections.push(`Safety policies:\n${rules.join('\n\n')}`);
    }
    sections.push(answerFormat(input.variables.language || 'Kinyarwanda'));

    return {
      system: sections.join('\n\n'),
      messages: [...input.history, { role: 'user', content: input.question }],
      promptVersionIds: input.parts.map((part) => part.promptVersionId),
      policyVersionIds: input.policies.map((policy) => policy.policyVersionId),
      missingVariables: [...missing],
    };
  }
}
