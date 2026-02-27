import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSeoMeta } from '@unhead/react';
import { useQuery } from '@tanstack/react-query';
import { type NostrEvent, type NostrMetadata } from '@nostrify/nostrify';
import { useNostr } from '@nostrify/react';
import { nip19 } from 'nostr-tools';
import { LoginArea } from '@/components/auth/LoginArea';
import { NoteContent } from '@/components/NoteContent';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { Textarea } from '@/components/ui/textarea';
import { useAuthor } from '@/hooks/useAuthor';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useLocalStorage } from '@/hooks/useLocalStorage';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { useUploadFile } from '@/hooks/useUploadFile';
import { useToast } from '@/hooks/useToast';
import { cn } from '@/lib/utils';

type SentimentLabel = 'Euforic' | 'Positive' | 'Neutral' | 'Negative';

type CameraStyle =
  | 'Realistic'
  | 'Cartoon'
  | 'Abstract'
  | 'Painting'
  | 'Photorealistic'
  | '3D';

type DecisionRule = {
  sentiment: SentimentLabel;
  topic: string;
  style: CameraStyle;
};

type SentimentIntensity = 'low' | 'medium' | 'high' | 'max';

type EngagementStats = {
  zaps: number;
  zapsCount: number;
  replies: number;
  reposts: number;
  reactions: number;
};

type SentimentDecision = {
  label: SentimentLabel;
  intensity: SentimentIntensity;
  isHighlight: boolean;
  engagement: EngagementStats;
};

type ExportedNote = {
  content: string;
  created_at: number;
  zaps: number;
  reposts: number;
  replies: number;
  emojis: number;
};

