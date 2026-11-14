/**
 * Agent 1 of 4: the analyst.
 *
 * One focused job: work out what happened while we were away.
 *
 *   - the window: since the last gm/gn post
 *   - the notes of the source npub's web of trust in that window
 *   - the engagement mix (zaps -> theme, comments -> subject, reposts -> colour)
 *   - the top rated posts, read against those criteria
 *
 * It writes a REPORT (not a prompt), plain and factual - no persona. Agent 2
 * turns the report into the confy prompt; agent 3 retells the summary as
 * Jester for the post. Keeping
 * the analysis and the prompt in separate runs is what stops the image prompt
 * from leaking into the published note.
 *
 *   pnpm exec tsx scripts/gmstr-analyst.ts --mode gm
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  CONFIG,
  analyse,
  askLocalModel,
  buildEngagementContext,
  LATEST,
  collectLatest,
  collectNotes,
  loadState,
  parseMode,
  resolveWebOfTrust,
  say,
  shutdown,
} from './lib/gmstr-core';

const MODE = parseMode();

const SYSTEM = [
  'You are the analyst for a Nostr report. You read what happened in a trusted circle of Nostr users during a time window, and you report it plainly and accurately.',
  '',
  'You are given:',
  '- the notes from the window, with how many zaps, replies, reposts and reactions each one got',
  '- the top ranked posts, ranked by the engagement mix (zaps lead, then replies, then reposts)',
  '- the tone, theme and subject already worked out from that ranking',
  '',
  'Output exactly these sections, in this order, and nothing else:',
  '',
  'TONE: good | bad | neutral',
  'THEME: one short phrase - what the most zapped post was about',
  'SUBJECT: one short phrase - what the most commented post was about',
  'KEY POINTS:',
  '- three to six short bullets, the key contents of the notes',
  'SUMMARY: one or two plain, factual sentences, max 220 characters, saying what happened in the window. No jokes, no preamble.',
].join('\n');

async function main() {
  say(`analyst - mode ${MODE}`);

  const state = await loadState();
  const now = Math.floor(Date.now() / 1000);
  const since = state[MODE]?.lastRun ?? now - CONFIG.windowHoursFallback * 3600;
  const windowHours = (now - since) / 3600;

  if (!LATEST && state[MODE]?.lastRun && windowHours < CONFIG.minWindowHours) {
    say(
      `window is only ${windowHours.toFixed(1)}h (last ${MODE} post was ` +
        `${new Date(state[MODE].lastRun * 1000).toISOString()}) - skipping`,
    );
    process.exit(3);
  }
  say(`window: ${windowHours.toFixed(1)}h (since ${new Date(since * 1000).toISOString()})`);

  const authors = LATEST ? [] : await resolveWebOfTrust();
  const notes = LATEST ? await collectLatest() : await collectNotes(authors, since, now);
  say(
    LATEST
      ? `collected the latest ${notes.length} notes from ${CONFIG.relays.join(', ')}`
      : `collected ${notes.length} notes from ${authors.length} trusted pubkeys`,
  );
  if (!notes.length) {
    say('nothing happened in this window - nothing to report');
    process.exit(4);
  }

  const context = await buildEngagementContext(notes.map((n) => n.id));
  const analysis = analyse(notes, context);
  const mix = analysis.synthesis;

  say(
    `mix: theme="${mix.theme}" (zaps ${mix.leaders.theme?.zaps ?? 0}) | ` +
      `subject="${mix.subject}" (replies ${mix.leaders.subject?.replies ?? 0}) | ` +
      `colour="${mix.color}" (reposts ${mix.leaders.color?.reposts ?? 0}) | mixed=${mix.mixed}`,
  );

  // The notes the model reads: the top rated ones, with their engagement.
  const sample = mix.ranked.slice(0, CONFIG.maxNotesForLlm).map((l, i) => {
    const note = notes.find((n) => n.id === l.id);
    const text = (note?.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 240).replace(/[\uD800-\uDBFF]$/, ''); // never end on half an emoji
    return (
      `${i + 1}. [zaps ${l.zaps} (${l.zapsCount} zaps), replies ${l.replies}, ` +
      `reposts ${l.reposts}, reactions ${l.reactions}, tone ${l.sentiment}] ${text}`
    );
  });

  const user = [
    `Window: ${MODE === 'gm' ? 'overnight' : 'the day'} (${new Date().toISOString().slice(0, 10)}), ${windowHours.toFixed(1)}h`,
    `Tone so far: ${analysis.leadingSentiment} (${JSON.stringify(analysis.counts)})`,
    `Most zapped post (theme): ${mix.theme}`,
    `Most commented post (subject): ${mix.subject}`,
    `Trending topics: ${analysis.trendingTopics.map((t) => `${t.topic}(${t.count})`).join(', ') || 'none'}`,
    '',
    `Notes, top rated first (${sample.length}):`,
    ...sample,
    '',
    'Write the report now.',
  ].join('\n');

  const text = await askLocalModel(SYSTEM, user, 'analyst');
  // the audit checks the report against exactly what the analyst read
  const notesPath = join(CONFIG.reportDir, `gmstr-${MODE}-${now}-notes.txt`);
  await mkdir(CONFIG.reportDir, { recursive: true });
  await writeFile(notesPath, sample.join('\n'));

  const report = [
    `# gmstr ${MODE} report`,
    ``,
    `window: ${new Date(since * 1000).toISOString()} -> ${new Date(now * 1000).toISOString()}`,
    `notes: ${notes.length} from ${authors.length} pubkeys`,
    `tone: ${analysis.leadingSentiment}`,
    `theme: ${mix.theme}`,
    `subject: ${mix.subject}`,
    `colour: ${mix.color}`,
    `mixed: ${mix.mixed}`,
    `style: ${analysis.style}`,
    `palette: ${analysis.palette}`,
    ``,
    `## agent output`,
    text,
  ].join('\n');

  await mkdir(CONFIG.reportDir, { recursive: true });
  const path = join(CONFIG.reportDir, `gmstr-${MODE}-${now}-report.md`);
  await writeFile(path, report);
  say(`report written: ${path}`);

  // The orchestrator reads the report from stdout as KEY: value lines.
  const clean = (s: string) =>
    s
      .replace(/^\s*[*_#>-]+\s*/gm, '')
      .replace(/[*_`"'“”]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  const tone = clean(text.match(/TONE:\s*([a-z]+)/i)?.[1] ?? '').toLowerCase() || 'neutral';
  const theme = clean(text.match(/THEME:\s*(.+)/i)?.[1] ?? '') || mix.theme;
  const subject = clean(text.match(/SUBJECT:\s*(.+)/i)?.[1] ?? '') || mix.subject;
  const summary = clean(text.match(/SUMMARY:\s*(.+?)(?:\n\s*[A-Z]+:|$)/is)?.[1] ?? '');

  console.log('---REPORT---');
  console.log(JSON.stringify({ path, notesPath, tone, theme, subject, summary, report }));
  console.log('---END---');
  shutdown(0);
}

main().catch((e) => {
  console.error('[gmstr] analyst FAILED:', e);
  shutdown(1);
});
