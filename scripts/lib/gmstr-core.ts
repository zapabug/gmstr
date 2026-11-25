/**
 * Shared core for the gmstr gm/gn cycle.
 *
 * Everything the three runs need: the source's web of trust, the notes in the
 * window, the engagement mix, the state file, the key handling, the upload
 * and the publish. Kept in one place so the analyst, the prompt builder and
 * the orchestrator cannot drift apart.
 */

import { readFile, writeFile, mkdir, chmod } from 'node:fs/promises';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { SimplePool, finalizeEvent, generateSecretKey, getPublicKey, nip19, verifyEvent } from 'nostr-tools';
import type { Event, Filter } from 'nostr-tools';
import { BunkerSigner, parseBunkerInput } from 'nostr-tools/nip46';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { BlossomUploader } from '@nostrify/nostrify/uploaders';

import {
  determineSentimentDecision,
  extractTopics,
  parseZapRequestAmount,
  synthesizeVisual,
  type EngagementContext,
  type SentimentLabel,
  type VisualEvent,
} from '../../src/lib/visual';

// ---------------------------------------------------------------------------
// config
// ---------------------------------------------------------------------------
export const DEFAULT_SOURCE = 'npub1mqa4auvfmalgs338999h22tf23upfs70uwyetneq0szquqamu7jqkhlfa7';

export const CONFIG = {
  sourceNpub: process.env.GMSTR_SOURCE_NPUB ?? DEFAULT_SOURCE,
  relays: (
    process.env.GMSTR_RELAYS ??
    'wss://relay.primal.net,wss://offchain.pub,wss://nostr.bitcoiner.social'
  ).split(','),
  llmUrl: process.env.LLM_URL ?? 'http://127.0.0.1:8081/v1',
  llmModel: process.env.LLM_MODEL ?? 'Ministral-3-8B-Instruct-2512-Q4_K_M',
  // One model per step (the card holds one at a time, so a step change is a
  // model swap). Analyst, audit and judge stay on llmModel (Mistral). The post
  // text (the jokes) comes from Qwen3: grok was too mean, not Jester-like. The
  // scene prompt for the image comes from grok (Apollyon; Revenant was removed
  // 2026-11-14). GMSTR_SINGLE_MODEL=1 ignores the split so one model can be run
  // end to end (the comparison does this).
  modelVoice: process.env.GMSTR_MODEL_VOICE ?? 'mlabonne_Qwen3-8B-abliterated-Q4_K_M',
  modelPrompt: process.env.GMSTR_MODEL_PROMPT ?? 'grok-oss-Apollyon-8B-heretic.i1-Q4_K_M',
  // the analyst writes the report; the audit (always llmModel) checks it
  modelAnalyst: process.env.GMSTR_MODEL_ANALYST ?? process.env.LLM_MODEL ?? 'Ministral-3-8B-Instruct-2512-Q4_K_M',
  confyctl: process.env.CONFYCTL ?? join(homedir(), '.local/bin/confyctl'),
  dumclawConfig: join(homedir(), '.config/dumclaw/config.toml'),
  stateFile: process.env.GMSTR_STATE ?? join(homedir(), '.dumclaw/gmstr_state.json'),
  // where confyctl saves renders (ComfyUI's --output-directory, see confy/start-comfy.sh)
  outputDir: join(homedir(), 'Pictures/ComfyUI'),
  // the finished image of every gmstr run (real and dry), moved out of ComfyUI's
  // output folder so ~/Pictures/ComfyUI keeps only the other renders
  imageDir: process.env.GMSTR_IMAGE_DIR ?? join(homedir(), 'Pictures/gmstr'),
  // analyst reports and prompts: text, so they stay out of ~/Pictures
  reportDir: join(homedir(), '.dumclaw/gmstr'),
  styleBias: Number(process.env.GMSTR_STYLE_BIAS ?? 45),
  focusTopic: process.env.GMSTR_FOCUS_TOPIC ?? '',
  styleOverride: (process.env.GMSTR_STYLE_OVERRIDE ?? 'auto') as
    | 'auto'
    | 'Realistic'
    | 'Cartoon'
    | 'Abstract'
    | 'Painting'
    | 'Photorealistic'
    | '3D',
  promptNotes: process.env.GMSTR_PROMPT_NOTES ?? '',
  followLimit: Number(process.env.GMSTR_FOLLOW_LIMIT ?? 120),
  maxNotesForLlm: Number(process.env.GMSTR_LLM_NOTES ?? 40),
  minWindowHours: Number(process.env.GMSTR_MIN_WINDOW_H ?? 2),
  windowHoursFallback: Number(process.env.GMSTR_WINDOW_HOURS ?? 12),
  /** 'auto' posts the commentary only when the analyst wrote a good one */
  commentary: (process.env.GMSTR_COMMENTARY ?? 'auto') as 'auto' | 'always' | 'never',
  // The Jester Report is signed by Zapa's own identity (TugaJoe) through his
  // NIP-46 bunker; the pairing lives outside the repo, mode 600.
  bunkerFile: process.env.GMSTR_BUNKER_FILE ?? join(homedir(), '.config/gmstr/bunker.json'),
  publishAs: process.env.GMSTR_PUBLISH_AS ?? DEFAULT_SOURCE,
  bunkerTimeoutMs: Number(process.env.GMSTR_BUNKER_TIMEOUT_S ?? 120) * 1000,
  // the voice runs hot on purpose: it should riff, not recite
  voiceTemperature: Number(process.env.GMSTR_VOICE_TEMP ?? 3.0),
  voiceMinP: Number(process.env.GMSTR_VOICE_MIN_P ?? 0.1),
  blossomServers: (process.env.BLOSSOM_SERVERS ?? 'https://blossom.primal.net/').split(','),
};

