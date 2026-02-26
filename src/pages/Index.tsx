import { useMemo, useState } from 'react';
import { useSeoMeta } from '@unhead/react';
import { useQuery } from '@tanstack/react-query';
import { type NostrEvent } from '@nostrify/nostrify';
import { useNostr } from '@nostrify/react';
import { LoginArea } from '@/components/auth/LoginArea';
import { NoteContent } from '@/components/NoteContent';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { Textarea } from '@/components/ui/textarea';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useLocalStorage } from '@/hooks/useLocalStorage';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { useUploadFile } from '@/hooks/useUploadFile';
import { useToast } from '@/hooks/useToast';
import { cn } from '@/lib/utils';

type SentimentLabel = 'Positive' | 'Neutral' | 'Negative';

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

type VisualPrompt = {
  sentiment: SentimentLabel;
  topic: string;
  style: CameraStyle;
  palette: string;
};

type SentimentSource = 'global' | 'follows';

type EventBundle = {
  notes: NostrEvent[];
  votes: NostrEvent[];
  source: SentimentSource;
};

const SENTIMENT_WORDS: Record<SentimentLabel, string[]> = {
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

const SENTIMENT_PALETTES: Record<SentimentLabel, string> = {
  Positive: 'Radiant amber, coral, and golden highlights with soft lavender haze',
  Neutral: 'Balanced silver, muted teal, and warm ivory gradients',
  Negative: 'Deep indigo, graphite, and cool cyan shadows with crimson accents',
};

const DECISION_MATRIX: DecisionRule[] = [
  { sentiment: 'Positive', topic: 'art', style: 'Painting' },
  { sentiment: 'Negative', topic: 'climate change', style: 'Abstract' },
  { sentiment: 'Neutral', topic: 'technology', style: 'Realistic' },
  { sentiment: 'Positive', topic: 'music', style: 'Cartoon' },
  { sentiment: 'Negative', topic: 'politics', style: 'Photorealistic' },
  { sentiment: 'Neutral', topic: 'science', style: '3D' },
];

const SENTIMENT_STYLES: Record<SentimentLabel, CameraStyle> = {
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

const SENTIMENT_BADGE_CLASSES: Record<SentimentLabel, string> = {
  Positive: 'bg-emerald-500/15 text-emerald-600 border-emerald-500/30',
  Neutral: 'bg-slate-500/10 text-slate-600 border-slate-500/20',
  Negative: 'bg-rose-500/15 text-rose-600 border-rose-500/30',
};

const SENTIMENT_GLOWS: Record<SentimentLabel, string> = {
  Positive: 'from-amber-400/40 via-rose-400/20 to-transparent',
  Neutral: 'from-sky-400/30 via-slate-200/20 to-transparent',
  Negative: 'from-indigo-500/40 via-cyan-500/20 to-transparent',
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

function analyzeSentiment(text: string): SentimentResult {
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
  const confidence = Math.min(0.95, Math.max(0.45, Math.abs(score) / total + 0.35));

  if (score > 1) {
    return { label: 'Positive', score, confidence };
  }
  if (score < -1) {
    return { label: 'Negative', score, confidence };
  }

  return { label: 'Neutral', score, confidence };
}

function pickCameraStyle(
  sentiment: SentimentLabel,
  topic: string,
  bias: number,
  override: CameraStyle | 'auto'
): CameraStyle {
  if (override !== 'auto') return override;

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

  const { data, isLoading, isFetching, refetch } = useQuery<EventBundle>({
    queryKey: ['nostr-visual-feed', windowSize, user?.pubkey],
    queryFn: async () => {
      const baseFilters = [{ kinds: [1], limit: windowSize }];
      let source: SentimentSource = 'global';
      let notes = await nostr.query(baseFilters);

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

      const voteEvents = await nostr.query([
        { kinds: [1], '#t': ['style-vote'], limit: 200 },
      ]);

      return { notes, votes: voteEvents, source };
    },
    staleTime: 12000,
    refetchInterval: 22000,
  });

  const sortedNotes = useMemo(() => {
    return (data?.notes ?? []).sort((a, b) => b.created_at - a.created_at);
  }, [data?.notes]);

  const analysis = useMemo(() => {
    const notes = sortedNotes.filter((event) => event.content.trim().length > 0);
    const sentimentResults = notes.map((event) => analyzeSentiment(event.content));
    const totalScore = sentimentResults.reduce((sum, item) => sum + item.score, 0);
    const averageScore = totalScore / Math.max(1, sentimentResults.length);

    const counts: Record<SentimentLabel, number> = {
      Positive: 0,
      Neutral: 0,
      Negative: 0,
    };

    sentimentResults.forEach((item) => {
      counts[item.label] += 1;
    });

    const leadingSentiment: SentimentLabel =
      counts.Positive >= counts.Negative && counts.Positive >= counts.Neutral
        ? 'Positive'
        : counts.Negative >= counts.Neutral
        ? 'Negative'
        : 'Neutral';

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

    return {
      notes,
      sentimentResults,
      leadingSentiment,
      averageScore,
      counts,
      trendingTopics,
      primaryTopic,
      style,
      palette,
      source: data?.source ?? 'global',
    };
  }, [sortedNotes, focusTopic, styleBias, styleOverride, data?.source]);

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

    if (!promptNotes.trim()) {
      return basePrompt;
    }

    return `${basePrompt} ${promptNotes.trim()}`;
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

  const handlePublish = async () => {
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

      const content = `${prompt}\n\n${imageUrl}`;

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
  };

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
              </div>
              <div className="flex flex-wrap gap-4 text-sm text-muted-foreground">
                <span>Window: {windowSize} events</span>
                <span>Sentiment score: {analysis.averageScore.toFixed(2)}</span>
                <span>Topic focus: {analysis.primaryTopic}</span>
                <span>Signal source: {analysis.source === 'follows' ? 'Follows' : 'Global'}</span>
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
              {(['Positive', 'Neutral', 'Negative'] as SentimentLabel[]).map((label) => (
                <div key={label} className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">{label}</span>
                  <span className="text-lg font-semibold">{analysis.counts[label]}</span>
                </div>
              ))}
              <div className="rounded-2xl border border-border/60 bg-muted/40 p-4 text-sm text-muted-foreground">
                Confidence band is estimated from keyword density and signal strength.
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
              <CardTitle>Realtime event stream</CardTitle>
              <CardDescription>{sortedNotes.length} live notes tracked</CardDescription>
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
                  {sortedNotes.slice(0, 5).map((event) => {
                    const sentiment = analyzeSentiment(event.content);
                    const topics = extractTopics(event);
                    return (
                      <div
                        key={event.id}
                        className="rounded-2xl border border-border/60 bg-background/70 p-4"
                      >
                        <div className="flex flex-wrap items-center gap-2 pb-2">
                          <Badge className={cn('border', SENTIMENT_BADGE_CLASSES[sentiment.label])}>
                            {sentiment.label}
                          </Badge>
                          {topics.slice(0, 3).map((topic) => (
                            <Badge key={topic} variant="outline">
                              {topic}
                            </Badge>
                          ))}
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

export default Index;
