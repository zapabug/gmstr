/**
 * The gmstr gm/gn cycle - orchestrator.
 *
 * Four separate steps, in order, each with one job:
 *
 *   1. gmstr-analyst.ts   reads the window and writes a plain, factual REPORT
 *   2. gmstr-prompt.ts    turns the REPORT into the confy image prompt
 *   3. gmstr-voice.ts     retells the REPORT's summary as Jester
 *   4. this script        renders, uploads, publishes
 *
 * The post content is the voice's retelling of the summary only. The image
 * prompt is never passed to the voice or the publisher, so it cannot leak into
 * the note - that was the whole point of splitting the runs. Steps 1-3 need
 * the LLM, so they all run before confyctl takes the GPU for the render.
 *
 *   bun run scripts/gmstr-cron.ts --mode gm
 *   bun run scripts/gmstr-cron.ts --mode gm --dry-run
 */

import { spawn } from 'node:child_process';
import { readFile, readdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CONFIG,
  analyse,
  buildEngagementContext,
  collectNotes,
  hexOf,
  loadSecretKey,
  loadState,
  parseMode,
  publishReport,
  reportContent,
  reportTags,
  resolveWebOfTrust,
  say,
  saveState,
  shutdown,
  uploadToBlossom,
} from './lib/gmstr-core';

const MODE = parseMode();
const dryRun = process.argv.includes('--dry-run');

function run(cmd: string, args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => (out += d.toString()));
    p.stderr.on('data', (d) => (out += d.toString()));
    p.on('close', (code) => resolve({ code: code ?? 1, out }));
  });
}

/** Pull a JSON blob out of a run's stdout between the --- markers. */
function extract<T>(out: string, tag: string): T | null {
  const m = out.match(new RegExp(`---${tag}---\\n([\\s\\S]*?)\\n---END---`));
  if (!m) return null;
  try {
    return JSON.parse(m[1]) as T;
  } catch {
    return null;
  }
}

