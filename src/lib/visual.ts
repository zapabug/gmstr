/**
 * Pure visual-sentiment logic for the gmstr Nostr dashboard.
 *
 * Extracted from src/pages/Index.tsx (2026-10-22) so the browser app and
 * the headless cron worker (scripts/gmstr-cron.ts) share ONE source of
 * truth - the cron must produce the same prompt the UI would have.
 *
 * No React, no browser globals: this module runs in the app AND in bun.
 */

import { nip19 } from 'nostr-tools';

/** Minimal structural event shape - compatible with nostrify's NostrEvent. */
export interface VisualEvent {
  id: string;
  pubkey: string;
  content: string;
  created_at: number;
  tags: string[][];
}

export interface VisualMetadata {
  display_name?: string;
  name?: string;
  username?: string;
  [key: string]: unknown;
}

export type SentimentLabel = 'Euforic' | 'Positive' | 'Neutral' | 'Negative';

export type CameraStyle =
  | 'Realistic'
  | 'Cartoon'
  | 'Abstract'
  | 'Painting'
  | 'Photorealistic'
  | '3D';

export type DecisionRule = {
  sentiment: SentimentLabel;
  topic: string;
  style: CameraStyle;
};

export type SentimentIntensity = 'low' | 'medium' | 'high' | 'max';

export type EngagementStats = {
  zaps: number;
  zapsCount: number;
  replies: number;
  reposts: number;
  reactions: number;
};

export type SentimentDecision = {
  label: SentimentLabel;
  intensity: SentimentIntensity;
  isHighlight: boolean;
  engagement: EngagementStats;
};

export type ExportedNote = {
  content: string;
  created_at: number;
  zaps: number;
  reposts: number;
  replies: number;
  emojis: number;
};

export type ExportPayload = {
  exportedAt: string;
  myPubkey: string;
  myLastGmGn: {
    id: string;
    created_at: number;
    content: string;
    zaps: number;
    reposts: number;
    repliesCount: number;
  } | null;
  notes: ExportedNote[];
  summaryStats: {
    totalZapsAcrossNotes: number;
    euforicNotesCount: number;
    highestZaps: number;
    notesIncluded: number;
  };
};

export type ScheduledPostType = 'GM' | 'GN';

export type VisualPrompt = {
  sentiment: SentimentLabel;
  topic: string;
  style: CameraStyle;
  palette: string;
};

export type SentimentSource = 'global' | 'follows';

export type EngagementContext = {
  zapTotals: Map<string, number>;
  zapCounts: Map<string, number>;
  replyCounts: Map<string, number>;
  repostCounts: Map<string, number>;
  reactionCounts: Map<string, number>;
};

export type EventBundle = {
  notes: VisualEvent[];
  votes: VisualEvent[];
  source: SentimentSource;
  context: EngagementContext;
};

export const SENTIMENT_WORDS: Record<SentimentLabel, string[]> = {
  Euforic: ['euphoric', 'legendary', 'historic', 'explosive'],
  Positive: [
    'love',
    'joy',
    'bright',
    'hope',
    'glow',
    'celebrate',
    'victory',
    'smile',
    'sunrise',
    'harmony',
    'spark',
    'uplift',
  ],
  Neutral: ['update', 'note', 'today', 'news', 'report', 'share', 'info', 'thread'],
  Negative: [
    'storm',
    'loss',
    'dark',
    'crisis',
    'fear',
    'urgent',
    'risk',
    'collapse',
    'warning',
    'hurt',
    'anger',
  ],
};

export const POSITIVE_EMOJI_THRESHOLD = 6;
export const EUFORIC_ZAP_THRESHOLD = 10000;
export const POSITIVE_ZAP_THRESHOLD = 1000;
export const HIGH_ENGAGEMENT_THRESHOLD = 1000;
export const EUFORIC_ENGAGEMENT_THRESHOLD = 15000;

export const SENTIMENT_PALETTES: Record<SentimentLabel, string> = {
  Euforic: 'Electric gold, neon magenta, and radiant teal with prismatic spark trails',
  Positive: 'Radiant amber, coral, and golden highlights with soft lavender haze',
  Neutral: 'Balanced silver, muted teal, and warm ivory gradients',
  Negative: 'Deep indigo, graphite, and cool cyan shadows with crimson accents',
};

