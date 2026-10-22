/**
 * gmstr cron worker - the gm/gn visual cycle, headless.
 *
 * What it does, every run:
 *
 *   1. SOURCE. The source npub (TugaJoe, joe@pleb.world) publishes a NIP-02
 *      contact list - that IS the web of trust. We resolve it, then pull the
 *      notes of everyone in it.
 *   2. WINDOW. Only what happened SINCE THE LAST gm/gn post. The window
 *      end is persisted per mode, so the morning run covers the night and
 *      the evening run covers the day, with no gap and no overlap.
 *   3. JESTER. The local LLM (llama.cpp on :8081 - no cloud, no key) reads
 *      those notes plus the gmstr analysis and writes the narrative and the
 *      final image prompt, following the gmstr standards
 *      (src/lib/visual.ts: sentiment -> palette, topic, camera style).
 *   4. CONFY. The prompt goes to ComfyUI through confyctl, which juggles the
 *      single GPU: LLM out -> ComfyUI in -> LLM back. Never both at once.
 *   5. PUBLISH. The PNG goes to Blossom and we publish a kind-1 note:
 *      "gm"/"gn" + the image + sentiment tags + a p-tag for the source.
 *
 * Usage:
 *   bun run scripts/gmstr-cron.ts --mode gm            # morning post
 *   bun run scripts/gmstr-cron.ts --mode gn            # evening post
 *   bun run scripts/gmstr-cron.ts --mode gm --dry-run  # everything but publish
 *
 * Env:
 *   GMSTR_SOURCE_NPUB  source npub (default: TugaJoe, joe@pleb.world)
 *   GMSTR_RELAYS       comma separated relays to read
 *   GMSTR_PUBLISH_NSEC nsec to publish with (default: dumclaw's agent nsec)
 *   LLM_URL            local llama base url (default http://127.0.0.1:8081/v1)
 *   LLM_MODEL          local model id
 */

import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { SimplePool, finalizeEvent, getPublicKey, nip19 } from 'nostr-tools';
import { BlossomUploader } from '@nostrify/nostrify/uploaders';

import {
  SENTIMENT_PALETTES,
  analyzeSentiment,
  buildPrompt,
  determineSentimentDecision,
  extractTopics,
  pickCameraStyle,
  type EngagementContext,
  type SentimentLabel,
  type VisualEvent,
} from '../src/lib/visual';

// ---------------------------------------------------------------------------
// config
// ---------------------------------------------------------------------------
const DEFAULT_SOURCE = 'npub1mqa4auvfmalgs338999h22tf23upfs70uwyetneq0szquqamu7jqkhlfa7';
const SOURCE_NPUB = process.env.GMSTR_SOURCE_NPUB ?? DEFAULT_SOURCE;

const RELAYS = (
  process.env.GMSTR_RELAYS ??
  'wss://relay.primal.net,wss://nos.lol,wss://nostr.einundzwanzig.space,wss://relay.damus.io'
).split(',');

const LLM_URL = process.env.LLM_URL ?? 'http://127.0.0.1:8081/v1';
const LLM_MODEL = process.env.LLM_MODEL ?? 'Ministral-3-8B-Instruct-2512-Q4_K_M';
const CONFYCTL = process.env.CONFYCTL ?? join(homedir(), '.local/bin/confyctl');
const DUMCLAW_CONFIG = join(homedir(), '.config/dumclaw/config.toml');
const STATE_FILE = process.env.GMSTR_STATE ?? join(homedir(), '.dumclaw/gmstr_state.json');
const STYLE_BIAS = Number(process.env.GMSTR_STYLE_BIAS ?? 45);
const MAX_NOTES_FOR_LLM = Number(process.env.GMSTR_LLM_NOTES ?? 40);
const FOLLOW_LIMIT = Number(process.env.GMSTR_FOLLOW_LIMIT ?? 120);

const modeArg = process.argv.find((a) => a.startsWith('--mode='))?.split('=')[1];
const MODE: 'gm' | 'gn' =
  (modeArg as 'gm' | 'gn') ??
  (process.argv.includes('--gn') ? 'gn' : 'gm');
const dryRun = process.argv.includes('--dry-run');

function say(msg: string) {
  console.log(`[gmstr] ${msg}`);
}

