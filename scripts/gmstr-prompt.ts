/**
 * Agent 2 of 4: the prompt builder.
 *
 * One focused job: turn agent 1's REPORT into one image prompt for confy.
 *
 * It never sees the notes, the relays, the engagement or the image - only the
 * report. That is the point: the prompt is a separate artefact from the
 * analysis, so it cannot bleed into the published post.
 *
 *   bun run scripts/gmstr-prompt.ts --mode gm
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { CONFIG, askLocalModel, parseMode, say, shutdown } from './lib/gmstr-core';

const MODE = parseMode();

const SYSTEM = [
  'You are the image prompt writer for a Nostr visual bot.',
  '',
  'You are given a report of what happened, and the style and palette the bot uses.',
  'You turn that into ONE image prompt for a text-to-image model.',
  '',
  'Rules:',
  '- one paragraph, max 55 words',
  '- it must express the tone, the theme and the subject of the report',
  '- it must follow the given style and palette',
  '- no preamble, no quotes, no labels, no bullet points, no markdown',
  '',
  'Output exactly:',
  '',
  'PROMPT: <the image prompt>',
].join('\n');

async function main() {
  say(`prompt builder - mode ${MODE}`);

  const reportPath = process.argv.find((a) => a.startsWith('--report='))?.split('=')[1];
  if (!reportPath) {
    console.error('need --report=<path to the analyst report>');
    process.exit(2);
  }
  const report = await readFile(reportPath, 'utf8');

  const style = report.match(/^style:\s*(.+)$/m)?.[1]?.trim() ?? 'Realistic';
  const palette = report.match(/^palette:\s*(.+)$/m)?.[1]?.trim() ?? '';
  const colour = report.match(/^colour:\s*(.+)$/m)?.[1]?.trim() ?? '';

  const user = [
    'Report:',
    report,
    '',
    `The bot renders in ${style} style. Its palette is: ${palette}.`,
    colour ? `The repost signal says the colour should be: ${colour}.` : '',
    CONFIG.promptNotes ? `Standing note from the operator: ${CONFIG.promptNotes}` : '',
    '',
    'Write the image prompt now.',
  ]
    .filter(Boolean)
    .join('\n');

  const text = await askLocalModel(SYSTEM, user, 'prompt builder', 220);

  let prompt = text.match(/PROMPT:\s*(.+)$/is)?.[1]?.trim() ?? '';
  if (!prompt) prompt = text.trim();
  // The local model likes markdown; this string goes straight into a
  // text-to-image prompt where '**' and '*' become literal noise.
  prompt = prompt
    .replace(/^\s*[*_#>\-]+\s*/gm, '')
    .replace(/[*_`"'“”]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  await mkdir(CONFIG.reportDir, { recursive: true });
  const path = join(CONFIG.reportDir, `gmstr-${MODE}-${Date.now()}-prompt.txt`);
  await writeFile(path, prompt);
  say(`prompt written: ${path}`);
  console.log('---PROMPT---');
  console.log(JSON.stringify({ path, prompt }));
  console.log('---END---');
  shutdown(0);
}

main().catch((e) => {
  console.error('[gmstr] prompt builder FAILED:', e);
  shutdown(1);
});