type ExportPayload = {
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

type ScheduledPostType = 'GM' | 'GN';

type VisualPrompt = {
  sentiment: SentimentLabel;
  topic: string;
  style: CameraStyle;
  palette: string;
};

type SentimentSource = 'global' | 'follows';

type EngagementContext = {
  zapTotals: Map<string, number>;
  zapCounts: Map<string, number>;
  replyCounts: Map<string, number>;
  repostCounts: Map<string, number>;
  reactionCounts: Map<string, number>;
};

type EventBundle = {
  notes: NostrEvent[];
  votes: NostrEvent[];
  source: SentimentSource;
  context: EngagementContext;
};

const SENTIMENT_WORDS: Record<SentimentLabel, string[]> = {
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

const POSITIVE_EMOJI_THRESHOLD = 6;
const EUFORIC_ZAP_THRESHOLD = 10000;
const POSITIVE_ZAP_THRESHOLD = 1000;
const HIGH_ENGAGEMENT_THRESHOLD = 1000;
const EUFORIC_ENGAGEMENT_THRESHOLD = 15000;

const SENTIMENT_PALETTES: Record<SentimentLabel, string> = {
  Euforic: 'Electric gold, neon magenta, and radiant teal with prismatic spark trails',
  Positive: 'Radiant amber, coral, and golden highlights with soft lavender haze',
  Neutral: 'Balanced silver, muted teal, and warm ivory gradients',
  Negative: 'Deep indigo, graphite, and cool cyan shadows with crimson accents',
};

const DECISION_MATRIX: DecisionRule[] = [
  { sentiment: 'Positive', topic: 'art', style: 'Painting' },
  { sentiment: 'Positive', topic: 'music', style: 'Cartoon' },
  { sentiment: 'Neutral', topic: 'technology', style: 'Realistic' },
  { sentiment: 'Neutral', topic: 'science', style: '3D' },
  { sentiment: 'Negative', topic: 'climate change', style: 'Abstract' },
  { sentiment: 'Negative', topic: 'politics', style: 'Photorealistic' },
];

const SENTIMENT_STYLES: Record<SentimentLabel, CameraStyle> = {
  Euforic: 'Painting',
  Positive: 'Painting',
  Neutral: 'Realistic',
  Negative: 'Abstract',
};

const CAMERA_STYLES: CameraStyle[] = [
  'Realistic',
  'Cartoon',
  'Abstract',
  'Painting',
  'Photorealistic',
  '3D',
];

const EUFORIC_STYLES: CameraStyle[] = ['Painting', 'Cartoon', '3D'];

const SENTIMENT_BADGE_CLASSES: Record<SentimentLabel, string> = {
  Euforic: 'bg-fuchsia-500/20 text-fuchsia-600 border-fuchsia-500/30',
  Positive: 'bg-emerald-500/15 text-emerald-600 border-emerald-500/30',
  Neutral: 'bg-slate-500/10 text-slate-600 border-slate-500/20',
  Negative: 'bg-rose-500/15 text-rose-600 border-rose-500/30',
};

const SENTIMENT_GLOWS: Record<SentimentLabel, string> = {
  Euforic: 'from-fuchsia-500/50 via-amber-400/30 to-transparent',
  Positive: 'from-amber-400/40 via-rose-400/20 to-transparent',
  Neutral: 'from-sky-400/30 via-slate-200/20 to-transparent',
  Negative: 'from-indigo-500/40 via-cyan-500/20 to-transparent',
};

const INTENSITY_LABELS: Record<SentimentIntensity, string> = {
  low: 'Low intensity',
  medium: 'Moderate intensity',
  high: 'High intensity',
  max: 'Maximum intensity',
};

function normalizeTopic(value: string) {
  return value.trim().toLowerCase();
}

function extractTopics(event: NostrEvent) {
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

function analyzeSentiment(text: string): SentimentLabel {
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

const GM_PATTERNS = ['gm', 'gn', 'gm gm', 'good morning', 'good night'];
const MEDIA_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.mp4', '.mov'];
const NEGATIVE_DOMAINS = ['substack.com', 'x.com', 'twitter.com'];
const GM_MESSAGE = 'gm';
const GN_MESSAGE = 'gn';

function hasMedia(content: string) {
  const lower = content.toLowerCase();
  return MEDIA_EXTENSIONS.some((ext) => lower.includes(ext));
}

function containsGreeting(content: string) {
  const lower = content.toLowerCase();
  return GM_PATTERNS.some((pattern) => lower.includes(pattern));
}

function containsLinks(content: string) {
  return /https?:\/\//.test(content);
}

function isHeavyPromo(content: string) {
  const lower = content.toLowerCase();
  return NEGATIVE_DOMAINS.some((domain) => lower.includes(domain));
}

function countEmojis(content: string) {
  const matches = content.match(/\p{Extended_Pictographic}/gu);
  return matches ? matches.length : 0;
}

function isMostlyLinks(content: string) {
  const words = content.split(/\s+/).filter(Boolean);
  const links = words.filter((word) => word.startsWith('http')).length;
  return words.length > 0 && links / words.length > 0.5;
}

function isHeavyRepost(event: NostrEvent, engagement: EngagementStats) {
  const hasOriginalContent = event.content.trim().length > 40;
  return engagement.reposts >= 3 && !hasOriginalContent;
}

function parseZapRequestAmount(description: string) {
  try {
    const parsed = JSON.parse(description) as { tags?: string[][] };
    const amountTag = parsed.tags?.find(([name]) => name === 'amount')?.[1];
    const amount = amountTag ? Number.parseInt(amountTag, 10) : 0;
    return Number.isNaN(amount) ? 0 : amount;
  } catch {
    return 0;
  }
}

function shortenNpub(npub: string) {
  return `${npub.slice(0, 12)}...${npub.slice(-4)}`;
}

function canExportNotes(notes: NostrEvent[]) {
  return notes.length > 0;
}

function resolveDisplayName(metadata?: NostrMetadata, pubkey?: string) {
  const name = metadata?.name || metadata?.display_name || metadata?.username;
  if (name) return name;
  if (!pubkey) return 'nostr user';
  const npub = nip19.npubEncode(pubkey);
  return shortenNpub(npub);
}

function getAuthorFallback(pubkey: string) {
  return shortenNpub(nip19.npubEncode(pubkey));
}

function buildExportNotes(notes: NostrEvent[], context: EngagementContext) {
  return notes
    .map((event) => {
      const engagement = computeEngagementStats(event, context);
      return { event, engagement };
    })
    .sort((a, b) => b.engagement.zaps - a.engagement.zaps);
}

function scoreNote(engagement: EngagementStats) {
  return (
    engagement.zaps * 1.5 +
    engagement.zapsCount * 25 +
    engagement.replies * 12 +
    engagement.reposts * 10 +
    engagement.reactions * 5
  );
}

function formatLocalTime(date: Date, timeZone: string) {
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

function getLocalDateKey(date: Date, timeZone: string) {
  try {
    return date.toLocaleDateString('en-CA', { timeZone });
  } catch {
    return date.toLocaleDateString('en-CA');
  }
}

function computeNextSchedule(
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

function sanitizeContent(content: string) {
  if (content.length <= 600) return content;
  return `${content.slice(0, 600)}…`;
}

function isGmGn(content: string) {
  const lower = content.toLowerCase();
  return GM_PATTERNS.some((pattern) => lower.includes(pattern));
}

function computeEngagementStats(event: NostrEvent, context: EngagementContext): EngagementStats {
  const zaps = context.zapTotals.get(event.id) ?? 0;
  const zapsCount = context.zapCounts.get(event.id) ?? 0;
  const replies = context.replyCounts.get(event.id) ?? 0;
  const reposts = context.repostCounts.get(event.id) ?? 0;
  const reactions = context.reactionCounts.get(event.id) ?? 0;

  return { zaps, zapsCount, replies, reposts, reactions };
}

function determineSentimentDecision(
  event: NostrEvent,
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

function pickCameraStyle(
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

function buildPrompt({ sentiment, topic, style, palette }: VisualPrompt) {
  const descriptors: Record<SentimentLabel, string> = {
    Euforic: 'euphoric, vibrant, and celebratory',
    Positive: 'uplifting, luminous, and hopeful',
    Neutral: 'balanced, analytical, and serene',
    Negative: 'moody, intense, and reflective',
  };

  return `A ${style.toLowerCase()} scene inspired by ${topic}, ${descriptors[sentiment]} in tone. Palette: ${palette}. Include cinematic lighting, layered depth, and a subtle sense of motion.`;
}

const Index = () => {
  useSeoMeta({
    title: 'Nostr Visual Sentiment · Live emotion-to-visual pipeline',
    description:
      'Track Nostr sentiment, trending topics, and camera styles to generate AI-ready visual prompts and publish them back to the network.',
  });

  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { toast } = useToast();
  const { mutateAsync: uploadFile, isPending: isUploading } = useUploadFile();
  const { mutateAsync: publishEvent, isPending: isPublishing } = useNostrPublish();

  const [windowSize, setWindowSize] = useState<number>(160);
  const [focusTopic, setFocusTopic] = useLocalStorage('visual:focus-topic', '');
  const [styleBias, setStyleBias] = useLocalStorage('visual:style-bias', 45);
  const [styleOverride, setStyleOverride] = useLocalStorage<CameraStyle | 'auto'>(
    'visual:style-override',
    'auto'
  );
  const [promptNotes, setPromptNotes] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [imageTags, setImageTags] = useState<string[][]>([]);
  const [isSubmittingVote, setIsSubmittingVote] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [timeZone, setTimeZone] = useLocalStorage(
    'visual:timezone',
    Intl.DateTimeFormat().resolvedOptions().timeZone
  );
  const [gmTime, setGmTime] = useLocalStorage('visual:gm-time', '07:30');
  const [gnTime, setGnTime] = useLocalStorage('visual:gn-time', '22:30');
  const [scheduledType, setScheduledType] = useLocalStorage<ScheduledPostType>(
    'visual:schedule-type',
    'GM'
  );
  const [isSchedulingActive, setIsSchedulingActive] = useLocalStorage(
    'visual:schedule-active',
    false
  );
  const [nextRun, setNextRun] = useState<string>('');
  const [lastScheduleToast, setLastScheduleToast] = useState<number>(0);

  const { data, isLoading, isFetching, refetch } = useQuery<EventBundle>({
    queryKey: ['nostr-visual-feed', windowSize, user?.pubkey],
    queryFn: async () => {
      let source: SentimentSource = 'global';
      let notes = await nostr.query([{ kinds: [1], limit: windowSize }]);

      if (user) {
        const follows = await nostr.query([
          { kinds: [3], authors: [user.pubkey], limit: 1 },
        ]);
        const followList = follows
          .flatMap((event) => event.tags)
          .filter(([name]) => name === 'p')
          .map(([, pubkey]) => pubkey);

        if (followList.length > 0) {
          notes = await nostr.query([
            { kinds: [1], authors: followList, limit: windowSize },
          ]);
          source = 'follows';
        }
      }

      const noteIds = notes.map((event) => event.id);

      const engagementEvents = noteIds.length
        ? await nostr.query([
            { kinds: [9735], '#e': noteIds, limit: 400 },
            { kinds: [6, 16], '#e': noteIds, limit: 400 },
            { kinds: [7], '#e': noteIds, limit: 400 },
            { kinds: [1], '#e': noteIds, limit: 400 },
          ])
        : [];

      const context: EngagementContext = {
        zapTotals: new Map(),
        zapCounts: new Map(),
        replyCounts: new Map(),
        repostCounts: new Map(),
        reactionCounts: new Map(),
      };

      engagementEvents.forEach((event) => {
        const relatedId = event.tags.find(([name]) => name === 'e')?.[1];
        if (!relatedId) return;

        if (event.kind === 9735) {
          const amountTag = event.tags.find(([name]) => name === 'amount')?.[1];
          const descriptionTag = event.tags.find(([name]) => name === 'description')?.[1];
          const amount = amountTag
            ? Number.parseInt(amountTag, 10) / 1000
            : descriptionTag
            ? parseZapRequestAmount(descriptionTag) / 1000
            : 0;
          context.zapTotals.set(
            relatedId,
            (context.zapTotals.get(relatedId) ?? 0) + (Number.isNaN(amount) ? 0 : amount)
          );
          context.zapCounts.set(relatedId, (context.zapCounts.get(relatedId) ?? 0) + 1);
        }

        if (event.kind === 6 || event.kind === 16) {
          context.repostCounts.set(relatedId, (context.repostCounts.get(relatedId) ?? 0) + 1);
        }

        if (event.kind === 7) {
          context.reactionCounts.set(
            relatedId,
            (context.reactionCounts.get(relatedId) ?? 0) + 1
          );
        }

        if (event.kind === 1) {
          context.replyCounts.set(relatedId, (context.replyCounts.get(relatedId) ?? 0) + 1);
        }
      });

      const voteEvents = await nostr.query([
        { kinds: [1], '#t': ['style-vote'], limit: 200 },
      ]);

      return { notes, votes: voteEvents, source, context };
    },
    staleTime: 12000,
    refetchInterval: 22000,
  });

  const sortedNotes = useMemo(() => {
    return (data?.notes ?? []).sort((a, b) => b.created_at - a.created_at);
  }, [data?.notes]);

  const analysis = useMemo(() => {
    const notes = sortedNotes.filter((event) => event.content.trim().length > 0);
    const context = data?.context ?? {
      zapTotals: new Map(),
      zapCounts: new Map(),
      replyCounts: new Map(),
      repostCounts: new Map(),
      reactionCounts: new Map(),
    };

    const decisions = notes.map((event) => determineSentimentDecision(event, context));

    const engagementSummary = decisions.reduce<EngagementStats>(
      (acc, decision) => ({
        zaps: acc.zaps + decision.engagement.zaps,
        zapsCount: acc.zapsCount + decision.engagement.zapsCount,
        replies: acc.replies + decision.engagement.replies,
        reposts: acc.reposts + decision.engagement.reposts,
        reactions: acc.reactions + decision.engagement.reactions,
      }),
      { zaps: 0, zapsCount: 0, replies: 0, reposts: 0, reactions: 0 }
    );

    const counts: Record<SentimentLabel, number> = {
      Euforic: 0,
      Positive: 0,
      Neutral: 0,
      Negative: 0,
    };

    decisions.forEach((item) => {
      counts[item.label] += 1;
    });

    const leadingSentiment: SentimentLabel =
      counts.Euforic > 0
        ? 'Euforic'
        : counts.Positive >= counts.Negative && counts.Positive >= counts.Neutral
        ? 'Positive'
        : counts.Negative >= counts.Neutral
        ? 'Negative'
        : 'Neutral';

    const totalScore =
      counts.Euforic * 2 + counts.Positive - counts.Negative - counts.Neutral * 0.2;
    const averageScore = totalScore / Math.max(1, decisions.length);

    const topicCounter = new Map<string, number>();
    notes.forEach((event) => {
      extractTopics(event).forEach((topic) => {
        topicCounter.set(topic, (topicCounter.get(topic) ?? 0) + 1);
      });
    });

    const trendingTopics = Array.from(topicCounter.entries())
      .map(([topic, count]) => ({ topic, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 6);

    const primaryTopic = focusTopic.trim().length
      ? focusTopic.trim()
      : trendingTopics[0]?.topic || 'community';

    const style = pickCameraStyle(leadingSentiment, primaryTopic, styleBias, styleOverride);
    const palette = SENTIMENT_PALETTES[leadingSentiment];

    const highlightCount = decisions.filter((decision) => decision.isHighlight).length;
    const highlightSample = decisions.find((decision) => decision.isHighlight)?.engagement;

    return {
      notes,
      decisions,
      leadingSentiment,
      averageScore,
      counts,
      trendingTopics,
      primaryTopic,
      style,
      palette,
      highlightCount,
      highlightSample,
      engagementSummary,
      source: data?.source ?? 'global',
      context,
    };
  }, [sortedNotes, focusTopic, styleBias, styleOverride, data?.source, data?.context]);

  const voteStats = useMemo(() => {
    const voteCounts = new Map<CameraStyle, number>();

    CAMERA_STYLES.forEach((style) => {
      voteCounts.set(style, 0);
    });

    (data?.votes ?? []).forEach((event) => {
      const styleTag = event.tags
        .filter(([name]) => name === 't')
        .map(([, value]) => value)
        .find((value) => CAMERA_STYLES.map((item) => item.toLowerCase()).includes(value));

      if (styleTag) {
        const normalized = styleTag.toLowerCase();
        const style = CAMERA_STYLES.find(
          (item) => item.toLowerCase() === normalized
        );
        if (style) {
          voteCounts.set(style, (voteCounts.get(style) ?? 0) + 1);
        }
      }
    });

    const ordered = Array.from(voteCounts.entries()).sort((a, b) => b[1] - a[1]);

    return ordered.map(([style, count]) => ({ style, count }));
  }, [data?.votes]);

  const prompt = useMemo(() => {
    const sentiment = analysis.leadingSentiment;
    const topic = analysis.primaryTopic;
    const style = analysis.style;
    const palette = analysis.palette;
    const basePrompt = buildPrompt({ sentiment, topic, style, palette });
    const intensityHint =
      sentiment === 'Euforic'
        ? 'Elevate with bold glow, cinematic bloom, and celebratory energy.'
        : sentiment === 'Positive'
        ? 'Use warm light, soft gradients, and uplifting motion.'
        : sentiment === 'Negative'
        ? 'Emphasize contrast, desaturation, and fractured textures.'
        : 'Keep it balanced with clean lines and documentary calm.';

    if (!promptNotes.trim()) {
      return `${basePrompt} ${intensityHint}`;
    }

    return `${basePrompt} ${intensityHint} ${promptNotes.trim()}`;
  }, [analysis, promptNotes]);

  const handleUpload = async (file: File) => {
    try {
      const tags = await uploadFile(file);
      const urlTag = tags.find(([name]) => name === 'url' || name === 'r');
      const url = urlTag?.[1] ?? tags[0]?.[1];

      if (!url) {
        throw new Error('Unable to read upload URL from tags.');
      }

      setImageUrl(url);
      setImageTags(tags);
      toast({ title: 'Upload complete', description: 'Image stored on Blossom.' });
    } catch (error) {
      toast({
        title: 'Upload failed',
        description: error instanceof Error ? error.message : 'Upload failed.',
      });
    }
  };

  const handlePublish = useCallback(async () => {
    if (!user) {
      toast({
        title: 'Login required',
        description: 'Connect a Nostr account to publish visuals.',
      });
      return;
    }

    if (!imageUrl) {
      toast({
        title: 'Add an image',
        description: 'Upload or paste an image URL before publishing.',
      });
      return;
    }

    try {
      const tags: string[][] = [
        ['t', 'visual-sentiment'],
        ['t', analysis.leadingSentiment.toLowerCase()],
        ['t', analysis.primaryTopic.toLowerCase()],
        ['t', analysis.style.toLowerCase()],
        ['alt', 'Visual generated from sentiment and trending topics.'],
        ...imageTags,
      ];

      const message = scheduledType === 'GN' ? GN_MESSAGE : GM_MESSAGE;
      const content = `${message}\n\n${imageUrl}`;

      await publishEvent({
        kind: 1,
        content,
        tags,
      });

      toast({
        title: 'Visual published',
        description: 'Your generated visual is now live on Nostr.',
      });
    } catch (error) {
      toast({
        title: 'Publish failed',
        description: error instanceof Error ? error.message : 'Publish failed.',
      });
    }
  }, [analysis.leadingSentiment, analysis.primaryTopic, analysis.style, imageTags, imageUrl, publishEvent, scheduledType, toast, user]);

  const handleVote = async (style: CameraStyle) => {
    if (!user) {
      toast({
        title: 'Login required',
        description: 'Connect a Nostr account to vote on styles.',
      });
      return;
    }

    try {
      setIsSubmittingVote(true);
      await publishEvent({
        kind: 1,
        content: `Vote for ${style} style`,
        tags: [
          ['t', 'style-vote'],
          ['t', style.toLowerCase()],
          ['t', 'visual-sentiment'],
        ],
      });

      toast({
        title: 'Vote submitted',
        description: `Thanks for supporting ${style}.`,
      });
    } catch (error) {
      toast({
        title: 'Vote failed',
        description: error instanceof Error ? error.message : 'Vote failed.',
      });
    } finally {
      setIsSubmittingVote(false);
    }
  };

  useEffect(() => {
    const { nextRun: next, nextRunLocal } = computeNextSchedule(
      timeZone,
      gmTime,
      gnTime,
      scheduledType
    );
    setNextRun(`${nextRunLocal} ${timeZone}`);
  }, [timeZone, gmTime, gnTime, scheduledType]);

  useEffect(() => {
    if (!isSchedulingActive) return;
    if (!user) return;

    const timer = setInterval(() => {
      const { nextRun } = computeNextSchedule(timeZone, gmTime, gnTime, scheduledType);
      const now = new Date();
      const diff = nextRun.getTime() - now.getTime();

      if (diff <= 60000 && Date.now() - lastScheduleToast > 120000) {
        toast({
          title: 'Schedule armed',
          description: `Auto-post will trigger around ${formatLocalTime(nextRun, timeZone)}.`,
        });
        setLastScheduleToast(Date.now());
      }
    }, 30000);

    return () => clearInterval(timer);
  }, [isSchedulingActive, user, timeZone, gmTime, gnTime, scheduledType, lastScheduleToast, toast]);

  useEffect(() => {
    if (!isSchedulingActive) return;
    if (!user) return;
    if (!imageUrl) return;

    const timer = setInterval(() => {
      const { nextRun } = computeNextSchedule(timeZone, gmTime, gnTime, scheduledType);
      const now = new Date();
      const diff = nextRun.getTime() - now.getTime();

      if (diff > 0 || diff < -60000) return;

      const todayKey = getLocalDateKey(now, timeZone);
      const lastKey = localStorage.getItem('visual:last-schedule-post');
      if (lastKey === `${todayKey}-${scheduledType}`) return;

      handlePublish();
      localStorage.setItem('visual:last-schedule-post', `${todayKey}-${scheduledType}`);
    }, 20000);

    return () => clearInterval(timer);
  }, [isSchedulingActive, user, imageUrl, timeZone, gmTime, gnTime, scheduledType, handlePublish]);

  const handleExport = () => {
    if (isExporting) return;
    if (!canExportNotes(analysis.notes)) {
      toast({
        title: 'No notes available',
        description: 'Wait for the relay sync to gather notes before exporting.',
      });
      return;
    }

    setIsExporting(true);

    const notes = analysis.notes;
    const context = data?.context ?? {
      zapTotals: new Map(),
      zapCounts: new Map(),
      replyCounts: new Map(),
      repostCounts: new Map(),
      reactionCounts: new Map(),
    };

    const rankedNotes = buildExportNotes(notes, context)
      .map((item) => ({
        ...item,
        score: scoreNote(item.engagement),
      }))
      .sort((a, b) => b.score - a.score);

    const limitedNotes = rankedNotes.slice(0, 90);
    const exportedNotes: ExportedNote[] = limitedNotes.map(({ event, engagement }) => ({
      content: sanitizeContent(event.content),
      created_at: event.created_at,
      zaps: engagement.zaps,
      reposts: engagement.reposts,
      replies: engagement.replies,
      emojis: countEmojis(event.content),
    }));

    const myPubkey = user ? nip19.npubEncode(user.pubkey) : '';
    const myLastGmGn = user
      ? rankedNotes
          .filter(({ event }) => event.pubkey === user.pubkey && isGmGn(event.content))
          .sort((a, b) => b.event.created_at - a.event.created_at)[0]
      : null;

    const payload: ExportPayload = {
      exportedAt: new Date().toISOString(),
      myPubkey,
      myLastGmGn: myLastGmGn
        ? {
            id: myLastGmGn.event.id,
            created_at: myLastGmGn.event.created_at,
            content: sanitizeContent(myLastGmGn.event.content),
            zaps: myLastGmGn.engagement.zaps,
            reposts: myLastGmGn.engagement.reposts,
            repliesCount: myLastGmGn.engagement.replies,
          }
        : null,
      notes: exportedNotes,
      summaryStats: {
        totalZapsAcrossNotes: exportedNotes.reduce((sum, note) => sum + note.zaps, 0),
        euforicNotesCount: analysis.decisions.filter((decision) => decision.label === 'Euforic')
          .length,
        highestZaps: exportedNotes[0]?.zaps ?? 0,
        notesIncluded: exportedNotes.length,
      },
    };

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `gm-gn-context-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);

    toast({
      title: 'JSON exported',
      description: 'Ready for your local model.',
    });

    setIsExporting(false);
  };

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="relative isolate overflow-hidden border-b border-border/50">
        <div className="absolute inset-0">
          <div className="absolute -top-40 left-[-20%] h-80 w-80 rounded-full bg-primary/20 blur-[120px]" />
          <div className="absolute top-10 right-[-10%] h-96 w-96 rounded-full bg-accent/20 blur-[140px]" />
          <div className="absolute inset-x-0 bottom-0 h-48 bg-gradient-to-t from-background via-background/80 to-transparent" />
        </div>
        <div className="relative mx-auto flex w-full max-w-6xl flex-col gap-10 px-6 py-10 md:px-10">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary shadow-lg">
                <span className="text-2xl">✦</span>
              </div>
              <div>
                <p className="text-sm uppercase tracking-[0.3em] text-muted-foreground">Nostr Lab</p>
                <h1 className="text-3xl font-semibold md:text-4xl">Visual Sentiment Engine</h1>
              </div>
            </div>
            <div className="flex items-center gap-4">
              <Badge className="border border-emerald-500/30 bg-emerald-500/10 text-emerald-600">
                {analysis.source === 'follows' ? 'Following sentiment' : 'Global sentiment'}
              </Badge>
              <LoginArea className="max-w-60" />
            </div>
          </div>

          <div className="grid gap-8 lg:grid-cols-[1.1fr_0.9fr]">
            <div className="space-y-6">
              <p className="text-sm uppercase tracking-[0.3em] text-muted-foreground">Signal to vision</p>
              <h2 className="text-4xl font-semibold leading-tight md:text-5xl">
                Transform Nostr sentiment into cinematic visuals, then ship them back
                to the network.
              </h2>
              <p className="text-lg text-muted-foreground">
                This live system listens to Nostr, analyzes tone and trends, maps them
                to camera styles, and crafts AI-ready prompts for image generation.
              </p>
              <div className="flex flex-wrap gap-3">
                <Button onClick={() => refetch()} disabled={isFetching}>
                  {isFetching ? 'Syncing relays…' : 'Refresh signal'}
                </Button>
                <Button variant="outline" onClick={() => setFocusTopic('')}>
                  Clear topic focus
                </Button>
                <Button variant="secondary" onClick={handleExport} disabled={isExporting}>
                  {isExporting ? 'Exporting…' : 'Export JSON for Local LLM'}
                </Button>
              </div>

              <div className="flex flex-wrap gap-4 text-sm text-muted-foreground">
                <span>Window: {windowSize} events</span>
                <span>Sentiment score: {analysis.averageScore.toFixed(2)}</span>
                <span>Topic focus: {analysis.primaryTopic}</span>
                <span>Signal source: {analysis.source === 'follows' ? 'Follows' : 'Global'}</span>
              </div>
              <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
                <span>⚡ {analysis.engagementSummary.zaps.toLocaleString()} sats</span>
                <span>⚡ {analysis.engagementSummary.zapsCount} zaps</span>
                <span>💬 {analysis.engagementSummary.replies}</span>
                <span>🔁 {analysis.engagementSummary.reposts}</span>
                <span>✨ {analysis.engagementSummary.reactions}</span>
              </div>
              <div className="space-y-3">
                <div className="flex items-center justify-between text-xs uppercase tracking-[0.3em] text-muted-foreground">
                  <span>Event window size</span>
                  <span>{windowSize}</span>
                </div>
                <Slider
                  value={[windowSize]}
                  min={40}
                  max={320}
                  step={20}
                  onValueChange={(value) => setWindowSize(value[0] ?? 160)}
                />
              </div>
            </div>

            <Card className="relative overflow-hidden border-border/60 bg-card/60 shadow-xl">
              <div
                className={cn(
                  'absolute inset-0 bg-gradient-to-br opacity-40',
                  SENTIMENT_GLOWS[analysis.leadingSentiment]
                )}
              />
              <CardHeader className="relative">
                <CardDescription>Current synthesis</CardDescription>
                <CardTitle className="text-3xl">{analysis.leadingSentiment}</CardTitle>
              </CardHeader>
              <CardContent className="relative space-y-4">
                <div className="flex flex-wrap gap-2">
                  <Badge className={cn('border', SENTIMENT_BADGE_CLASSES[analysis.leadingSentiment])}>
                    {analysis.leadingSentiment} sentiment
                  </Badge>
                  <Badge variant="outline">{analysis.primaryTopic}</Badge>
                  <Badge variant="secondary">{analysis.style} style</Badge>
                </div>
                <p className="text-sm text-muted-foreground">{analysis.palette}</p>
                <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
                  <Badge variant="outline">
                    Highlights: {analysis.highlightCount}
                  </Badge>
                  {analysis.highlightSample ? (
                    <Badge variant="outline">
                      Lead zap: {analysis.highlightSample.zaps.toLocaleString()} sats
                    </Badge>
                  ) : null}
                  <Badge variant="outline">
                    Zap threshold: {EUFORIC_ZAP_THRESHOLD.toLocaleString()} sats
                  </Badge>
                    <Badge variant="outline">
                  {INTENSITY_LABELS[
                    analysis.leadingSentiment === 'Euforic'
                      ? 'max'
                      : analysis.leadingSentiment === 'Positive'
                      ? 'high'
                      : analysis.leadingSentiment === 'Negative'
                      ? 'low'
                      : 'medium'
                  ]}
                </Badge>
                </div>
                <div className="rounded-2xl border border-border/60 bg-background/70 p-4">
                  <p className="text-xs uppercase tracking-[0.3em] text-muted-foreground">
                    AI prompt preview
                  </p>
                  <p className="mt-3 text-sm leading-relaxed text-foreground/90">{prompt}</p>
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl space-y-16 px-6 py-16 md:px-10">
        <section className="grid gap-6 lg:grid-cols-3">
          <Card className="border-border/60">
            <CardHeader>
              <CardTitle>Sentiment pulse</CardTitle>
              <CardDescription>Live emotional cadence from Nostr posts</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {(['Euforic', 'Positive', 'Neutral', 'Negative'] as SentimentLabel[]).map((label) => (
                <div key={label} className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">{label}</span>
                  <span className="text-lg font-semibold">{analysis.counts[label]}</span>
                </div>
              ))}
              <div className="rounded-2xl border border-border/60 bg-muted/40 p-4 text-sm text-muted-foreground">
                Engagement-weighted sentiment blends zaps, replies, reposts, and reactions.
              </div>
            </CardContent>
          </Card>

          <Card className="border-border/60">
            <CardHeader>
              <CardTitle>Trending topics</CardTitle>
              <CardDescription>Sliding window of dominant tags & hashtags</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {analysis.trendingTopics.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-border/60 p-6 text-sm text-muted-foreground">
                  No topics yet. Wait for relay sync or raise the window size.
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {analysis.trendingTopics.map((topic) => (
                    <Button
                      key={topic.topic}
                      variant={analysis.primaryTopic === topic.topic ? 'default' : 'outline'}
                      size="sm"
                      onClick={() => setFocusTopic(topic.topic)}
                    >
                      {topic.topic} · {topic.count}
                    </Button>
                  ))}
                </div>
              )}
              <Input
                value={focusTopic}
                onChange={(event) => setFocusTopic(event.target.value)}
                placeholder="Focus topic override (e.g., art, climate)"
              />
            </CardContent>
          </Card>

          <Card className="border-border/60">
            <CardHeader>
              <CardTitle>Decision matrix</CardTitle>
              <CardDescription>Sentiment-to-style rules</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {DECISION_MATRIX.map((rule) => (
                <div
                  key={`${rule.sentiment}-${rule.topic}`}
                  className="flex items-center justify-between text-sm"
                >
                  <span className="text-muted-foreground">
                    {rule.sentiment} · {rule.topic}
                  </span>
                  <Badge variant="secondary">{rule.style}</Badge>
                </div>
              ))}
              <div className="rounded-2xl border border-border/60 bg-muted/40 p-3 text-xs text-muted-foreground">
                Add new mappings by publishing tagged votes or refining the logic.
              </div>
            </CardContent>
          </Card>
        </section>

        <section className="grid gap-6 lg:grid-cols-[1.1fr_0.9fr]">
          <Card className="border-border/60">
            <CardHeader>
              <CardTitle>Camera style selector</CardTitle>
              <CardDescription>Balance decision matrix vs sentiment influence</CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="space-y-3">
                <div className="flex items-center justify-between text-sm text-muted-foreground">
                  <span>Trend weight</span>
                  <span>{100 - styleBias}%</span>
                </div>
                <Slider
                  value={[styleBias]}
                  min={0}
                  max={100}
                  step={5}
                  onValueChange={(value) => setStyleBias(value[0] ?? 50)}
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm text-muted-foreground">Style override</label>
                <Select
                  value={styleOverride}
                  onValueChange={(value) =>
                    setStyleOverride(value as CameraStyle | 'auto')
                  }
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Auto" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">Auto</SelectItem>
                    {CAMERA_STYLES.map((style) => (
                      <SelectItem key={style} value={style}>
                        {style}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="rounded-2xl border border-border/60 bg-background/70 p-4">
                <p className="text-xs uppercase tracking-[0.3em] text-muted-foreground">
                  Output style
                </p>
                <p className="mt-2 text-2xl font-semibold">{analysis.style}</p>
                <p className="text-sm text-muted-foreground">{analysis.primaryTopic}</p>
              </div>
            </CardContent>
          </Card>

          <Card className="border-border/60">
            <CardHeader>
              <CardTitle>Top ranked posts</CardTitle>
              <CardDescription>
                {analysis.notes.length} notes scored by engagement (zaps dominate)
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {isLoading ? (
                <div className="space-y-3">
                  {[...Array(4)].map((_, index) => (
                    <div key={index} className="h-20 animate-pulse rounded-2xl bg-muted/50" />
                  ))}
                </div>
              ) : (
                <div className="space-y-4">
                  {buildExportNotes(analysis.notes, analysis.context)
                    .map((item) => ({
                      ...item,
                      score: scoreNote(item.engagement),
                    }))
                    .sort((a, b) => b.score - a.score)
                    .slice(0, 5)
                    .map(({ event, engagement }) => {
                      const decision = determineSentimentDecision(event, analysis.context);
                      const topics = extractTopics(event);
                      return (
                        <div
                          key={event.id}
                          className={cn(
                            "rounded-2xl border border-border/60 bg-background/70 p-4",
                            decision.isHighlight && "shadow-lg shadow-fuchsia-500/10"
                          )}
                        >
                          <AuthorLine pubkey={event.pubkey} />
                          <div className="flex flex-wrap items-center gap-2 pb-2">
                            <Badge className={cn('border', SENTIMENT_BADGE_CLASSES[decision.label])}>
                              {decision.label}
                            </Badge>
                            {decision.isHighlight ? (
                              <Badge variant="secondary">Highlighted</Badge>
                            ) : null}
                            {topics.slice(0, 3).map((topic) => (
                              <Badge key={topic} variant="outline">
                                {topic}
                              </Badge>
                            ))}
                          </div>
                          <div className="mb-2 flex flex-wrap gap-2 text-xs text-muted-foreground">
                            <span>⚡ {engagement.zaps.toLocaleString()} sats</span>
                            <span>⚡ {engagement.zapsCount} zaps</span>
                            <span>💬 {engagement.replies}</span>
                            <span>🔁 {engagement.reposts}</span>
                            <span>✨ {engagement.reactions}</span>
                          </div>
                          <NoteContent event={event} className="text-sm text-foreground/90" />
                        </div>
                      );
                    })}
                </div>
              )}
            </CardContent>
          </Card>
        </section>

        <section className="grid gap-6 lg:grid-cols-[1.2fr_0.8fr]">
          <Card className="border-border/60">
            <CardHeader>
              <CardTitle>AI image generation workspace</CardTitle>
              <CardDescription>
                Craft prompts, upload generated visuals, and publish to Nostr.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="rounded-2xl border border-border/60 bg-muted/30 p-4 text-sm text-muted-foreground">
                AI image generation APIs are not configured in this client. Use the
                prompt below with your preferred tool, then upload the resulting image
                for decentralized sharing.
              </div>
              <div className="space-y-2">
                <label className="text-sm text-muted-foreground">Prompt notes</label>
                <Textarea
                  value={promptNotes}
                  onChange={(event) => setPromptNotes(event.target.value)}
                  placeholder="Add shot notes, camera gear, or lighting cues"
                />
              </div>
              <div className="rounded-2xl border border-border/60 bg-background/70 p-4">
                <p className="text-xs uppercase tracking-[0.3em] text-muted-foreground">
                  Generated prompt
                </p>
                <p className="mt-3 text-sm text-foreground/90">{prompt}</p>
              </div>
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <label className="text-sm text-muted-foreground">Upload generated image</label>
                  <Input
                    type="file"
                    accept="image/*"
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      if (file) {
                        handleUpload(file);
                      }
                    }}
                  />
                  <p className="text-xs text-muted-foreground">
                    Stored via Blossom and tagged for Nostr sharing.
                  </p>
                </div>
                <div className="space-y-2">
                  <label className="text-sm text-muted-foreground">Or paste image URL</label>
                  <Input
                    value={imageUrl}
                    onChange={(event) => setImageUrl(event.target.value)}
                    placeholder="https://"
                  />
                </div>
              </div>
              <div className="rounded-2xl border border-border/60 bg-muted/20 p-4">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-medium">Auto-post schedule</p>
                    <p className="text-xs text-muted-foreground">
                      Schedule GM/GN to post from this tab while the app is open.
                    </p>
                  </div>
                  <Button
                    variant={isSchedulingActive ? 'default' : 'outline'}
                    onClick={() => setIsSchedulingActive((prev) => !prev)}
                  >
                    {isSchedulingActive ? 'Active' : 'Inactive'}
                  </Button>
                </div>
                <div className="mt-4 grid gap-3 md:grid-cols-2">
                  <div className="space-y-2">
                    <label className="text-sm text-muted-foreground">Timezone</label>
                    <Input
                      value={timeZone}
                      onChange={(event) => setTimeZone(event.target.value)}
                      placeholder="America/New_York"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm text-muted-foreground">Post type</label>
                    <Select
                      value={scheduledType}
                      onValueChange={(value) => setScheduledType(value as ScheduledPostType)}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="GM" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="GM">GM</SelectItem>
                        <SelectItem value="GN">GN</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm text-muted-foreground">GM time</label>
                    <Input type="time" value={gmTime} onChange={(event) => setGmTime(event.target.value)} />
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm text-muted-foreground">GN time</label>
                    <Input type="time" value={gnTime} onChange={(event) => setGnTime(event.target.value)} />
                  </div>
                </div>
                <div className="mt-3 text-xs text-muted-foreground">
                  Next run: {nextRun || 'Calculating…'} · Posts "{scheduledType}"
                </div>
              </div>
            </CardContent>
            <CardFooter className="flex flex-col items-start gap-3 md:flex-row md:items-center md:justify-between">
              <div className="text-sm text-muted-foreground">
                {imageUrl ? 'Ready to publish.' : 'Upload an image to activate publishing.'}
              </div>
              <Button onClick={handlePublish} disabled={isUploading || isPublishing}>
                {isPublishing ? 'Publishing…' : 'Publish visual to Nostr'}
              </Button>
            </CardFooter>
          </Card>

          <Card className="border-border/60">
            <CardHeader>
              <CardTitle>Community feedback</CardTitle>
              <CardDescription>Vote on camera styles to tune the matrix</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex flex-wrap gap-2">
                {CAMERA_STYLES.map((style) => (
                  <Button
                    key={style}
                    variant="outline"
                    onClick={() => handleVote(style)}
                    disabled={isSubmittingVote}
                  >
                    Vote {style}
                  </Button>
                ))}
              </div>
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">Live vote tally</p>
                {voteStats.map((entry) => (
                  <div key={entry.style} className="flex items-center justify-between text-sm">
                    <span>{entry.style}</span>
                    <span className="font-semibold">{entry.count}</span>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </section>

        <section className="grid gap-6 lg:grid-cols-3">
          <Card className="border-border/60">
            <CardHeader>
              <CardTitle>Pipeline status</CardTitle>
              <CardDescription>Operational checklist for production</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm text-muted-foreground">
              <p>✓ Nostr event listener (kind 1)</p>
              <p>✓ Sentiment analysis + trend extraction</p>
              <p>✓ Decision matrix + style control</p>
              <p>✓ Prompt composer + Nostr publishing</p>
            </CardContent>
          </Card>
          <Card className="border-border/60">
            <CardHeader>
              <CardTitle>Decentralized storage</CardTitle>
              <CardDescription>Image persistence and sharing</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm text-muted-foreground">
              <p>• Blossom uploader integrated</p>
              <p>• IPFS/Filecoin support can be added via backend</p>
              <p>• Nostr event tags include sentiment + style</p>
            </CardContent>
          </Card>
          <Card className="border-border/60">
            <CardHeader>
              <CardTitle>Scaling roadmap</CardTitle>
              <CardDescription>Next phases & infrastructure</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm text-muted-foreground">
              <p>• Add GPU-backed inference worker</p>
              <p>• Integrate trend forecasting + caching</p>
              <p>• Expand camera styles and prompt packs</p>
            </CardContent>
          </Card>
        </section>
      </main>

      <footer className="border-t border-border/50 bg-muted/30 py-8">
        <div className="mx-auto flex w-full max-w-6xl flex-col items-center justify-between gap-3 px-6 text-sm text-muted-foreground md:flex-row md:px-10">
          <p>Built for the Nostr visual storytelling community.</p>
          <a
            href="https://shakespeare.diy"
            target="_blank"
            rel="noreferrer"
            className="font-medium text-foreground/80 transition hover:text-foreground"
          >
            Vibed with Shakespeare
          </a>
        </div>
      </footer>
    </div>
  );
};

function AuthorLine({ pubkey }: { pubkey: string }) {
  const author = useAuthor(pubkey);
  const metadata = author.data?.metadata;
  const displayName = resolveDisplayName(metadata, pubkey);
  const fallback = getAuthorFallback(pubkey);
  const avatarUrl = metadata?.picture;

  return (
    <div className="mb-3 flex items-center gap-3">
      <Avatar className="h-9 w-9">
        {avatarUrl ? <AvatarImage src={avatarUrl} alt={displayName} /> : null}
        <AvatarFallback className="text-xs">◎</AvatarFallback>
      </Avatar>
      <div className="text-sm">
        <div className="font-medium text-foreground">{displayName}</div>
        <div className="text-xs text-muted-foreground">{fallback}</div>
      </div>
    </div>
  );
}

export default Index;