export const DECISION_MATRIX: DecisionRule[] = [
  { sentiment: 'Positive', topic: 'art', style: 'Painting' },
  { sentiment: 'Positive', topic: 'music', style: 'Cartoon' },
  { sentiment: 'Neutral', topic: 'technology', style: 'Realistic' },
  { sentiment: 'Neutral', topic: 'science', style: '3D' },
  { sentiment: 'Negative', topic: 'climate change', style: 'Abstract' },
  { sentiment: 'Negative', topic: 'politics', style: 'Photorealistic' },
];

export const SENTIMENT_STYLES: Record<SentimentLabel, CameraStyle> = {
  Euforic: 'Painting',
  Positive: 'Painting',
  Neutral: 'Realistic',
  Negative: 'Abstract',
};

export const CAMERA_STYLES: CameraStyle[] = [
  'Realistic',
  'Cartoon',
  'Abstract',
  'Painting',
  'Photorealistic',
  '3D',
];

export const EUFORIC_STYLES: CameraStyle[] = ['Painting', 'Cartoon', '3D'];

export const SENTIMENT_BADGE_CLASSES: Record<SentimentLabel, string> = {
  Euforic: 'bg-fuchsia-500/20 text-fuchsia-600 border-fuchsia-500/30',
  Positive: 'bg-emerald-500/15 text-emerald-600 border-emerald-500/30',
  Neutral: 'bg-slate-500/10 text-slate-600 border-slate-500/20',
  Negative: 'bg-rose-500/15 text-rose-600 border-rose-500/30',
};

export const SENTIMENT_GLOWS: Record<SentimentLabel, string> = {
  Euforic: 'from-fuchsia-500/50 via-amber-400/30 to-transparent',
  Positive: 'from-amber-400/40 via-rose-400/20 to-transparent',
  Neutral: 'from-sky-400/30 via-slate-200/20 to-transparent',
  Negative: 'from-indigo-500/40 via-cyan-500/20 to-transparent',
};

export const INTENSITY_LABELS: Record<SentimentIntensity, string> = {
  low: 'Low intensity',
  medium: 'Moderate intensity',
  high: 'High intensity',
  max: 'Maximum intensity',
};

export function normalizeTopic(value: string) {
  return value.trim().toLowerCase();
}