export function say(msg: string) {
  console.log(`[gmstr] ${msg}`);
}

// ---------------------------------------------------------------------------
// keys - nostr-tools 2.x returns an npub's hex as ASCII bytes and an nsec's
// key as raw bytes, so handle both shapes.
// ---------------------------------------------------------------------------
export function hexOf(npub: string): string {
  const d = nip19.decode(npub).data as Uint8Array;
  if (d.length === 32) return Buffer.from(d).toString('hex');
  if (d.length === 64) return Buffer.from(d).toString('utf8');
  throw new Error(`unexpected npub payload length ${d.length}`);
}

export function secretKeyOf(nsec: string): Uint8Array {
  const d = nip19.decode(nsec).data as Uint8Array;
  if (d.length === 32) return new Uint8Array(d);
  if (d.length === 64) {
    return new Uint8Array(Buffer.from(Buffer.from(d).toString('utf8'), 'hex'));
  }
  throw new Error(`unexpected nsec payload length ${d.length}`);
}

/** The hex pubkey the report is published under (the agent key unless signing via the bunker). */
export async function posterHex(): Promise<string> {
  return process.env.GMSTR_SIGN === 'bunker' ? hexOf(CONFIG.publishAs) : getPublicKey(await loadSecretKey());
}

export async function loadSecretKey(): Promise<Uint8Array> {
  const fromEnv = process.env.GMSTR_PUBLISH_NSEC;
  if (fromEnv) return secretKeyOf(fromEnv);
  if (existsSync(CONFIG.dumclawConfig)) {
    const toml = await readFile(CONFIG.dumclawConfig, 'utf8');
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
export interface GmstrState {
  [mode: string]: { lastRun: number; lastEventId?: string };
}

export async function loadState(): Promise<GmstrState> {
  try {
    return JSON.parse(await readFile(CONFIG.stateFile, 'utf8'));
  } catch {
    return {};
  }
}

export async function saveState(s: GmstrState) {
  await mkdir(join(homedir(), '.dumclaw'), { recursive: true });
  await writeFile(CONFIG.stateFile, JSON.stringify(s, null, 2));
}

// ---------------------------------------------------------------------------
// relay plumbing
// ---------------------------------------------------------------------------
export const pool = new SimplePool();

// GMSTR_SNAPSHOT=<file> freezes the relay data: the first run stores every
// query's answer, later runs replay it, so models can be compared on exactly
// the same notes. `until` is "now" and changes every run, so it is not part of
// the key.
const SNAPSHOT = process.env.GMSTR_SNAPSHOT;
let snapshot: Record<string, Event[]> | null = null;
const snapKey = (filter: Filter) => JSON.stringify({ ...filter, until: undefined });

export async function query(filter: Filter, ms = 9000): Promise<Event[]> {
  if (SNAPSHOT && !snapshot) {
    try {
      snapshot = JSON.parse(readFileSync(SNAPSHOT, 'utf8'));
    } catch {
      snapshot = {};
    }
  }
  const key = SNAPSHOT ? snapKey(filter) : '';
  if (snapshot && key in snapshot) return snapshot[key];
  const out = await fetchLive(filter, ms);
  if (snapshot) {
    snapshot[key] = out;
    writeFileSync(SNAPSHOT!, JSON.stringify(snapshot));
  }
  return out;
}

/** How long one relay may take to say "that is all I have" before we stop waiting for it. */
const EOSE_WAIT_MS = Number(process.env.GMSTR_EOSE_WAIT_MS ?? 5000);

async function fetchLive(filter: Filter, ms: number): Promise<Event[]> {
  const out: Event[] = [];
  await new Promise<void>((resolve) => {
    let done = false;
    // Resolve as soon as every relay has sent EOSE (or the slowest has waited
    // EOSE_WAIT_MS). This used to ignore EOSE and always sit out the full `ms`,
    // so each of the ~26 queries of a run cost 12 s even when the relays
    // answered in under a second: about six minutes of pure waiting per run.
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sub.close();
      resolve();
    };
    const timer = setTimeout(finish, ms);
    const sub = pool.subscribe(CONFIG.relays, filter, {
      maxWait: Math.max(1000, Math.min(ms - 2500, EOSE_WAIT_MS)),
      onevent: (e) => out.push(e),
      oneose: finish,
    });
    if (done) sub.close();
  });
  return out;
}

/** Run `fn` over `items`, at most `limit` at a time, results in input order. */
export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

/** Relay queries in flight at once (relays cap open subscriptions per connection). */
const QUERY_PARALLEL = Number(process.env.GMSTR_QUERY_PARALLEL ?? 6);

// ---------------------------------------------------------------------------
// the source's web of trust
// ---------------------------------------------------------------------------
export async function resolveWebOfTrust(): Promise<string[]> {
  const sourceHex = hexOf(CONFIG.sourceNpub);
  say(`source: ${CONFIG.sourceNpub} (${sourceHex.slice(0, 16)}...)`);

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
  if (!uniq.includes(sourceHex)) uniq.unshift(sourceHex);
  return uniq.slice(0, CONFIG.followLimit);
}

/**
 * GMSTR_LATEST=<n>: skip the web of trust and the window and take the n newest
 * kind-1 notes from the configured relay(s). For testing against one relay.
 */
export const LATEST = Number(process.env.GMSTR_LATEST ?? 0);

export async function collectLatest(n = LATEST): Promise<VisualEvent[]> {
  const events = await query({ kinds: [1], limit: n }, 12000);
  const byId = new Map<string, VisualEvent>();
  for (const e of events) if (!byId.has(e.id)) byId.set(e.id, e as unknown as VisualEvent);
  return [...byId.values()].sort((a, b) => b.created_at - a.created_at).slice(0, n);
}

export async function collectNotes(
  authors: string[],
  since: number,
  until: number,
): Promise<VisualEvent[]> {
  const CHUNK = 100;
  const chunks: string[][] = [];
  for (let i = 0; i < authors.length; i += CHUNK) chunks.push(authors.slice(i, i + CHUNK));
  const results = await mapLimit(chunks, QUERY_PARALLEL, (slice) =>
    query({ kinds: [1], authors: slice, since, until, limit: 400 }, 12000),
  );
  const out: VisualEvent[] = results.flat().map((e) => e as unknown as VisualEvent);
  const byId = new Map<string, VisualEvent>();
  for (const e of out) if (!byId.has(e.id)) byId.set(e.id, e);
  return [...byId.values()].sort((a, b) => b.created_at - a.created_at);
}

// ---------------------------------------------------------------------------
// the engagement mix needs the engagement
// ---------------------------------------------------------------------------
export async function buildEngagementContext(noteIds: string[]): Promise<EngagementContext> {
  const context: EngagementContext = {
    zapTotals: new Map(),
    zapCounts: new Map(),
    replyCounts: new Map(),
    repostCounts: new Map(),
    reactionCounts: new Map(),
  };
  if (!noteIds.length) return context;

  const CHUNK = 100;
  const filters: Filter[] = [];
  for (let i = 0; i < noteIds.length; i += CHUNK) {
    const slice = noteIds.slice(i, i + CHUNK);
    filters.push(
      { kinds: [9735], '#e': slice, limit: 400 },
      { kinds: [6, 16], '#e': slice, limit: 400 },
      { kinds: [7], '#e': slice, limit: 400 },
      { kinds: [1], '#e': slice, limit: 400 },
    );
  }
  const events: Event[] = (await mapLimit(filters, QUERY_PARALLEL, (f) => query(f, 12000))).flat();

  for (const event of events) {
    const relatedId = event.tags.find(([name]: string[]) => name === 'e')?.[1];
    if (!relatedId) continue;
    if (event.kind === 9735) {
      const amountTag = event.tags.find(([name]: string[]) => name === 'amount')?.[1];
      const descriptionTag = event.tags.find(([name]: string[]) => name === 'description')?.[1];
      const amount = amountTag
        ? Number.parseInt(amountTag, 10) / 1000
        : descriptionTag
          ? parseZapRequestAmount(descriptionTag) / 1000
          : 0;
      context.zapTotals.set(
        relatedId,
        (context.zapTotals.get(relatedId) ?? 0) + (Number.isNaN(amount) ? 0 : amount),
      );
      context.zapCounts.set(relatedId, (context.zapCounts.get(relatedId) ?? 0) + 1);
    }
    if (event.kind === 6 || event.kind === 16) {
      context.repostCounts.set(relatedId, (context.repostCounts.get(relatedId) ?? 0) + 1);
    }
    if (event.kind === 7) {
      context.reactionCounts.set(relatedId, (context.reactionCounts.get(relatedId) ?? 0) + 1);
    }
    if (event.kind === 1) {
      context.replyCounts.set(relatedId, (context.replyCounts.get(relatedId) ?? 0) + 1);
    }
  }

  const sum = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
  say(
    `engagement: ${events.length} events, ${sum(context.zapTotals).toFixed(0)} sats, ` +
      `${sum(context.replyCounts)} replies, ${sum(context.repostCounts)} reposts, ` +
      `${sum(context.reactionCounts)} reactions`,
  );
  return context;
}

// ---------------------------------------------------------------------------
// the analysis + the engagement mix
// ---------------------------------------------------------------------------
export interface GmstrAnalysis {
  usable: VisualEvent[];
  counts: Record<SentimentLabel, number>;
  leadingSentiment: SentimentLabel;
  trendingTopics: { topic: string; count: number }[];
  primaryTopic: string;
  style: string;
  palette: string;
  synthesis: ReturnType<typeof synthesizeVisual>;
}

export function analyse(notes: VisualEvent[], context: EngagementContext): GmstrAnalysis {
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

  const synthesis = synthesizeVisual(notes, context, {
    focusTopic: CONFIG.focusTopic,
    styleBias: CONFIG.styleBias,
    styleOverride: CONFIG.styleOverride,
    sentiment: leadingSentiment,
  });

  return {
    usable,
    counts,
    leadingSentiment,
    trendingTopics,
    primaryTopic: synthesis.topic,
    style: synthesis.style,
    palette: synthesis.palette,
    synthesis,
  };
}

// ---------------------------------------------------------------------------
// the local model
// ---------------------------------------------------------------------------
function modelFor(label: string): string {
  if (process.env.GMSTR_SINGLE_MODEL) return CONFIG.llmModel;
  if (label.startsWith('voice')) return CONFIG.modelVoice;
  if (label.startsWith('prompt')) return CONFIG.modelPrompt;
  if (label === 'analyst') return CONFIG.modelAnalyst;
  return CONFIG.llmModel;
}

const LLM_RETRY_DELAY_MS = 15_000;

/**
 * POST one chat completion to the local router and return the text.
 * A 5xx gets one retry after 15 s (the router may be mid model-swap) and its
 * body is kept in the error, so a failed run says why instead of just "500".
 */
async function postChat(label: string, payload: Record<string, unknown>): Promise<string> {
  // A note cut in the middle of an emoji leaves half a surrogate pair. JSON.stringify
  // writes it as a lone \ud83d escape and llama.cpp's strict parser answers 500
  // "invalid string: surrogate U+D800..U+DBFF must be followed by ..." - that took
  // both the 2026-11-13 22:30 and 2026-11-14 07:30 reports down. toWellFormed()
  // turns any lone surrogate into U+FFFD, so the body is always valid.
  const body = JSON.stringify(payload, (_k, v) => (typeof v === 'string' ? v.toWellFormed() : v));
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${CONFIG.llmUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal: AbortSignal.timeout(240_000),
    });
    if (res.ok) {
      const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      const text = data.choices?.[0]?.message?.content ?? '';
      say(`${label}: ${text.replace(/\s+/g, ' ').slice(0, 220)}`);
      return text;
    }
    const errBody = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 500);
    const msg = `llm http ${res.status} (${String(payload.model)})${errBody ? `: ${errBody}` : ''}`;
    if (res.status >= 500 && attempt === 1) {
      say(`${label}: ${msg} - retrying in ${LLM_RETRY_DELAY_MS / 1000}s`);
      await new Promise((r) => setTimeout(r, LLM_RETRY_DELAY_MS));
      continue;
    }
    throw new Error(msg);
  }
}

