/**
 * Run the whole gm dry run once per SETUP and collect what each produced: the
 * analyst's summary, the image prompt, the voice drafts, the judge's winner,
 * the audit's cuts, the image and the timing. One setup at a time (one GPU),
 * written to compare/data.js after every setup so compare/index.html can be
 * refreshed while the run is still going.
 *
 * Every setup replays the same frozen relay data (compare/snapshot-*.json,
 * filled by the first run), so differences are the models and the steps.
 *
 *   pnpm exec tsx scripts/gmstr-compare.ts --presets=mistral-only,split,revenant-audited
 *   --relay=wss://nostr.mom --latest=40   the latest 40 notes of one relay
 *   --keep                                rerun only these, keep the other results
 */

import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? '';

const MISTRAL = 'Ministral-3-8B-Instruct-2512-Q4_K_M';
const REVENANT = 'grok-oss-Revenant-8B.i1-Q4_K_M';

// env per setup; unset step models fall back to the defaults in gmstr-core.ts
const PRESETS: Record<string, { label: string; env: Record<string, string> }> = {
  'mistral-only': { label: 'A · Mistral for everything', env: { GMSTR_SINGLE_MODEL: '1', LLM_MODEL: MISTRAL } },
  split: { label: 'B · split models, Mistral analyst', env: { LLM_MODEL: MISTRAL } },
  // same notes, same seed, only the image prompt builder differs
  'prompt-v1': { label: 'P1 · one-call image prompt', env: { GMSTR_PROMPT_PASSES: '1', CONFYCTL_SEED: '12345' } },
  'prompt-v2': { label: 'P2 · two-pass image prompt', env: { CONFYCTL_SEED: '12345' } },
  'revenant-audited': {
    label: 'C · split models, Revenant analyst + Mistral audit',
    env: { LLM_MODEL: MISTRAL, GMSTR_MODEL_ANALYST: REVENANT, GMSTR_AUDIT: '1' },
  },
};

const names = arg('presets').split(',').filter(Boolean);
const relay = arg('relay');
const latest = arg('latest');
const snapshot = join(root, `compare/snapshot-${relay ? relay.replace(/\W+/g, '-') : 'wot'}.json`);

const block = <T>(out: string, tag: string): T | null => {
  const m = out.match(new RegExp(`---${tag}---\\n([\\s\\S]*?)\\n---END---`));
  try {
    return m ? (JSON.parse(m[1]) as T) : null;
  } catch {
    return null;
  }
};

// what the child run prints between ---TAG--- markers; only the fields read below
interface Block {
  tone?: string;
  theme?: string;
  subject?: string;
  summary?: string;
  report?: string;
  removed?: string;
  drafts?: string[];
  voice?: string;
}

// --keep: rerun only the setups given and keep the other results in data.js
const runs: { model: string }[] = process.argv.includes('--keep')
  ? JSON.parse(readFileSync(join(root, 'compare/data.js'), 'utf8').replace(/^[^[]*/, '').replace(/;\s*$/, ''))
  : [];

for (const name of names) {
  const preset = PRESETS[name];
  if (!preset) throw new Error(`unknown preset ${name}`);
  console.log(`\n=== ${preset.label}`);
  const t0 = Date.now();
  const r = spawnSync(process.execPath, ['--import', 'tsx', join(root, 'scripts/gmstr-cron.ts'), '--mode=gm', '--dry-run'], {
    env: {
      ...process.env,
      ...preset.env,
      GMSTR_SNAPSHOT: snapshot,
      ...(relay && { GMSTR_RELAYS: relay }),
      ...(latest && { GMSTR_LATEST: latest }),
    },
    encoding: 'utf8',
    timeout: 1_500_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const out = (r.stdout ?? '') + (r.stderr ?? '');
  const report = block<Block>(out, 'REPORT');
  const voice = block<Block>(out, 'VOICE');
  const judge = block<Block>(out, 'JUDGE');
  const audit = block<Block>(out, 'AUDIT');
  const image = out.match(/\[gmstr\] image: (.+)/)?.[1]?.trim();
  let img = '';
  if (image) {
    img = `img/${name}.png`;
    copyFileSync(image, join(root, 'compare', img));
  }
  const entry = {
    model: preset.label,
    seconds: Math.round((Date.now() - t0) / 1000),
    ok: r.status === 0 && !!image,
    error: r.status === 0 ? '' : out.slice(-600),
    tone: report?.tone ?? '',
    theme: report?.theme ?? '',
    subject: report?.subject ?? '',
    // what the analyst wrote, and what the audit left of it
    analystSummary: report?.summary ?? '',
    summary: audit?.summary ?? report?.summary ?? '',
    report: audit?.report ?? report?.report ?? '',
    audited: !!audit,
    removed: audit?.removed ?? '',
    prompt: out.match(/\[gmstr\] prompt: (.+)/)?.[1] ?? '',
    drafts: voice?.drafts ?? [],
    voice: judge?.voice ?? voice?.voice ?? '',
    judged: !!judge,
    image: img,
    post: out.match(/---POST---[^\n]*\n([\s\S]*?)\ntags:/)?.[1] ?? '',
  };
  const at = runs.findIndex((x) => x.model === entry.model);
  runs.splice(at < 0 ? runs.length : at, at < 0 ? 0 : 1, entry);
  writeFileSync(join(root, 'compare/data.js'), `window.RUNS = ${JSON.stringify(runs, null, 1)};\n`);
  console.log(`  ${entry.ok ? 'ok' : 'FAILED'} in ${entry.seconds}s`);
}
console.log('\ndone: compare/index.html');