export function extractTopics(event: VisualEvent) {
  const topics = new Set<string>();
  event.tags
    .filter(([name]) => name === 't')
    .map(([, tag]) => normalizeTopic(tag))
    .filter(Boolean)
    .forEach((tag) => topics.add(tag));

  const hashtagMatches = event.content.match(/#(\w+)/g) ?? [];
  hashtagMatches
    .map((tag) => normalizeTopic(tag.replace('#', '')))
    .filter(Boolean)
    .forEach((tag) => topics.add(tag));

  return Array.from(topics);
}

export function analyzeSentiment(text: string): SentimentLabel {
  const content = text.toLowerCase();
  const positiveMatches = SENTIMENT_WORDS.Positive.filter((word) =>
    content.includes(word)
  ).length;
  const negativeMatches = SENTIMENT_WORDS.Negative.filter((word) =>
    content.includes(word)
  ).length;
  const neutralMatches = SENTIMENT_WORDS.Neutral.filter((word) =>
    content.includes(word)
  ).length;

  const score = positiveMatches - negativeMatches;
  const total = Math.max(1, positiveMatches + negativeMatches + neutralMatches);
  const normalizedScore = score / total;

  if (normalizedScore > 0.3) {
    return 'Positive';
  }
  if (normalizedScore < -0.3) {
    return 'Negative';
  }

  return 'Neutral';
}

export const GM_PATTERNS = ['gm', 'gn', 'gm gm', 'good morning', 'good night'];
export const MEDIA_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.mp4', '.mov'];
export const NEGATIVE_DOMAINS = ['substack.com', 'x.com', 'twitter.com'];
export const GM_MESSAGE = 'gm';
export const GN_MESSAGE = 'gn';

export function hasMedia(content: string) {
  const lower = content.toLowerCase();
  return MEDIA_EXTENSIONS.some((ext) => lower.includes(ext));
}

export function containsGreeting(content: string) {
  const lower = content.toLowerCase();
  return GM_PATTERNS.some((pattern) => lower.includes(pattern));
}

export function containsLinks(content: string) {
  return /https?:\/\//.test(content);
}

export function isHeavyPromo(content: string) {
  const lower = content.toLowerCase();
  return NEGATIVE_DOMAINS.some((domain) => lower.includes(domain));
}

export function countEmojis(content: string) {
  const matches = content.match(/\p{Extended_Pictographic}/gu);
  return matches ? matches.length : 0;
}

export function isMostlyLinks(content: string) {
  const words = content.split(/\s+/).filter(Boolean);
  const links = words.filter((word) => word.startsWith('http')).length;
  return words.length > 0 && links / words.length > 0.5;
}

export function isHeavyRepost(event: VisualEvent, engagement: EngagementStats) {
  const hasOriginalContent = event.content.trim().length > 40;
  return engagement.reposts >= 3 && !hasOriginalContent;
}

export function parseZapRequestAmount(description: string) {
  try {
    const parsed = JSON.parse(description) as { tags?: string[][] };
    const amountTag = parsed.tags?.find(([name]) => name === 'amount')?.[1];
    const amount = amountTag ? Number.parseInt(amountTag, 10) : 0;
    return Number.isNaN(amount) ? 0 : amount;
  } catch {
    return 0;
  }
}

export function shortenNpub(npub: string) {
  return `${npub.slice(0, 12)}...${npub.slice(-4)}`;
}

export function canExportNotes(notes: VisualEvent[]) {
  return notes.length > 0;
}

export function resolveDisplayName(metadata?: VisualMetadata, pubkey?: string) {
  const name = metadata?.name || metadata?.display_name || metadata?.username;
  if (name) return name;
  if (!pubkey) return 'nostr user';
  const npub = nip19.npubEncode(pubkey);
  return shortenNpub(npub);
}

export function getAuthorFallback(pubkey: string) {
  return shortenNpub(nip19.npubEncode(pubkey));
}

export function buildExportNotes(notes: VisualEvent[], context: EngagementContext) {
  return notes
    .map((event) => {
      const engagement = computeEngagementStats(event, context);
      return { event, engagement };
    })
    .sort((a, b) => b.engagement.zaps - a.engagement.zaps);
}

export function scoreNote(engagement: EngagementStats) {
  return (
    engagement.zaps * 1.5 +
    engagement.zapsCount * 25 +
    engagement.replies * 12 +
    engagement.reposts * 10 +
    engagement.reactions * 5
  );
}

export function formatLocalTime(date: Date, timeZone: string) {
  try {
    return new Intl.DateTimeFormat('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone,
    }).format(date);
  } catch {
    return date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  }
}

export function getLocalDateKey(date: Date, timeZone: string) {
  try {
    return date.toLocaleDateString('en-CA', { timeZone });
  } catch {
    return date.toLocaleDateString('en-CA');
  }
}

export function computeNextSchedule(
  timeZone: string,
  gmTime: string,
  gnTime: string,
  scheduledType: ScheduledPostType
) {
  const now = new Date();
  let nowInZone = now;

  try {
    nowInZone = new Date(
      now.toLocaleString('en-US', {
        timeZone,
      })
    );
  } catch {
    nowInZone = now;
  }

  const [gmHour, gmMinute] = gmTime.split(':').map(Number);
  const [gnHour, gnMinute] = gnTime.split(':').map(Number);

  const targetTime =
    scheduledType === 'GM'
      ? { hour: gmHour, minute: gmMinute }
      : { hour: gnHour, minute: gnMinute };

  const next = new Date(nowInZone);
  next.setSeconds(0, 0);
  next.setHours(targetTime.hour, targetTime.minute, 0, 0);

  if (next <= nowInZone) {
    next.setDate(next.getDate() + 1);
  }

  return {
    nextRun: next,
    nextRunLocal: formatLocalTime(next, timeZone),
  };
}