export async function askLocalModel(
  system: string,
  user: string,
  label: string,
  maxTokens = 400,
  temperature = 0.8,
  minP?: number,
): Promise<string> {
  return postChat(label, {
    model: modelFor(label),
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    max_tokens: maxTokens,
    temperature,
    // thinking models (Qwen3) spend the whole small token budget on hidden reasoning
    chat_template_kwargs: { enable_thinking: false },
    // llama.cpp: drop tokens under minP x the top token's probability, so a
    // hot temperature stays wild without turning into word salad
    ...(minP !== undefined && { min_p: minP }),
  });
}

export interface ChatTurn {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** Multi-turn chat with the local model, for steps that need a conversation. */
export async function chatLocalModel(
  messages: ChatTurn[],
  label: string,
  maxTokens = 200,
  temperature = 0.3,
): Promise<string> {
  return postChat(label, {
    model: modelFor(label),
    messages,
    max_tokens: maxTokens,
    temperature,
    chat_template_kwargs: { enable_thinking: false },
  });
}

// ---------------------------------------------------------------------------
// upload + publish
// ---------------------------------------------------------------------------
export async function uploadToBlossom(
  filePath: string,
  sk: Uint8Array,
): Promise<{ url: string; tags: string[][] } | null> {
  const bytes = await readFile(filePath);
  const file = new File([bytes], filePath.split('/').pop() ?? 'gmstr.png', {
    type: filePath.endsWith('.png') ? 'image/png' : 'image/jpeg',
  });
  const signer = { signEvent: async (e: never) => finalizeEvent(e, sk) } as never;
  try {
    const uploader = new BlossomUploader({ servers: CONFIG.blossomServers, signer });
    const tags = await uploader.upload(file);
    const urlTag = tags.find(([name]) => name === 'url' || name === 'r');
    const url = urlTag?.[1] ?? tags[0]?.[1];
    if (!url) return null;
    return { url, tags };
  } catch (e) {
    say(`blossom upload failed: ${String(e).slice(0, 200)}`);
    return null;
  }
}

// ---------------------------------------------------------------------------
// the Jester Report - post text and the bunker that signs it
// ---------------------------------------------------------------------------
const REPORT_TAG = 'jesterreport';
const COMMENTARY_MAX = 280;

/**
 * Third-party note text reaches the analyst (audit C16), and this post goes
 * out under Zapa's own name, so the commentary is clamped: no links, no
 * nostr entities, no hashtags, plain lines, a hard length cap.
 */
export function cleanCommentary(text: string): string {
  const cleaned = text
    .replace(/\b(?:https?|wss?):\/\/\S+/gi, '')
    .replace(/\bnostr:\S+/gi, '')
    .replace(/\b(?:npub|nsec|note|nevent|nprofile|naddr|nrelay)1[02-9ac-hj-np-z]+/gi, '')
    .replace(/#(\w)/g, '$1')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .trim();
  if (cleaned.length <= COMMENTARY_MAX) return cleaned;
  const cut = cleaned.slice(0, COMMENTARY_MAX);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : COMMENTARY_MAX).trim()}…`;
}

/** The whole post. The dry run prints this same text. */
export function reportContent(mode: 'gm' | 'gn', commentary: string, imageUrl: string): string {
  return [`🃏 The Jester Report · ${mode.toUpperCase()}`, cleanCommentary(commentary), imageUrl, `#${REPORT_TAG}`]
    .filter(Boolean)
    .join('\n\n');
}

