import { useState } from 'react';
import { useSeoMeta } from '@unhead/react';
import { useQuery } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useLocalStorage } from '@/hooks/useLocalStorage';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useToast } from '@/hooks/useToast';

const CAMERA_STYLES = ['Realistic', 'Cartoon', 'Abstract', 'Painting', 'Photorealistic', '3D'] as const;
type CameraStyle = (typeof CAMERA_STYLES)[number];

type SentimentLabel = 'Euforic' | 'Positive' | 'Neutral' | 'Negative';

type DecisionRule = {
  sentiment: SentimentLabel;
  topic: string;
  style: CameraStyle;
};

type VoteStat = { style: CameraStyle; count: number };

type SentimentStyleOverrides = Record<SentimentLabel, CameraStyle>;

type VoteBundle = {
  votes: Array<{ tags: string[][] }>;
};

const DECISION_MATRIX: DecisionRule[] = [
  { sentiment: 'Positive', topic: 'art', style: 'Painting' },
  { sentiment: 'Positive', topic: 'music', style: 'Cartoon' },
  { sentiment: 'Neutral', topic: 'technology', style: 'Realistic' },
  { sentiment: 'Neutral', topic: 'science', style: '3D' },
  { sentiment: 'Negative', topic: 'climate change', style: 'Abstract' },
  { sentiment: 'Negative', topic: 'politics', style: 'Photorealistic' },
];

const DEFAULT_STYLE_OVERRIDES: SentimentStyleOverrides = {
  Euforic: 'Painting',
  Positive: 'Painting',
  Neutral: 'Realistic',
  Negative: 'Abstract',
};

const SETTINGS_SECTIONS = [
  { title: 'Decision matrix', description: 'Adjust sentiment → camera style mappings.' },
  { title: 'Camera style controls', description: 'Tune sentiment overrides and auto rules.' },
  { title: 'Community feedback', description: 'Vote to refine camera styles.' },
  { title: 'Scaling roadmap', description: 'Advanced infrastructure checklist.' },
];

const Settings = () => {
  useSeoMeta({
    title: 'GMSTR Settings · Decision matrix & style controls',
    description: 'Configure the decision matrix, style overrides, and community feedback.',
  });

  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { toast } = useToast();
  const { mutateAsync: publishEvent, isPending: isPublishingVote } = useNostrPublish();

  const [styleOverride, setStyleOverride] = useLocalStorage<CameraStyle | 'auto'>(
    'visual:style-override',
    'auto'
  );
  const [sentimentStyleOverrides, setSentimentStyleOverrides] = useLocalStorage<SentimentStyleOverrides>(
    'visual:sentiment-style-overrides',
    DEFAULT_STYLE_OVERRIDES
  );

  const { data: voteData } = useQuery<VoteBundle>({
    queryKey: ['visual-style-votes'],
    queryFn: async () => {
      const votes = await nostr.query([{ kinds: [1], '#t': ['style-vote'], limit: 200 }]);
      return { votes };
    },
    staleTime: 20000,
    refetchInterval: 30000,
  });

  const voteStats = (voteData?.votes ?? []).reduce<Map<CameraStyle, number>>((acc, event) => {
    const styleTag = event.tags
      .filter(([name]) => name === 't')
      .map(([, value]) => value)
      .find((value) => CAMERA_STYLES.map((item) => item.toLowerCase()).includes(value));

    if (styleTag) {
      const style = CAMERA_STYLES.find((item) => item.toLowerCase() === styleTag.toLowerCase());
      if (style) {
        acc.set(style, (acc.get(style) ?? 0) + 1);
      }
    }
    return acc;
  }, new Map());

  const orderedVotes: VoteStat[] = CAMERA_STYLES.map((style) => ({
    style,
    count: voteStats?.get(style) ?? 0,
  })).sort((a, b) => b.count - a.count);

  const handleVote = async (style: CameraStyle) => {
    if (!user) {
      toast({
        title: 'Login required',
        description: 'Connect a Nostr account to vote on styles.',
      });
      return;
    }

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
  };

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border/50 bg-background/80">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-6 px-6 py-8 md:px-10">
          <div>
            <p className="text-sm uppercase tracking-[0.3em] text-muted-foreground">GMSTR</p>
            <h1 className="text-3xl font-semibold">Settings & signal tuning</h1>
          </div>
          <div className="text-sm text-muted-foreground">
            {SETTINGS_SECTIONS.map((section) => (
              <span key={section.title} className="ml-4 hidden md:inline">
                {section.title}
              </span>
            ))}
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl space-y-10 px-6 py-10 md:px-10">
        <section className="grid gap-6 lg:grid-cols-2">
          <Card className="border-border/60">
            <CardHeader>
              <CardTitle>Decision matrix</CardTitle>
              <CardDescription>Current sentiment → topic → camera style rules.</CardDescription>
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
                  <span className="font-medium">{rule.style}</span>
                </div>
              ))}
              <p className="text-xs text-muted-foreground">
                This matrix will be expanded as we add richer topic weighting.
              </p>
            </CardContent>
          </Card>

          <Card className="border-border/60">
            <CardHeader>
              <CardTitle>Camera style controls</CardTitle>
              <CardDescription>Override sentiment mappings or force a style globally.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <label className="text-sm text-muted-foreground">Global override</label>
                <Select
                  value={styleOverride}
                  onValueChange={(value) => setStyleOverride(value as CameraStyle | 'auto')}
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
              <div className="grid gap-3 md:grid-cols-2">
                {(['Euforic', 'Positive', 'Neutral', 'Negative'] as SentimentLabel[]).map(
                  (sentiment) => (
                    <div key={sentiment} className="space-y-2">
                      <label className="text-sm text-muted-foreground">{sentiment} style</label>
                      <Select
                        value={sentimentStyleOverrides[sentiment]}
                        onValueChange={(value) =>
                          setSentimentStyleOverrides((prev) => ({
                            ...prev,
                            [sentiment]: value as CameraStyle,
                          }))
                        }
                      >
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {CAMERA_STYLES.map((style) => (
                            <SelectItem key={style} value={style}>
                              {style}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )
                )}
              </div>
            </CardContent>
          </Card>
        </section>

        <section className="grid gap-6 lg:grid-cols-2">
          <Card className="border-border/60">
            <CardHeader>
              <CardTitle>Community feedback</CardTitle>
              <CardDescription>Vote on camera styles to tune the matrix.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex flex-wrap gap-2">
                {CAMERA_STYLES.map((style) => (
                  <Button
                    key={style}
                    variant="outline"
                    onClick={() => handleVote(style)}
                    disabled={isPublishingVote}
                  >
                    Vote {style}
                  </Button>
                ))}
              </div>
              <div className="space-y-2 text-sm text-muted-foreground">
                {orderedVotes.map((entry) => (
                  <div key={entry.style} className="flex items-center justify-between">
                    <span>{entry.style}</span>
                    <span className="font-semibold text-foreground">{entry.count}</span>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>

          <Card className="border-border/60">
            <CardHeader>
              <CardTitle>Scaling roadmap</CardTitle>
              <CardDescription>Future pipeline infrastructure additions.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm text-muted-foreground">
              <p>• Add GPU-backed inference worker</p>
              <p>• Integrate trend forecasting + caching</p>
              <p>• Expand camera styles and prompt packs</p>
              <p>• Add PPQ.ai client generation pipeline</p>
            </CardContent>
          </Card>
        </section>
      </main>
    </div>
  );
};

export default Settings;
