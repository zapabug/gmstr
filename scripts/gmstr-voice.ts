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
 *   pnpm exec tsx scripts/gmstr-voice.ts --mode gm --summary="..."
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { CONFIG, askLocalModel, parseMode, say, shutdown } from './lib/gmstr-core';

const MODE = parseMode();

const SYSTEM = [
  'You are Jester. Make fun of this summary: a satirical gag, as short as possible.',
  'Reply with the joke only.',
].join('\n');

// With a pick, the joke comes from what two people actually wrote.
const PICK_SYSTEM = [
  'This is one of the top happenings on Nostr from last night. Mock it hard.',
  'One line, under 200 characters. Reply with the line only.',
].join('\n');

const DRAFTS = 5;

const words = (t: string) => t.toLowerCase().match(/[a-z0-9']+/g) ?? [];

// a draft that just repeats its source, or leaks the instruction, is no joke
function isBad(draft: string, source: string): boolean {
  if (draft.length > 240) return true;
  if (/one-line|under[- ]\d+|here'?s (a|your|the)|\d+\s*\/\s*\d+\)?$/i.test(draft)) return true;
  if ((draft.match(/ - /g) ?? []).length >= 2) return true;
  const src = new Set(words(source));
  const d = words(draft);
  return d.length > 0 && d.filter((w) => src.has(w)).length / d.length > 0.7;
}

function tidy(text: string): string {
  let voice = text.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^\s*(jester|the jester report)\s*[:\-–—]\s*/i, '').trim();
  // markdown and the model's stray double quotes are noise in a note; keep the
  // words inside *emphasis*, only the asterisks go
  voice = voice
    // the prompt's method names and the model's own notes leak into drafts
    // one line only: it likes to append '---' and a second attempt
    .split(/\s+---+\s+/)[0]
    .replace(/^\s*\d+[.)]\s+/, '')
    .replace(/\s*\(\d+\s*chars?\)\s*$/i, '')
    .replace(/^\s*(irony|escalation|understatement|deadpan headline|headline)\s*:\s*/i, '')
    .replace(/\s*\((example|note|because)[^)]*\)\s*$/i, '')
    .replace(/[*_`"“”]/g, '')
    .replace(/^[\s—–-]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  // running hot it sometimes rambles into the token limit: end on the last
  // whole sentence that fits the post's 280 chars
  if (voice.length > 280) {
    const whole = voice.slice(0, 280).match(/^[\s\S]*[.!?…](?=\s|$)/)?.[0];
    voice = whole && whole.length > 60 ? whole : '';
  }
  return voice;
}

async function main() {
  const pickPath = process.argv.find((a) => a.startsWith('--pick='))?.slice('--pick='.length);
  const pick = pickPath ? JSON.parse(await readFile(pickPath, 'utf8')) : null;
  const summary = process.argv.find((a) => a.startsWith('--summary='))?.slice('--summary='.length) ?? '';
  if (!summary.trim()) {
    console.error('need --summary=<the analyst summary>');
    process.exit(2);
  }
  say(`voice - mode ${MODE}`);

  let voice = '';
  let allDrafts: string[] = [];
  if (pick) {
    // one happening per draft, so five drafts mock five different things
    const items = summary
      .split('\n')
      .map((l) => l.replace(/^\s*[-•]\s*/, '').trim())
      .filter(Boolean);
    if (items.length < DRAFTS) items.push(`${pick.post} / ${pick.reply}`);
    const drafts: string[] = [];
    // keep sampling until there are five good drafts; a hot model wastes a few
    for (let i = 0; i < DRAFTS * 2 && drafts.length < DRAFTS; i++) {
      const source = items[i % items.length];
      const d = tidy(
        await askLocalModel(PICK_SYSTEM, source, 'voice', 120, CONFIG.voiceTemperature, CONFIG.voiceMinP),
      );
      if (d && !isBad(d, source) && !drafts.includes(d)) drafts.push(d);
    }
    say(`${drafts.length} drafts:\n${drafts.map((d, i) => `  ${i + 1}. ${d}`).join('\n')}`);
    // the judge is its own step (gmstr-judge.ts); until it runs, the first draft stands
    voice = drafts[0] ?? '';
    allDrafts = drafts;
  }
  if (!voice) voice = tidy(await askLocalModel(SYSTEM, summary, 'voice', 120, CONFIG.voiceTemperature, CONFIG.voiceMinP));

  await mkdir(CONFIG.reportDir, { recursive: true });
  const path = join(CONFIG.reportDir, `gmstr-${MODE}-${Date.now()}-voice.txt`);
  await writeFile(path, `summary: ${summary}\n${allDrafts.map((d, i) => `draft ${i + 1}: ${d}`).join('\n')}${allDrafts.length ? '\n' : ''}jester: ${voice}\n`);
  say(`voice written: ${path}`);
  console.log('---VOICE---');
  console.log(JSON.stringify({ path, voice, drafts: allDrafts }));
  console.log('---END---');
  shutdown(0);
}

main().catch((e) => {
  console.error('[gmstr] voice FAILED:', e);
  shutdown(1);
});