// ---------------------------------------------------------------------------
// keys - nostr-tools 2.x returns the hex as ASCII bytes for npub/nprofile
// and the RAW bytes for nsec, so handle both shapes.
// ---------------------------------------------------------------------------
function hexOf(npub: string): string {
  const d = nip19.decode(npub).data as Uint8Array;
  if (d.length === 32) return Buffer.from(d).toString('hex');
  if (d.length === 64) return Buffer.from(d).toString('utf8');
  throw new Error(`unexpected npub payload length ${d.length}`);
}

function secretKeyOf(nsec: string): Uint8Array {
  const d = nip19.decode(nsec).data as Uint8Array;
  if (d.length === 32) return new Uint8Array(d);
  if (d.length === 64) {
    return new Uint8Array(Buffer.from(Buffer.from(d).toString('utf8'), 'hex'));
  }
  throw new Error(`unexpected nsec payload length ${d.length}`);
}

async function loadSecretKey(): Promise<Uint8Array> {
  const fromEnv = process.env.GMSTR_PUBLISH_NSEC;
  if (fromEnv) return secretKeyOf(fromEnv);
  if (existsSync(DUMCLAW_CONFIG)) {
    const toml = await readFile(DUMCLAW_CONFIG, 'utf8');
    const m = toml.match(/^nsec\s*=\s*"([^"]+)"/m);
    if (m) {
      say('publishing as the dumclaw agent key');
      return secretKeyOf(m[1]);
    }
  }
  throw new Error('no nsec: set GMSTR_PUBLISH_NSEC or add nsec to ~/.config/dumclaw/config.toml');
}

// ---------------------------------------------------------------------------
// state - "since the last gm/gn post"
// ---------------------------------------------------------------------------
interface State {
  [mode: string]: { lastRun: number; lastEventId?: string };
}

