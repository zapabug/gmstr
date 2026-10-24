/**
 * Agent 2 of 4: the prompt builder.
 *
 * One focused job: turn agent 1's REPORT into one image prompt for confy.
 *
 * It never sees the notes, the relays, the engagement or the image - only the
 * report. That is the point: the prompt is a separate artefact from the
 * analysis, so it cannot bleed into the published post.
 *
 *   pnpm exec tsx scripts/gmstr-prompt.ts --mode gm
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { contextFor } from './lib/gmstr-context';
import { CONFIG, askLocalModel, parseMode, say, shutdown } from './lib/gmstr-core';

const MODE = parseMode();

const NO_TEXT =
  'Purely visual image with no text, no letters, no words, no numbers, no logos and no writing anywhere.';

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
  '- the image must contain NO text: no letters, words, numbers, logos, screens with writing, captions or watermarks',
  '- never quote figures, names or brand names from the report; show them as shapes, light, objects or scenes instead',
  '',
  'Output exactly:',
  '',
  'PROMPT: <the image prompt>',
].join('\n');

// The image is the window's sentiment and topics (the report: zaps -> theme,
// replies -> subject, reposts -> colour). The most engaging reply is a second
// signal for the feeling, never the subject itself.
const PICK_NOTE =
  'This exchange got the strongest reaction. Let its mood colour the scene. Draw the vibe and feeling of what people are saying as a scene with characters, objects and light - never its literal words, names, brands or writing.';

async function main() {
  const pickPath = process.argv.find((a) => a.startsWith('--pick='))?.split('=')[1];
  const pick = pickPath ? JSON.parse(await readFile(pickPath, 'utf8')) : null;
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

  const background = pick ? await contextFor(`${pick.post} ${pick.reply}`) : '';

  const user = [
    'Report:',
    report,
    background ? `Background:\n${background}` : '',
    pick ? `Strongest reaction - Post: ${pick.post}\nReply: ${pick.reply}\n${PICK_NOTE}` : '',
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
  // Flux has no negative prompt, so the ban has to be in the positive text.
  // 'signage' is deliberately not in it: signs in a scene are fine.
  prompt = `${prompt} ${NO_TEXT}`;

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
