# gmstr headless cron worker

`scripts/gmstr-cron.ts` runs the gmstr pipeline without a browser, on a
schedule, and publishes a GM/GN visual to Nostr as a **Jester Report**. The
report is **Jester's own account**: signed with the dumclaw agent key, with a `p`
tag mentioning the source (TugaJoe). No bunker is involved, so a phone that is
off can't stop a post.

## The pipeline

1. **Source** - the source npub (default: TugaJoe, `joe@pleb.world`) publishes a
   NIP-02 contact list. That list *is* the web of trust: every pubkey in it is
   in scope.
2. **Window** - only what happened since the last gm/gn post. The window end is
   persisted per mode in `~/.dumclaw/gmstr_state.json`, so the morning run
   covers the night and the evening run covers the day, with no gap and no
   overlap. A run that fires less than `GMSTR_MIN_WINDOW_H` (default 2h) after
   the last post refuses rather than posting a near-duplicate.
3. **Standards** - the analysis lives in `src/lib/visual.ts`, extracted from
   `src/pages/Index.tsx` so the UI and the worker share one implementation:
   sentiment -> palette, topic, camera style, then `buildPrompt()`.
4. **Analyst** (`gmstr-analyst.ts`) - the local LLM (`llama.cpp` on `:8081`, no
   cloud, no API key) reads the top-rated notes with their engagement and
   writes tone, theme, subject, key points and a plain summary. It never sees
   the image or the jokes. With `GMSTR_AUDIT=1` a second model checks the
   report against the same notes (`gmstr-audit.ts`) and cuts anything they
   don't support; an unreadable audit leaves the report as written.
5. **Pick** (`gmstr-pick.ts`) - the most engaging *reply* of the window, ranked
   zaps > replies > reactions > reposts, with the post it answers. It is a
   second signal for the image's mood and one extra happening for the jokes.