export function reportTags(extra: string[][]): string[][] {
  return [['t', REPORT_TAG], ...extra];
}

interface BunkerPairing {
  uri: string;
  clientKey: string; // hex, gmstr's own NIP-46 client key (not a nostr identity)
  pubkey: string; // hex of the identity the bunker must sign as
}

function withTimeout<T>(p: Promise<T>, what: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) =>
      setTimeout(
        () => reject(new Error(`${what}: no answer from the bunker in ${CONFIG.bunkerTimeoutMs / 1000}s`)),
        CONFIG.bunkerTimeoutMs,
      ),
    ),
  ]);
}

/**
 * Pair gmstr with the bunker once: connect with the bunker:// URI (its secret
 * is single-use), check the bunker signs as the expected identity, save.
 */
export async function pairBunker(uri: string): Promise<string> {
  const bp = await parseBunkerInput(uri);
  if (!bp) throw new Error('not a bunker:// URI');
  const clientKey = generateSecretKey();
  const signer = new BunkerSigner(clientKey, bp, { pool });
  try {
    await withTimeout(signer.connect(), 'connect');
    const pubkey = await withTimeout(signer.getPublicKey(), 'get_public_key');
    const want = hexOf(CONFIG.publishAs);
    if (pubkey !== want) {
      throw new Error(
        `the bunker signs as ${nip19.npubEncode(pubkey)}, expected ${nip19.npubEncode(want)} - not saved`,
      );
    }
    await mkdir(join(CONFIG.bunkerFile, '..'), { recursive: true });
    const pairing: BunkerPairing = { uri, clientKey: bytesToHex(clientKey), pubkey };
    await writeFile(CONFIG.bunkerFile, JSON.stringify(pairing, null, 2), { mode: 0o600 });
    await chmod(CONFIG.bunkerFile, 0o600);
    return pubkey;
  } finally {
    await signer.close();
  }
}

