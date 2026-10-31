/**
 * Agent 3 of 4: the voice.
 *
 * One focused job: make fun of the analyst's plain summary, as Jester. The
 * analyst stays neutral and factual; the persona lives only here, in the last
 * model call before the post.
 *
 * Deliberately simple: the summary is its only clue (never the notes, the
 * image prompt or the image), the prompt is short, and it runs hot so it
 * riffs instead of reciting. The guard rails are in code, not in the prompt:
 * a hot model ignores prompts, so a draft that picks on a person, talks to
 * the reader, or only covers one happening is dropped before the judge.
 *
 *   pnpm exec tsx scripts/gmstr-voice.ts --mode gm --summary="..."
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { CONFIG, askLocalModel, parseMode, say, shutdown } from './lib/gmstr-core';

const MODE = parseMode();

// who Jester is: a simple court fool, cheeky and a little naughty, never crude
const PERSONA =
  'You are Jester, a simple court jester with a knack for talking back: playful, teasing and a little naughty, with a wink, never crude or blunt. You answer the news with a cheeky retort, like a fool who gets away with it.';

// the joke is about the day, never about a person
const RULES = [
  'Tease the ideas, the trends and the network itself. Never a person or an account: no names, no handles, no "you".',
  'Use only what is listed. Invent no facts, numbers or events.',
  'You watch from the court and comment. Never pretend to be a poster: no "I", "my", "we", and no slang like "bro".',
  'Cheeky and naughty is fine; hard swearing, slurs and cruelty are not.',
  'Reply with the joke only.',
];

// hard swearing is out; the model swears by default and a prompt does not stop it
const PROFANITY =
  /\b(fuck\w*|shit\w*|bullshit|bitch\w*|bastard\w*|asshole\w*|arse\w*|dick\w*|cock\w*|cunt\w*|piss\w*|wank\w*|twat\w*|prick\w*|slut\w*|whore\w*|retard\w*|fag\w*|nigg\w*|douche\w*|motherfuck\w*|wtf|stfu)\b/i;

const SYSTEM = [
  PERSONA,
  'Make fun of this summary: a satirical gag, as short as possible.',
  ...RULES,
].join('\n');

// the whole day in one line: each draft has to tie several happenings together
const DAY_SYSTEM = [
  PERSONA,
  'These are the top happenings on Nostr from last night.',
  'Write ONE joke, one line, under 200 characters, that plays with the day as a whole by tying together the happenings you are asked to.',
  ...RULES,
].join('\n');

const DRAFTS = 5;
// a joke about one thing is a roast; the day needs at least this many
const MIN_COVERED = 2;

const words = (t: string) => t.toLowerCase().match(/[a-z0-9']+/g) ?? [];

const STOP = new Set(['users', 'posts', 'nostr', 'shared', 'about', 'their', 'discussions', 'engagement', 'concerns', 'noted']);

// words that belong to one happening only, as 5-letter stems
function keywords(items: string[]): string[][] {
  const stems = items.map((it) => new Set(words(it).filter((w) => w.length >= 5 && !STOP.has(w)).map((w) => w.slice(0, 5))));
  return stems.map((own, i) => [...own].filter((w) => !stems.some((o, j) => j !== i && o.has(w))));
}

function covered(draft: string, keys: string[][]): number {
  const d = new Set(words(draft).map((w) => w.slice(0, 5)));
  return keys.filter((k) => k.some((w) => d.has(w))).length;
}

// a draft that just repeats its source, or leaks the instruction, is no joke
function isBad(draft: string, source: string): boolean {
  if (draft.length > 240) return true;
  // cut off mid-sentence, or a question put back to the reader
  if (!/[.!…]["')]?$/.test(draft)) return true;
  if (PROFANITY.test(draft)) return true;
  // Jester comments from the court; he is not one of the posters
  if (/\b(i|i'?m|i'?ve|i'?ll|me|my|mine|we|we'?re|us|our|bro|dude|bruh)\b/i.test(draft)) return true;
  // talks to a person, or names one
  if (/\b(you|your|you'?re|yours|yourself)\b|[@]|npub1|nostr:|https?:/i.test(draft)) return true;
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
  const summary = process.argv.find((a) => a.startsWith('--summary='))?.slice('--summary='.length) ?? '';
  if (!summary.trim()) {
    console.error('need --summary=<the analyst summary>');
    process.exit(2);
  }
  say(`voice - mode ${MODE}`);

  let voice = '';
  let allDrafts: string[] = [];
  // the happenings are the analyst's key points; the pick (two people's
  // words) is deliberately not a joke source, it only steers the image
  const items = summary
    .split('\n')
    .map((l) => l.replace(/^\s*[-•]\s*/, '').trim())
    .filter(Boolean);
  if (items.length >= MIN_COVERED) {
    const keys = keywords(items);
    const list = items.map((it, n) => `${n + 1}. ${it}`).join('\n');
    const drafts: string[] = [];
    // keep sampling until there are five good drafts; a hot model wastes a few.
    // Each draft is asked to tie a different pair of happenings together.
    for (let i = 0; i < DRAFTS * 3 && drafts.length < DRAFTS; i++) {
      const a = i % items.length;
      const b = (a + 1 + Math.floor(i / items.length)) % items.length;
      const d = tidy(
        await askLocalModel(
          DAY_SYSTEM,
          `${list}\n\nTie together #${a + 1} and #${b + 1}.`,
          'voice',
          120,
          CONFIG.voiceTemperature,
          CONFIG.voiceMinP,
        ),
      );
      if (d && !isBad(d, summary) && covered(d, keys) >= MIN_COVERED && !drafts.includes(d)) drafts.push(d);
    }
    say(`${drafts.length} drafts:\n${drafts.map((d, i) => `  ${i + 1}. ${d}`).join('\n')}`);
    // the judge is its own step (gmstr-judge.ts); until it runs, the first draft stands
    voice = drafts[0] ?? '';
    allDrafts = drafts;
  }
  if (!voice) {
    voice = tidy(await askLocalModel(SYSTEM, summary, 'voice', 120, CONFIG.voiceTemperature, CONFIG.voiceMinP));
    // an empty voice makes the cron post the plain summary instead
    if (isBad(voice, summary)) voice = '';
  }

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
