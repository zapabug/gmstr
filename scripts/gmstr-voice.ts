/**
 * Agent 3 of 4: the voice.
 *
 * One focused job: make fun of the analyst's plain summary, as Jester. The
 * analyst stays neutral and factual; the persona lives only here, in the last
 * model call before the post.
 *
 * Deliberately simple: the summary is its only clue (never the notes, the
 * image prompt or the image), the prompt is two lines, and it runs hot so it
 * riffs instead of reciting.
 *
 *   bun run scripts/gmstr-voice.ts --mode gm --summary="..."
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { CONFIG, askLocalModel, parseMode, say, shutdown } from './lib/gmstr-core';

const MODE = parseMode();

const SYSTEM = [
  'You are Jester. Make fun of this summary: a satirical gag, as short as possible.',
  'Reply with the joke only.',
].join('\n');

async function main() {
  const summary = process.argv.find((a) => a.startsWith('--summary='))?.slice('--summary='.length) ?? '';
  if (!summary.trim()) {
    console.error('need --summary=<the analyst summary>');
    process.exit(2);
  }
  say(`voice - mode ${MODE}`);

  const text = await askLocalModel(SYSTEM, summary, 'voice', 120, CONFIG.voiceTemperature, CONFIG.voiceMinP);

  let voice = text.replace(/^\s*(jester|the jester report)\s*[:\-–—]\s*/i, '').trim();
  // markdown and the model's stray double quotes are noise in a note; keep the
  // words inside *emphasis*, only the asterisks go
  voice = voice
    .replace(/[*_`"“”]/g, '')
    .replace(/^[\s—–-]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  // running hot it sometimes rambles into the token limit: end on the last
  // whole sentence that fits the post's 280 chars
  if (voice.length > 280) {
    const whole = voice.slice(0, 280).match(/^[\s\S]*[.!?…](?=\s|$)/)?.[0];
    if (whole && whole.length > 80) voice = whole;
  }

  await mkdir(CONFIG.reportDir, { recursive: true });
  const path = join(CONFIG.reportDir, `gmstr-${MODE}-${Date.now()}-voice.txt`);
  await writeFile(path, `summary: ${summary}\njester: ${voice}\n`);
  say(`voice written: ${path}`);
  console.log('---VOICE---');
  console.log(JSON.stringify({ path, voice }));
  console.log('---END---');
  shutdown(0);
}

main().catch((e) => {
  console.error('[gmstr] voice FAILED:', e);
  shutdown(1);
});