/** Sign through the saved pairing. Fails closed: no pairing, no post. */
export async function signWithBunker(template: {
  kind: number;
  content: string;
  tags: string[][];
  created_at: number;
}) {
  if (!existsSync(CONFIG.bunkerFile)) {
    throw new Error(`no bunker pairing at ${CONFIG.bunkerFile} - run: bun run scripts/gmstr-bunker.ts pair '<bunker://...>'`);
  }
  const pairing = JSON.parse(await readFile(CONFIG.bunkerFile, 'utf8')) as BunkerPairing;
  const bp = await parseBunkerInput(pairing.uri);
  if (!bp) throw new Error(`bad bunker URI in ${CONFIG.bunkerFile}`);
  const signer = new BunkerSigner(hexToBytes(pairing.clientKey), bp, { pool });
  try {
    const event = await withTimeout(signer.signEvent(template), 'sign_event');
    if (event.pubkey !== pairing.pubkey || !verifyEvent(event)) {
      throw new Error(`the bunker returned an event not validly signed by ${nip19.npubEncode(pairing.pubkey)}`);
    }
    return event;
  } finally {
    await signer.close();
  }
}

/** Sign the Jester Report through the bunker and publish it. */
/** Send one event to a relay and wait for its OK; resolves with the relay's verdict. */
function sendToRelay(url: string, event: unknown): Promise<{ url: string; ok: boolean; why: string }> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok: boolean, why: string, ws?: WebSocket) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        ws?.close();
      } catch {
        // already closed
      }
      resolve({ url, ok, why });
    };
    const timer = setTimeout(() => finish(false, 'no answer in 10s'), 10_000);
    const ws = new WebSocket(url);
    ws.onopen = () => ws.send(JSON.stringify(['EVENT', event]));
    ws.onmessage = (m) => {
      const d = JSON.parse(String(m.data));
      if (d[0] === 'OK') finish(!!d[2], d[3] ?? '', ws);
    };
    ws.onerror = () => finish(false, 'connection error', ws);
  });
}

