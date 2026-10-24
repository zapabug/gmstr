/**
 * Between the prompt builder and the voice: find the joke.
 *
 * The most engaging REPLY of the window - scored on the reply's own zaps,
 * reactions, reposts and replies, wherever it sits, not only under the top
 * posts - together with the post it answers. The voice makes fun of that
 * exchange instead of rephrasing the analyst's topic keywords.
 *
 *   pnpm exec tsx scripts/gmstr-pick.ts --mode gm
 *
 * Exit 3 when nothing in the window got any reaction (the voice then falls
 * back to the plain summary).
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  CONFIG,
  buildEngagementContext,
  LATEST,
  collectLatest,
  collectNotes,
  loadState,
  parseMode,
  query,
  resolveWebOfTrust,
  say,
  shutdown,
} from './lib/gmstr-core';

const MODE = parseMode();
const N = Number(process.argv.find((a) => a.startsWith('--n='))?.slice(4) ?? 1);

// Names and links are noise in a joke, and mocking the take must never turn
// into naming the person.
function clean(text: string): string {
  return text
    .replace(/nostr:\S+/g, '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

function parentOf(tags: string[][]): string | undefined {
  const marked = tags.find((t) => t[0] === 'e' && t[3] === 'reply')?.[1];
  if (marked) return marked;
  const es = tags.filter((t) => t[0] === 'e' && t[1]);
  return es[es.length - 1]?.[1];
}

async function main() {
  say(`pick - mode ${MODE}`);

  const state = await loadState();
  const now = Math.floor(Date.now() / 1000);
  const since = state[MODE]?.lastRun ?? now - CONFIG.windowHoursFallback * 3600;

  const notes = LATEST ? await collectLatest() : await collectNotes(await resolveWebOfTrust(), since, now);
  const replies = notes
    .filter((n: any) => n.tags.some((t: string[]) => t[0] === 'e') && clean(n.content).length > 15)
    .slice(0, 300);
  say(`${replies.length} replies in the window`);
  if (!replies.length) shutdown(3);

  const ctx = await buildEngagementContext(replies.map((r: any) => r.id));
  // zaps > replies > reactions > reposts
  const score = (id: string) =>
    (ctx.zapTotals.get(id) ?? 0) +
    20 * (ctx.zapCounts.get(id) ?? 0) +
    8 * (ctx.replyCounts.get(id) ?? 0) +
    3 * (ctx.reactionCounts.get(id) ?? 0) +
    (ctx.repostCounts.get(id) ?? 0);

  const ranked = replies
    .map((r: any) => ({ r, s: score(r.id) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s);
  if (!ranked.length) {
    say('no reply got any reaction');
    shutdown(3);
  }

  // the winners need a readable parent; walk down the ranking until N have it
  const picks: { score: number; post: string; reply: string }[] = [];
  for (const { r, s } of ranked.slice(0, 8 + N * 3)) {
    const pid = parentOf(r.tags);
    if (!pid) continue;
    const [parent] = await query({ ids: [pid] }, 8000);
    if (!parent || clean(parent.content).length < 15) continue;
    picks.push({ score: s, post: clean(parent.content), reply: clean(r.content) });
    if (picks.length >= N) break;
  }
  if (!picks.length) {
    say('no engaging reply with a readable parent');
    shutdown(3);
  }

  await mkdir(CONFIG.reportDir, { recursive: true });
  const stamp = Date.now();
  const paths: string[] = [];
  for (const [i, pick] of picks.entries()) {
    const path = join(CONFIG.reportDir, `gmstr-${MODE}-${stamp}-pick${i ? i + 1 : ''}.json`);
    await writeFile(path, JSON.stringify(pick, null, 2));
    paths.push(path);
  }
  const top = picks[0];
  say(`pick (score ${top.score}): "${top.post.slice(0, 80)}" <- "${top.reply.slice(0, 80)}"`);
  console.log('---PICK---');
  console.log(JSON.stringify({ path: paths[0], ...top, paths }));
  console.log('---END---');
  shutdown(0);
}

main().catch((e) => {
  console.error('[gmstr] pick FAILED:', e);
  shutdown(1);
});
