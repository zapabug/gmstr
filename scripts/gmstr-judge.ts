/**
 * Between the voice and the post: the judge.
 *
 * One job: choose the best of the voice's drafts. A one-shot "reply with the
 * number" is where a small model falls over (it favours early options), so
 * each draft gets its own short chat as a comedy editor - a one-line reason,
 * a verdict on invented facts, a score - and the code picks the winner.
 *
 *   pnpm exec tsx scripts/gmstr-judge.ts --mode gm --pick=<pick.json> --drafts=<json array>
 */

import { readFile } from 'node:fs/promises';

import { contextFor } from './lib/gmstr-context';
import { CONFIG, chatLocalModel, say, shutdown, type ChatTurn } from './lib/gmstr-core';

const SYSTEM = [
  'You are a ruthless comedy editor for a satirical account.',
  'You are shown what happened that day, one example exchange, and ONE draft joke about the day.',
  'Judge the draft:',
  '- about the day as a whole and specific to what was actually said, not generic',
  '- surprising and sharp, no filler',
  '- must NOT invent claims that are not in the day summary, the exchange or the background',
  'Answer in exactly three lines:',
  'REASON: <one short sentence>',
  'INVENTED: <yes or no>',
  'SCORE: <1-10>',
].join('\n');

async function main() {
  const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
  const pickPath = arg('pick');
  const drafts: string[] = JSON.parse(arg('drafts') ?? '[]');
  const summary = arg('summary') ?? '';
  if (!pickPath || !drafts.length) {
    console.error('need --pick=<path> and --drafts=<json array>');
    process.exit(2);
  }
  const pick = JSON.parse(await readFile(pickPath, 'utf8'));
  const background = await contextFor(`${pick.post} ${pick.reply}`);
  say(`judge - ${drafts.length} drafts`);

  let best = { i: 0, score: -Infinity };
  for (const [i, draft] of drafts.entries()) {
    const chat: ChatTurn[] = [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: `${background ? `BACKGROUND (true facts, not invented):\n${background}\n\n` : ''}WHAT HAPPENED: ${summary}\n\nEXAMPLE - POST: ${pick.post}\nEXAMPLE - REPLY: ${pick.reply}\n\nDRAFT: ${draft}` },
    ];
    // the model likes markdown: **9** and **No** must still parse
    const answer = (await chatLocalModel(chat, `judge ${i + 1}`, 80, 0.2)).replace(/[*_`]/g, '');
    const raw = Number.parseInt(answer.match(/SCORE:\s*(\d+)/i)?.[1] ?? '', 10);
    const invented = /INVENTED:\s*yes/i.test(answer);
    // an invented claim is the one thing the account must not do
    const score = (Number.isNaN(raw) ? 0 : Math.min(raw, 10)) - (invented ? 4 : 0);
    say(`draft ${i + 1}: score ${score}${invented ? ' (invented)' : ''}`);
    if (score > best.score) best = { i, score };
  }

  const voice = drafts[best.i];
  say(`winner: draft ${best.i + 1}`);
  console.log('---JUDGE---');
  console.log(JSON.stringify({ voice, score: best.score }));
  console.log('---END---');
  shutdown(0);
}

main().catch((e) => {
  console.error('[gmstr] judge FAILED:', e);
  shutdown(1);
});