// The Jester Report is Jester's own account: signed with the agent key, no
// bunker, so a phone that is off or restarting can no longer stop the post.
// GMSTR_SIGN=bunker brings the old signing-as-the-source path back.
export async function publishReport(content: string, tags: string[][]): Promise<string> {
  const template = { kind: 1, content, created_at: Math.floor(Date.now() / 1000), tags };
  const event =
    process.env.GMSTR_SIGN === 'bunker'
      ? await signWithBunker(template)
      : finalizeEvent(template, await loadSecretKey());
  say(`publishing as ${nip19.npubEncode(event.pubkey)} to ${CONFIG.relays.length} relays`);
  // a relay only counts when it answers OK: a call that did not throw proves nothing
  const results = await Promise.all(CONFIG.relays.map((r) => sendToRelay(r, event)));
  for (const r of results) say(`  ${r.ok ? 'accepted' : 'REJECTED'} ${r.url}${r.why ? ` (${r.why})` : ''}`);
  const ok = results.filter((r) => r.ok).length;
  say(`published on ${ok}/${CONFIG.relays.length} relays`);
  if (ok === 0) throw new Error('no relay accepted the note');
  return event.id;
}

// ---------------------------------------------------------------------------
// mode
// ---------------------------------------------------------------------------
/**
 * Close the relay sockets and leave.
 *
 * nostr-tools' SimplePool keeps WebSocket connections open, so a script that
 * merely falls off the end of main() never exits - the parent (the
 * orchestrator) waits forever for it. Every script must end with this.
 */
export function shutdown(code = 0): void {
  try {
    pool.close(CONFIG.relays);
  } catch {
    /* the pool may not be open */
  }
  process.exit(code);
}

export function parseMode(): 'gm' | 'gn' {
  const eq = process.argv.find((a) => a.startsWith('--mode='))?.split('=')[1];
  const sp = process.argv.includes('--mode')
    ? process.argv[process.argv.indexOf('--mode') + 1]
    : undefined;
  const raw = (eq ?? sp ?? (process.argv.includes('--gn') ? 'gn' : 'gm')).toLowerCase();
  return raw === 'gn' ? 'gn' : 'gm';
}

// Relays that reject our key with "NIP-05 verification needed" throw inside
// the pool's socket handler, long after the note is accepted elsewhere. That
// is noise, not a failure - it must not take the process down with a non-zero
// exit (systemd would mark the cron run failed).
process.on('unhandledRejection', (reason) => {
  const msg = String((reason as { message?: string })?.message ?? reason);
  if (msg.includes('NIP-05') || msg.includes('blocked')) {
    say(`relay complained (${msg}) - ignoring`);
    return;
  }
  console.error('[gmstr] unhandled rejection:', reason);
});