async function loadState(): Promise<State> {
  try {
    return JSON.parse(await readFile(STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
}

async function saveState(s: State) {
  await mkdir(join(homedir(), '.dumclaw'), { recursive: true });
  await writeFile(STATE_FILE, JSON.stringify(s, null, 2));
}

// ---------------------------------------------------------------------------
// relay plumbing
// ---------------------------------------------------------------------------
const pool = new SimplePool();

async function query(filter: any, ms = 9000): Promise<any[]> {
  const out: any[] = [];
  await new Promise<void>((resolve) => {
    const sub = pool.subscribe(RELAYS, filter, {
      maxWait: Math.max(1000, ms - 2500),
      onevent: (e) => out.push(e),
      oneose: () => {},
    });
    setTimeout(() => {
      sub.close();
      resolve();
    }, ms);
  });
  return out;
}

// ---------------------------------------------------------------------------
// 1. source + web of trust
// ---------------------------------------------------------------------------
async function resolveWebOfTrust(): Promise<string[]> {
  const sourceHex = hexOf(SOURCE_NPUB);
  say(`source: ${SOURCE_NPUB} (${sourceHex.slice(0, 16)}...)`);

  const contacts = await query({ kinds: [3], authors: [sourceHex], limit: 5 });
  if (!contacts.length) {
    say('WARNING: no contact list found - falling back to the source only');
    return [sourceHex];
  }
  const latest = contacts.sort((a, b) => b.created_at - a.created_at)[0];
  const follows = latest.tags
    .filter((t: string[]) => t[0] === 'p' && t[1])
    .map((t: string[]) => t[1] as string);
  const uniq = [...new Set(follows)];
  say(
    `web of trust: ${uniq.length} follows (published ${new Date(latest.created_at * 1000)
      .toISOString()
      .slice(0, 10)})`,
  );
  // the source is part of its own trust circle
  if (!uniq.includes(sourceHex)) uniq.unshift(sourceHex);
  return uniq.slice(0, FOLLOW_LIMIT);
}

// ---------------------------------------------------------------------------
// 2. the window
// ---------------------------------------------------------------------------
async function collectNotes(
  authors: string[],
  since: number,
  until: number,
): Promise<VisualEvent[]> {
  const out: VisualEvent[] = [];
  const CHUNK = 100;
  for (let i = 0; i < authors.length; i += CHUNK) {
    const slice = authors.slice(i, i + CHUNK);
    const events = await query(
      { kinds: [1], authors: slice, since, until, limit: 400 },
      12000,
    );
    for (const e of events) out.push(e as unknown as VisualEvent);
  }
  // dedupe + newest first
  const byId = new Map<string, VisualEvent>();
  for (const e of out) if (!byId.has(e.id)) byId.set(e.id, e);
  return [...byId.values()].sort((a, b) => b.created_at - a.created_at);
}

// ---------------------------------------------------------------------------
// 3. gmstr standards (deterministic part)
// ---------------------------------------------------------------------------
function analyse(notes: VisualEvent[]) {
  const context: EngagementContext = {
    zapTotals: new Map(),
    zapCounts: new Map(),
    replyCounts: new Map(),
    repostCounts: new Map(),
    reactionCounts: new Map(),
  };

  const usable = notes.filter((e) => e.content.trim().length > 0);
  const decisions = usable.map((e) => determineSentimentDecision(e, context));

  const counts: Record<SentimentLabel, number> = {
    Euforic: 0,
    Positive: 0,
    Neutral: 0,
    Negative: 0,
  };
  for (const d of decisions) counts[d.label] += 1;

  const leadingSentiment: SentimentLabel =
    counts.Euforic > 0
      ? 'Euforic'
      : counts.Positive >= counts.Negative && counts.Positive >= counts.Neutral
        ? 'Positive'
        : counts.Negative >= counts.Neutral
          ? 'Negative'
          : 'Neutral';

  const topicCounter = new Map<string, number>();
  for (const e of usable) {
    for (const t of extractTopics(e)) topicCounter.set(t, (topicCounter.get(t) ?? 0) + 1);
  }
  const trendingTopics = [...topicCounter.entries()]
    .map(([topic, count]) => ({ topic, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);

  const primaryTopic = trendingTopics[0]?.topic || 'community';
  const style = pickCameraStyle(leadingSentiment, primaryTopic, STYLE_BIAS, 'auto');
  const palette = SENTIMENT_PALETTES[leadingSentiment];

  return {
    usable,
    counts,
    leadingSentiment,
    trendingTopics,
    primaryTopic,
    style,
    palette,
  };
}

function assemblePrompt(a: ReturnType<typeof analyse>): string {
  const base = buildPrompt({
    sentiment: a.leadingSentiment,
    topic: a.primaryTopic,
    style: a.style,
    palette: a.palette,
  });
  const intensityHint =
    a.leadingSentiment === 'Euforic'
      ? 'Elevate with bold glow, cinematic bloom, and celebratory energy.'
      : a.leadingSentiment === 'Positive'
        ? 'Use warm light, soft gradients, and uplifting motion.'
        : a.leadingSentiment === 'Negative'
          ? 'Emphasize contrast, desaturation, and fractured textures.'
          : 'Keep it balanced with clean lines and documentary calm.';
  return `${base} ${intensityHint}`;
}

// ---------------------------------------------------------------------------
// 4. jester - the local LLM does the thinking
// ---------------------------------------------------------------------------
interface JesterResult {
  summary: string;
  prompt: string;
}

async function jester(
  a: ReturnType<typeof analyse>,
  notes: VisualEvent[],
  mode: 'gm' | 'gn',
): Promise<JesterResult> {
  const sample = notes.slice(0, MAX_NOTES_FOR_LLM).map((n) => {
    const text = n.content.replace(/\s+/g, ' ').trim().slice(0, 220);
    const tags = n.tags
      .filter((t) => t[0] === 't')
      .map((t) => t[1])
      .slice(0, 4)
      .join(',');
    return `-${tags ? `[${tags}] ` : ''}${text}`;
  });

  const system = [
    'You are Jester, the agent behind a Nostr visual-sentiment bot.',
    'You are given notes from a trusted circle of Nostr users for one time window.',
    'You must output exactly two sections, in this order, and nothing else:',
    '',
    'SUMMARY: one or two sentences, max 240 characters, describing what actually',
    'happened in the window. Name concrete themes. No preamble, no quotes.',
    '',
    'PROMPT: a single vivid image prompt (max 55 words) for a text-to-image model.',
    'It must keep the given style and palette, and visually express the summary.',
    'No preamble, no quotes, no bullet points.',
  ].join('\n');

  const user = [
    `Window: ${mode === 'gm' ? 'overnight' : 'the day'} (${new Date().toISOString().slice(0, 10)})`,
    `gmstr analysis: sentiment=${a.leadingSentiment}, topic="${a.primaryTopic}", style=${a.style}`,
    `palette: ${a.palette}`,
    `trending: ${a.trendingTopics.map((t) => `${t.topic}(${t.count})`).join(', ') || 'none'}`,
    `sentiment counts: ${JSON.stringify(a.counts)}`,
    '',
    `Notes (${sample.length}):`,
    ...sample,
    '',
    'Write the SUMMARY and the PROMPT now.',
  ].join('\n');

  try {
    const res = await fetch(`${LLM_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: LLM_MODEL,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        max_tokens: 400,
        temperature: 0.85,
      }),
      signal: AbortSignal.timeout(240_000),
    });
    if (!res.ok) throw new Error(`llm http ${res.status}`);
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const text = data.choices?.[0]?.message?.content ?? '';
    const summary = text.match(/SUMMARY:\s*(.+?)(?:\n\s*PROMPT:|$)/is)?.[1]?.trim() ?? '';
    const prompt = text.match(/PROMPT:\s*(.+)$/is)?.[1]?.trim() ?? assemblePrompt(a);
    // The local model likes markdown. Strip it - this string goes straight
    // into a text-to-image prompt where '**' and '*' become literal noise.
    const cleanPrompt = prompt
      .replace(/^\s*[*_#>\-]+\s*/gm, '')
      .replace(/[*_`"'“”]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    say(`jester summary: ${summary.replace(/\s+/g, ' ').slice(0, 200)}`);
    say('jester (local LLM) produced the summary and the prompt');
    return {
      summary: summary.replace(/\s+/g, ' ').slice(0, 240),
      prompt: cleanPrompt || assemblePrompt(a),
    };
  } catch (e) {
    say(`jester unavailable (${(e as Error).message}) - falling back to the deterministic prompt`);
    return { summary: fallbackSummary(a, notes), prompt: assemblePrompt(a) };
  }
}

/** A summary built from the analysis when the model did not give us one. */
function fallbackSummary(a: ReturnType<typeof analyse>, notes: VisualEvent[]): string {
  const topics = a.trendingTopics.map((t) => t.topic).slice(0, 3).join(', ');
  return (
    `${notes.length} notes, ${a.leadingSentiment.toLowerCase()} mood` +
    (topics ? `, mostly about ${topics}` : '') +
    '.'
  ).slice(0, 240);
}

// ---------------------------------------------------------------------------
// 5. confy
// ---------------------------------------------------------------------------
function run(cmd: string, args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => (out += d.toString()));
    p.stderr.on('data', (d) => (out += d.toString()));
    p.on('close', (code) => resolve({ code: code ?? 1, out }));
  });
}

async function render(prompt: string): Promise<string | null> {
  const outPath = join(homedir(), 'ComfyUI/output', `gmstr-${MODE}-${Date.now()}.png`);
  say('rendering via confyctl (juggling the GPU: LLM out, ComfyUI in, LLM back)');
  const res = await run(CONFYCTL, ['image', '--prompt', prompt, '--out', outPath]);
  process.stdout.write(res.out);
  if (res.code !== 0) {
    say('render failed');
    return null;
  }
  return outPath;
}

// ---------------------------------------------------------------------------
// 6. blossom
// ---------------------------------------------------------------------------
async function sha256Hex(data: Uint8Array): Promise<string> {
  const { createHash } = await import('node:crypto');
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Upload through the app's own uploader (@nostrify/nostrify), not a
 * hand-rolled NIP-98 client. Blossom's auth is BUD-01 kind 24242 with
 * t/x/size/expiration tags - NOT the NIP-98 kind 27235 that a plain HTTP
 * auth would use. Getting that wrong looks like a 401 or a 502 from the
 * server for no visible reason.
 */
async function uploadToBlossom(
  filePath: string,
  sk: Uint8Array,
): Promise<{ url: string; tags: string[][] } | null> {
  const bytes = await readFile(filePath);
  const file = new File([bytes], filePath.split('/').pop() ?? 'gmstr.png', {
    type: filePath.endsWith('.png') ? 'image/png' : 'image/jpeg',
  });
  const signer = { signEvent: async (e: never) => finalizeEvent(e, sk) } as never;

  const servers = (process.env.BLOSSOM_SERVERS ??
    'https://blossom.primal.net/').split(',');

  try {
    const uploader = new BlossomUploader({ servers, signer });
    const tags = await uploader.upload(file);
    const urlTag = tags.find(([name]) => name === 'url' || name === 'r');
    const url = urlTag?.[1] ?? tags[0]?.[1];
    if (!url) {
      say('blossom returned no url');
      return null;
    }
    return { url, tags };
  } catch (e) {
    say(`blossom upload failed: ${String(e).slice(0, 200)}`);
    return null;
  }
}

// ---------------------------------------------------------------------------
// 7. publish
// ---------------------------------------------------------------------------
async function publish(
  sk: Uint8Array,
  imageUrl: string,
  imageTags: string[][],
  a: ReturnType<typeof analyse>,
  summary: string,
  sourceHex: string,
): Promise<string> {
  const tags: string[][] = [
    ['t', 'visual-sentiment'],
    ['t', a.leadingSentiment.toLowerCase()],
    ['t', a.primaryTopic.toLowerCase()],
    ['t', a.style.toLowerCase()],
    ['alt', 'Visual generated from sentiment and trending topics.'],
    ['p', sourceHex],
    ...imageTags,
  ];
  const content = summary
    ? `${MODE}\n\n${summary}\n\n${imageUrl}`
    : `${MODE}\n\n${imageUrl}`;

  const event = finalizeEvent(
    {
      kind: 1,
      content,
      created_at: Math.floor(Date.now() / 1000),
      tags,
    } as never,
    sk,
  );
  const pubkey = await getPublicKey(sk);
  say(`publishing as ${nip19.npubEncode(pubkey)} to ${RELAYS.length} relays`);
  const results = await Promise.allSettled(RELAYS.map((r) => pool.publish([r], event)));
  const ok = results.filter((r) => r.status === 'fulfilled').length;
  say(`published on ${ok}/${RELAYS.length} relays`);
  if (ok === 0) throw new Error('no relay accepted the note');
  return event.id;
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
async function main() {
  say(`mode=${MODE} ${dryRun ? '(DRY RUN - no publish)' : '(PUBLISH)'}`);
  const sk = await loadSecretKey();
  const sourceHex = hexOf(SOURCE_NPUB);

  const state = await loadState();
  const now = Math.floor(Date.now() / 1000);
  const since = state[MODE]?.lastRun ?? now - 12 * 3600;
  const windowHours = (now - since) / 3600;

  // Two triggers can fire close together (a timer plus a manual call, two
  // timers after a reboot). The window is "since the last post", so a second
  // run right after the first would see almost nothing - refuse rather than
  // post a near-duplicate.
  const MIN_WINDOW_H = Number(process.env.GMSTR_MIN_WINDOW_H ?? 2);
  if (state[MODE]?.lastRun && windowHours < MIN_WINDOW_H) {
    say(
      `window is only ${windowHours.toFixed(1)}h (last ${MODE} post was ` +
        `${new Date(state[MODE].lastRun * 1000).toISOString()}) - skipping`,
    );
    return;
  }
  say(`window: ${windowHours.toFixed(1)}h (since ${new Date(since * 1000).toISOString()})`);

  const authors = await resolveWebOfTrust();
  const notes = await collectNotes(authors, since, now);
  say(`collected ${notes.length} notes from ${authors.length} trusted pubkeys`);

  if (!notes.length) {
    say('nothing happened in this window - nothing to post');
    return;
  }

  const analysis = analyse(notes);
  say(
    `sentiment=${analysis.leadingSentiment} topic=${analysis.primaryTopic} ` +
      `style=${analysis.style} counts=${JSON.stringify(analysis.counts)}`,
  );
  say(`trending: ${analysis.trendingTopics.map((t) => `${t.topic}(${t.count})`).join(', ') || 'none'}`);
  say(`deterministic prompt: ${assemblePrompt(analysis)}`);

  const { summary, prompt } = await jester(analysis, notes, MODE);
  say(`jester prompt: ${prompt}`);

  const imagePath = await render(prompt);
  if (!imagePath) process.exit(1);
  say(`image: ${imagePath}`);

  if (dryRun) {
    say('dry run - not uploading, not publishing');
    return;
  }

  const uploaded = await uploadToBlossom(imagePath, sk);
  if (!uploaded) process.exit(1);
  say(`blossom: ${uploaded.url}`);

  const id = await publish(sk, uploaded.url, uploaded.tags, analysis, summary, sourceHex);
  say(`done - event ${id}`);

  // only advance the window after a successful publish
  state[MODE] = { lastRun: now, lastEventId: id };
  await saveState(state);
  say(`window for ${MODE} now starts at ${new Date(now * 1000).toISOString()}`);
}

// Relays that reject our key with "NIP-05 verification needed" throw inside
// the pool's socket handler, long after the note is accepted elsewhere.
// That is noise, not a failure - it must not take the process down with a
// non-zero exit (systemd would mark the cron run failed).
process.on('unhandledRejection', (reason) => {
  const msg = String(reason?.message ?? reason);
  if (msg.includes('NIP-05') || msg.includes('blocked')) {
    say(`relay complained (${msg}) - ignoring`);
    return;
  }
  console.error('[gmstr] unhandled rejection:', reason);
});

main().catch((e) => {
  console.error('[gmstr] FAILED:', e);
  process.exit(1);
});