6. **Prompt** (`gmstr-prompt.ts`) - turns the report (and the pick's mood) into
   one image prompt. The image shows the vibe, not the words: no names or
   brands, and a closing "no text" sentence (signs are allowed).
7. **Voice** (`gmstr-voice.ts`) - mocks the day. Each of five drafts takes one
   happening from the key points ("These are the top happenings on Nostr from
   last night. Mock them hard."), run very hot (temperature 3.0 with `min_p`
   0.1). Drafts that echo their source, leak instructions or run long are
   dropped. **Judge** (`gmstr-judge.ts`) then scores each draft in its own
   short chat and picks the best; an invented claim costs 4 points. If either
   step fails, the first draft or the plain summary is posted.
   **Persona:** Jester is a simple court jester with a knack for talking back -
   playful, teasing and a little naughty, never blunt or crude, commenting from
   the court rather than posing as a poster. **Guard rails** (in code, because a hot model ignores prompts): every draft
   sees the whole list of happenings and must tie at least two together; drafts
   with hard swearing, first person ("I/my/we"), "bro", a "you", a handle/npub/link, a cut-off ending or a question
   to the reader are dropped; the pick (two people's words) is never a joke
   source; the judge subtracts 6 for picking on a person. No clean draft means
   the plain summary is posted.
8. **Confy** - the prompt goes to ComfyUI through `confyctl`, which juggles the
   single GPU: LLM out -> ComfyUI in -> LLM back. Never both at once.
9. **Publish** - the PNG goes to Blossom (through the app's own
   `@nostrify/nostrify` uploader - Blossom auth is BUD-01 kind **24242**, not
   the NIP-98 kind 27235), and the kind-1 note is signed with **Jester's**
   key:

       🃏 The Jester Report · GM
       <Jester's gag>
       <blossom url>
       #jesterreport

   with tags `jesterreport`, `visual-sentiment`, the sentiment, the topic, an
   `alt` and a `p` tag for the source. The gag is clamped before it goes out
   (third-party note text reaches the model, audit C16): links, `nostr:` URIs
   and npub/nsec-style strings are stripped, hashtags lose their `#`, and it's
   capped at 280 chars. A relay only counts when it answers OK; the run fails
   if none does.

## Models per step

One model sits on the card at a time (`--models-max 1`), so each change of step
model is a swap of about 20s. Defaults in `gmstr-core.ts`, overridable by env:

| Step | Default | Env |
|---|---|---|
| analyst, audit, judge | `LLM_MODEL` (Ministral) | `GMSTR_MODEL_ANALYST` |
| image prompt | Apollyon (grok) | `GMSTR_MODEL_PROMPT` |
| jokes (post text) | Qwen3-8B-abliterated (grok was too mean) | `GMSTR_MODEL_VOICE` |

`GMSTR_SINGLE_MODEL=1` ignores the split and runs everything on `LLM_MODEL`.
Thinking is switched off on every call (Qwen3-style models otherwise spend the
whole token budget on hidden reasoning).

## Testing and comparing

- `GMSTR_RELAYS=wss://nostr.mom GMSTR_LATEST=40` skips the web of trust and the
  window and takes the 40 newest notes of that relay.
- `GMSTR_SNAPSHOT=<file>` freezes every relay answer on the first run and
  replays it afterwards, so setups are compared on exactly the same notes.
- `scripts/gmstr-compare.ts --presets=mistral-only,split,qwen-audited`
  runs the whole dry run once per setup; `compare/index.html` cycles through
  the results (summary, jokes, image, similarity). `compare/data*.js`, the
  snapshots and the images are local and not committed.

## Where the image goes

Every run's image (real and dry) is moved out of ComfyUI's output folder into
`~/Pictures/gmstr/` as `gmstr-<mode>-<unix ms>.png` (`-dry` added for dry runs),
so `~/Pictures/ComfyUI` keeps only other renders. `GMSTR_IMAGE_DIR` changes the
folder. The run only takes an image written since it started: no fresh render
means the run fails, it never posts an older picture. Reports, prompts and voice
text stay in `~/.dumclaw/gmstr`.

## Text in the image

The scene and render prompts are told to keep text out, and the plain tail says
"no text, no letters, no words ..." (Flux has no negative prompt). If a short text
still gets in (a quoted phrase, or a Capitalised word after a cue such as "letters",
"reads", "labelled"), `scripts/lib/gmstr-text.ts` rewrites it the way Flux can spell
it: the text quoted in capitals, spelled out letter by letter, large, bold, flat and
facing the camera, and the tail changes to "no OTHER text". Prompts without lettering
keep the plain tail. Checked 2026-11-14 on 6 seeds of the "Reserve" chest prompt:
zapa saw all 6 with the right spelling. Tesseract read none of them, so OCR is not a
usable check here; judge by eye. Tweaks come later.

## Running it

```sh
pnpm exec tsx scripts/gmstr-cron.ts --mode gm            # morning Jester Report
pnpm exec tsx scripts/gmstr-cron.ts --mode gn            # evening post
pnpm exec tsx scripts/gmstr-cron.ts --mode gm --dry-run  # everything but publish
```

## The bunker (optional)

Signing is with Jester's key by default. `GMSTR_SIGN=bunker` brings back the old
path: gmstr's own NIP-46 client key, paired once with the bunker of
`GMSTR_PUBLISH_AS` (`~/.config/gmstr/bunker.json`, mode 600, outside the repo).

```sh
pnpm exec tsx scripts/gmstr-bunker.ts pair 'bunker://...'   # approve on the phone
pnpm exec tsx scripts/gmstr-bunker.ts test                  # signs a test note, publishes nothing
```

`pair` refuses to save unless the bunker signs as `GMSTR_PUBLISH_AS`. In bunker
mode the bunker must auto-approve kind 1 for this client; no pairing, or no
answer within `GMSTR_BUNKER_TIMEOUT_S`, fails the run.

## Scheduling

dumclaw's cron scheduler runs gmstr as two **locked config jobs** (since
2026-10-22; before that, two systemd user timers). They're set in
`~/.config/dumclaw/config.toml`:

```toml
[cron]
gmstr_gm = "daily 07:30"
gmstr_gn = "daily 22:30"
```

| Job | When | Does |
| --- | --- | --- |
| `gmstr GM Jester Report` | 07:30 | `--mode=gm` |
| `gmstr GN Jester Report` | 22:30 | `--mode=gn` |

The handler is `src/dumclaw/skills/gmstr_cron.py` in dumclaw-nostr. It's a
cron handler, **not a skill**: Jester can't call it, and its cron skills can
list these jobs but not add, enable, disable or delete them. Change or remove
a schedule in the config, then restart dumclaw. A run missed while dumclaw was
down fires once when it comes back. Each run has `nice 5` and a 15 minute limit.

```sh
cat ~/.dumclaw/cron_jobs.json                   # next_run, last_result
pnpm exec tsx scripts/gmstr-cron.ts --mode gn         # run one by hand
```

Jester's only part in gmstr is the key that signs the Blossom upload.

## Configuration

| Env | Default | Meaning |
| --- | --- | --- |
| `GMSTR_SOURCE_NPUB` | TugaJoe (`joe@pleb.world`) | whose web of trust to read |
| `GMSTR_RELAYS` | primal, offchain.pub, nostr.bitcoiner.social | relays to read/publish on |
| `GMSTR_PUBLISH_AS` | TugaJoe | identity the bunker must sign the note as |
| `GMSTR_BUNKER_FILE` | `~/.config/gmstr/bunker.json` | the pairing |
| `GMSTR_BUNKER_TIMEOUT_S` | 120 | how long to wait for the bunker |
| `GMSTR_VOICE_TEMP` | 3.0 | how hot the Jester voice runs |
| `GMSTR_VOICE_MIN_P` | 0.1 | keeps a hot voice coherent; lower = wilder |
| `GMSTR_PUBLISH_NSEC` | dumclaw's agent nsec | key for the Blossom upload auth only |
| `GMSTR_WINDOW_HOURS` | 12 | fallback window when there is no state yet |
| `GMSTR_MIN_WINDOW_H` | 2 | refuse to post inside this window |
| `GMSTR_STYLE_BIAS` | 45 | trend weight vs sentiment (see the UI slider) |
| `GMSTR_FOLLOW_LIMIT` | 120 | how many of the source's follows to read |
| `LLM_URL` | `http://127.0.0.1:8081/v1` | local model endpoint |
| `BLOSSOM_SERVERS` | `https://blossom.primal.net/` | Blossom servers to try |

## Notes

- Everything is local. The only network traffic is relays (including the
  bunker's NIP-46 relays), Blossom and the model files - no cloud API, no key.
- The `p` tag for the source is what "tagging tugajoe" means in Nostr. While
  TugaJoe signs the report himself it's left off (no self-tag); it comes back
  if `GMSTR_PUBLISH_AS` points at another identity.
- `nostr-tools` 2.x returns an npub's hex as **ASCII bytes** and an nsec's key
  as **raw bytes**. `hexOf()` / `secretKeyOf()` in the worker handle both
  shapes - getting it wrong shows up as "Invalid public key" from a relay.