export function sanitizeContent(content: string) {
  if (content.length <= 600) return content;
  return `${content.slice(0, 600)}…`;
}

export function isGmGn(content: string) {
  const lower = content.toLowerCase();
  return GM_PATTERNS.some((pattern) => lower.includes(pattern));
}

export function computeEngagementStats(event: VisualEvent, context: EngagementContext): EngagementStats {
  const zaps = context.zapTotals.get(event.id) ?? 0;
  const zapsCount = context.zapCounts.get(event.id) ?? 0;
  const replies = context.replyCounts.get(event.id) ?? 0;
  const reposts = context.repostCounts.get(event.id) ?? 0;
  const reactions = context.reactionCounts.get(event.id) ?? 0;

  return { zaps, zapsCount, replies, reposts, reactions };
}

export function determineSentimentDecision(
  event: VisualEvent,
  context: EngagementContext
): SentimentDecision {
  const engagement = computeEngagementStats(event, context);
  const totalEngagement =
    engagement.zaps + engagement.replies + engagement.reposts + engagement.reactions;

  if (
    engagement.zaps >= EUFORIC_ZAP_THRESHOLD ||
    totalEngagement >= EUFORIC_ENGAGEMENT_THRESHOLD ||
    engagement.zapsCount >= 50
  ) {
    return { label: 'Euforic', intensity: 'max', isHighlight: true, engagement };
  }

  if (engagement.zaps >= POSITIVE_ZAP_THRESHOLD || totalEngagement >= HIGH_ENGAGEMENT_THRESHOLD) {
    return {
      label: 'Positive',
      intensity: 'high',
      isHighlight: engagement.zaps >= POSITIVE_ZAP_THRESHOLD * 3 || engagement.zapsCount >= 20,
      engagement,
    };
  }

  const content = event.content;
  if (containsGreeting(content) || hasMedia(content) || countEmojis(content) >= POSITIVE_EMOJI_THRESHOLD) {
    return { label: 'Positive', intensity: 'high', isHighlight: false, engagement };
  }

  if (containsGreeting(content) && engagement.reactions >= 5) {
    return { label: 'Positive', intensity: 'high', isHighlight: false, engagement };
  }

  if (
    (containsLinks(content) && !hasMedia(content)) ||
    isHeavyPromo(content) ||
    isMostlyLinks(content) ||
    isHeavyRepost(event, engagement)
  ) {
    return { label: 'Negative', intensity: 'low', isHighlight: false, engagement };
  }

  const base = analyzeSentiment(content);
  return {
    label: base,
    intensity: base === 'Negative' ? 'low' : 'medium',
    isHighlight: false,
    engagement,
  };
}

export function pickCameraStyle(
  sentiment: SentimentLabel,
  topic: string,
  bias: number,
  override: CameraStyle | 'auto'
): CameraStyle {
  if (override !== 'auto') return override;

  if (sentiment === 'Euforic') {
    return EUFORIC_STYLES[Math.floor(Math.random() * EUFORIC_STYLES.length)] ?? 'Painting';
  }

  const normalizedTopic = normalizeTopic(topic);
  const rule = DECISION_MATRIX.find(
    (item) => item.sentiment === sentiment && item.topic === normalizedTopic
  );

  if (rule && bias < 60) {
    return rule.style;
  }

  return SENTIMENT_STYLES[sentiment];
}

export function buildPrompt({ sentiment, topic, style, palette }: VisualPrompt) {
  const descriptors: Record<SentimentLabel, string> = {
    Euforic: 'euphoric, vibrant, and celebratory',
    Positive: 'uplifting, luminous, and hopeful',
    Neutral: 'balanced, analytical, and serene',
    Negative: 'moody, intense, and reflective',
  };

  return `A ${style.toLowerCase()} scene inspired by ${topic}, ${descriptors[sentiment]} in tone. Palette: ${palette}. Include cinematic lighting, layered depth, and a subtle sense of motion.`;
}
