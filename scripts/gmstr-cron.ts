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
 *   pnpm exec tsx scripts/gmstr-cron.ts --mode gm
 *   pnpm exec tsx scripts/gmstr-cron.ts --mode gm --dry-run
 */

import { spawn } from 'node:child_process';
import { copyFile, mkdir, readdir, stat, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CONFIG,
  hexOf,
  loadSecretKey,
  posterHex,
  loadState,
  parseMode,
  publishReport,
  reportContent,
  reportTags,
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

/** Run a sibling script under this same node, TypeScript through tsx. */
function runTs(script: string, args: string[]): Promise<{ code: number; out: string }> {
  return run(process.execPath, ['--import', 'tsx', script, ...args]);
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

  const scripts = dirname(fileURLToPath(import.meta.url));

  // ---- run 1: the analyst ------------------------------------------------
  say('--- run 1/4: analyst');
  const analyst = await runTs(join(scripts, 'gmstr-analyst.ts'), [
    `--mode=${MODE}`,
  ]);
  process.stdout.write(analyst.out);
  if (analyst.code === 3) {
    say('nothing to post this window');
    shutdown(0);
  }
  if (analyst.code !== 0) throw new Error(`analyst failed (${analyst.code})`);

  let report = extract<{
    path: string;
    notesPath: string;
    tone: string;
    theme: string;
    subject: string;
    summary: string;
    report: string;
  }>(analyst.out, 'REPORT');
  if (!report) throw new Error('analyst produced no report');

  // ---- run 1b: the audit (GMSTR_AUDIT=1) --------------------------------------
  // a wilder analyst model writes the report, the careful one checks it
  if (process.env.GMSTR_AUDIT) {
    say('--- run 1b: audit');
    const audit = await runTs(join(scripts, 'gmstr-audit.ts'), [
    `--mode=${MODE}`,
      `--report=${report.path}`,
      `--notes=${report.notesPath}`,
    ]);
    process.stdout.write(audit.out);
    const audited = extract<{ path: string; summary: string; removed: string; report: string }>(audit.out, 'AUDIT');
    if (audit.code === 0 && audited) {
      report = { ...report, path: audited.path, summary: audited.summary, report: audited.report };
    } else {
      say(`audit failed (${audit.code}) - using the analyst report as written`);
    }
  }

  // ---- the pick: the most engaging reply, shared by the image and the joke ----
  const picker = await runTs(join(scripts, 'gmstr-pick.ts'), [`--mode=${MODE}`]);
  process.stdout.write(picker.out);
  const picked = extract<{ path: string }>(picker.out, 'PICK');
  if (!picked) say('no reply to roast - image and voice use the plain report');

  // ---- run 2: the prompt builder ----------------------------------------
  say('--- run 2/4: prompt builder');
  const builder = await runTs(join(scripts, 'gmstr-prompt.ts'), [
    `--mode=${MODE}`,
    `--report=${report.path}`,
    ...(picked ? [`--pick=${picked.path}`] : []),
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

  // the analyst's key points are the happenings the voice mocks
  const happenings =
    report.report.match(/KEY POINTS:\**\s*([\s\S]*?)\n\s*\**SUMMARY/i)?.[1]?.replace(/\*/g, '').trim() || commentary;
  if (commentary) {
    const voice = await runTs(join(scripts, 'gmstr-voice.ts'), [
    `--mode=${MODE}`,
      `--summary=${happenings}`,
    ]);
    process.stdout.write(voice.out);
    const voiced = extract<{ path: string; voice: string; drafts: string[] }>(voice.out, 'VOICE');
    if (voice.code === 0 && voiced?.voice) {
      commentary = voiced.voice;
      // run 3b: the judge picks the best of the drafts
      if (voiced.drafts?.length > 1) {
        const judge = await runTs(join(scripts, 'gmstr-judge.ts'), [
          ...(picked ? [`--pick=${picked.path}`] : []),
          `--summary=${happenings}`,
          `--drafts=${JSON.stringify(voiced.drafts)}`,
        ]);
        process.stdout.write(judge.out);
        const judged = extract<{ voice: string }>(judge.out, 'JUDGE');
        if (judge.code === 0 && judged?.voice) commentary = judged.voice;
        else say(`judge failed (${judge.code}) - posting the first draft`);
      }
    } else {
      // a failed voice shouldn't cost the post: fall back to the plain summary
      say(`voice failed (${voice.code}) - posting the plain summary`);
    }
  }

  // ---- run 4: render, upload, publish ------------------------------------
  say('--- run 4/4: render + publish');
  const poster = await posterHex();

  // One confyctl session for the whole run: ComfyUI comes up once, holds the
  // model, renders, and goes back down. The LLM is released for the duration
  // and restored at the end - never both on the card at once.
  const renderStart = Date.now();
  const session = await run(CONFIG.confyctl, [
    'session',
    'start',
    '--prompt',
    prompt,
  ]);
  process.stdout.write(session.out);
  if (session.code !== 0) throw new Error('confyctl session failed');

  const rendered = await newestImage(renderStart);
  if (!rendered) throw new Error('no image produced');
  const imagePath = await keepRunImage(rendered, renderStart);
  say(`image: ${imagePath}`);

  if (dryRun) {
    say('dry run - not uploading, not publishing');
    // Show exactly what would have gone out.
    console.log(`---POST--- (signed by ${CONFIG.publishAs} through the bunker)`);
    console.log(reportContent(MODE, commentary, '<blossom-url>'));
    console.log('tags:');
    for (const t of postTags(report, poster)) {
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
  let id: string;
  try {
    id = await publishReport(content, [...postTags(report, poster), ...uploaded.tags]);
  } catch (e) {
    // a bunker timeout must not leave the GPU without the LLM
    await run(CONFIG.confyctl, ['session', 'end']);
    throw e;
  }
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

function postTags(report: { tone?: string; theme: string }, poster: string): string[][] {
  const tags = [
    ['t', 'visual-sentiment'],
    ['t', (report.tone || 'neutral').toLowerCase()],
    ['t', report.theme.toLowerCase().slice(0, 40)],
    ['alt', 'Visual generated from the sentiment and topics of the window.'],
  ];
  // tag the source, unless the source is the one posting
  if (sourceHex() !== poster) tags.push(['p', sourceHex()]);
  return reportTags(tags);
}

function sourceHex(): string {
  // the source npub's hex, for the p tag
  return hexOf(CONFIG.sourceNpub);
}

/** The newest render in ComfyUI's output folder, written since `since` (ms).
 *  An older image is never taken: a render that did not happen must fail the run,
 *  not post yesterday's picture. */
async function newestImage(since: number): Promise<string | null> {
  const files = await readdir(CONFIG.outputDir);
  const pngs = files
    .filter((f) => f.endsWith('.png') && !f.startsWith('gmstr-'))
    .map((f) => join(CONFIG.outputDir, f));
  if (!pngs.length) return null;
  const stats = await Promise.all(pngs.map(async (f) => ({ f, m: await stat(f) })));
  stats.sort((a, b) => b.m.mtimeMs - a.m.mtimeMs);
  return stats[0].m.mtimeMs >= since - 2000 ? stats[0].f : null;
}

/** Move the run's image into the gmstr-only folder (CONFIG.imageDir) as
 *  gmstr-<mode>-<time>[-dry].png, so ComfyUI's output folder stays clean.
 *  If the move fails the image stays where it is and the run carries on with it. */
async function keepRunImage(from: string, at: number): Promise<string> {
  const name = `gmstr-${MODE}-${at}${dryRun ? '-dry' : ''}.png`;
  const to = join(CONFIG.imageDir, name);
  try {
    await mkdir(CONFIG.imageDir, { recursive: true });
    await copyFile(from, to);
    await unlink(from);
    return to;
  } catch (e) {
    say(`could not move the image to ${CONFIG.imageDir}: ${String(e).slice(0, 160)}`);
    return from;
  }
}

main().catch((e) => {
  console.error('[gmstr] FAILED:', e);
  shutdown(1);
});