async function main() {
  say(`gm/gn cycle - mode ${MODE} ${dryRun ? '(DRY RUN - no publish)' : '(PUBLISH)'}`);

  const bun = process.env.BUN_BIN ?? join(process.env.HOME ?? '/home/jester', '.bun/bin/bun');
  const scripts = dirname(fileURLToPath(import.meta.url));

  // ---- run 1: the analyst ------------------------------------------------
  say('--- run 1/4: analyst');
  const analyst = await run(bun, [
    'run',
    join(scripts, 'gmstr-analyst.ts'),
    `--mode=${MODE}`,
  ]);
  process.stdout.write(analyst.out);
  if (analyst.code === 3) {
    say('nothing to post this window');
    shutdown(0);
  }
  if (analyst.code !== 0) throw new Error(`analyst failed (${analyst.code})`);

  const report = extract<{
    path: string;
    tone: string;
    theme: string;
    subject: string;
    summary: string;
  }>(analyst.out, 'REPORT');
  if (!report) throw new Error('analyst produced no report');

  // ---- run 2: the prompt builder ----------------------------------------
  say('--- run 2/4: prompt builder');
  const builder = await run(bun, [
    'run',
    join(scripts, 'gmstr-prompt.ts'),
    `--mode=${MODE}`,
    `--report=${report.path}`,
  ]);
  process.stdout.write(builder.out);
  if (builder.code !== 0) throw new Error(`prompt builder failed (${builder.code})`);

  const built = extract<{ path: string; prompt: string }>(builder.out, 'PROMPT');
  if (!built?.prompt) throw new Error('prompt builder produced no prompt');
  const prompt = built.prompt;
  say(`prompt: ${prompt}`);

  // ---- run 3: the voice ---------------------------------------------------
  say('--- run 3/4: voice');
  let commentary = commentaryOf(report.summary);
  if (commentary) {
    const voice = await run(bun, [
      'run',
      join(scripts, 'gmstr-voice.ts'),
      `--mode=${MODE}`,
      `--summary=${commentary}`,
    ]);
    process.stdout.write(voice.out);
    const voiced = extract<{ path: string; voice: string }>(voice.out, 'VOICE');
    if (voice.code === 0 && voiced?.voice) {
      commentary = voiced.voice;
    } else {
      // a failed voice shouldn't cost the post: fall back to the plain summary
      say(`voice failed (${voice.code}) - posting the plain summary`);
    }
  }

  // ---- run 4: render, upload, publish ------------------------------------
  say('--- run 4/4: render + publish');

  // One confyctl session for the whole run: ComfyUI comes up once, holds the
  // model, renders, and goes back down. The LLM is released for the duration
  // and restored at the end - never both on the card at once.
  const session = await run(CONFIG.confyctl, [
    'session',
    'start',
    '--prompt',
    prompt,
  ]);
  process.stdout.write(session.out);
  if (session.code !== 0) throw new Error('confyctl session failed');

  const imagePath = await newestImage();
  if (!imagePath) throw new Error('no image produced');
  say(`image: ${imagePath}`);

  if (dryRun) {
    say('dry run - not uploading, not publishing');
    // Show exactly what would have gone out.
    console.log(`---POST--- (signed by ${CONFIG.publishAs} through the bunker)`);
    console.log(reportContent(MODE, commentary, '<blossom-url>'));
    console.log('tags:');
    for (const t of postTags(report)) {
      console.log(`  ${JSON.stringify(t)}`);
    }
    console.log('---END---');
    await run(CONFIG.confyctl, ['session', 'end']);
    shutdown(0);
  }

  const sk = await loadSecretKey();
  const uploaded = await uploadToBlossom(imagePath, sk);
  if (!uploaded) {
    await run(CONFIG.confyctl, ['session', 'end']);
    throw new Error('blossom upload failed');
  }
  say(`blossom: ${uploaded.url}`);

  // The post: the Jester Report - header, the summary retold in Jester's
  // voice, the image. The image prompt is NOT part of it. Signed by Zapa's
  // identity through the bunker; the upload above used Jester's key.
  const content = reportContent(MODE, commentary, uploaded.url);
  const id = await publishReport(content, [...postTags(report), ...uploaded.tags]);
  say(`done - event ${id}`);

  await run(CONFIG.confyctl, ['session', 'end']);

  // only advance the window after a successful publish
  const state = await loadState();
  state[MODE] = { lastRun: Math.floor(Date.now() / 1000), lastEventId: id };
  await saveState(state);
  say(`window for ${MODE} now starts at ${new Date(state[MODE].lastRun * 1000).toISOString()}`);
  shutdown(0);
}

function commentaryOf(summary: string): string {
  if (CONFIG.commentary === 'never') return '';
  return summary || '';
}

function postTags(report: { tone?: string; theme: string }): string[][] {
  const tags = [
    ['t', 'visual-sentiment'],
    ['t', (report.tone || 'neutral').toLowerCase()],
    ['t', report.theme.toLowerCase().slice(0, 40)],
    ['alt', 'Visual generated from the sentiment and topics of the window.'],
  ];
  // tag the source, unless the source is the one posting
  if (sourceHex() !== hexOf(CONFIG.publishAs)) tags.push(['p', sourceHex()]);
  return reportTags(tags);
}

function sourceHex(): string {
  // the source npub's hex, for the p tag
  return hexOf(CONFIG.sourceNpub);
}

async function newestImage(): Promise<string | null> {
  const files = await readdir(CONFIG.outputDir);
  const pngs = files
    .filter((f) => f.endsWith('.png') && !f.startsWith('gmstr-'))
    .map((f) => join(CONFIG.outputDir, f));
  if (!pngs.length) return null;
  const stats = await Promise.all(pngs.map(async (f) => ({ f, m: await stat(f) })));
  stats.sort((a, b) => b.m.mtimeMs - a.m.mtimeMs);
  return stats[0].f;
}

main().catch((e) => {
  console.error('[gmstr] FAILED:', e);
  shutdown(1);
});
