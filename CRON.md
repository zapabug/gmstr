# gmstr headless cron worker

`scripts/gmstr-cron.ts` runs the gmstr pipeline without a browser, on a
schedule, and publishes a GM/GN visual to Nostr as a **Jester Report**, signed
by Zapa's own identity (TugaJoe) through his NIP-46 bunker.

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
4. **Writer** - the local LLM (`llama.cpp` on `:8081`, no cloud, no API key)
   reads the notes plus the analysis and writes a plain, factual summary and
   the final image prompt, following the gmstr standards. It's the same model
   server dumclaw uses, but the Jester agent itself takes no part in gmstr.
5. **Voice** - one last model call (`scripts/gmstr-voice.ts`) makes fun of
   that summary as Jester: a satirical gag. Deliberately simple - a two-line
   prompt, the summary as its only clue, run very hot (temperature 3.0 with
   `min_p` 0.1, which keeps it readable) so it riffs and deviates instead of
   reciting. If it fails, the plain summary is posted.
6. **Confy** - the prompt goes to ComfyUI through `confyctl`, which juggles the
   single GPU: LLM out -> ComfyUI in -> LLM back. Never both at once.
7. **Publish** - the PNG goes to Blossom (through the app's own
   `@nostrify/nostrify` uploader - Blossom auth is BUD-01 kind **24242**, not
   the NIP-98 kind 27235), signed with **Jester's** key. The kind-1 note is
   signed by **TugaJoe through the bunker** and reads:

       🃏 The Jester Report · GM
       <Jester's gag>
       <blossom url>
       #jesterreport

   with tags `jesterreport`, `visual-sentiment`, the sentiment, the topic and
   an `alt`. The `p` tag for the source is dropped while the source is the one
   posting. The gag is clamped before it goes out (third-party note text
   reaches the model, audit C16): links, `nostr:` URIs and npub/nsec-style
   strings are stripped, hashtags lose their `#`, and it's capped at 280 chars.

## Running it

```sh
bun run scripts/gmstr-cron.ts --mode gm            # morning Jester Report
bun run scripts/gmstr-cron.ts --mode gn            # evening post
bun run scripts/gmstr-cron.ts --mode gm --dry-run  # everything but publish
```

## The bunker (one-time pairing)

gmstr has its own NIP-46 client key, separate from dumclaw's sudo pairing.
The pairing lives in `~/.config/gmstr/bunker.json` (mode 600, outside the repo).

```sh
bun run scripts/gmstr-bunker.ts pair 'bunker://...'   # approve on the phone
bun run scripts/gmstr-bunker.ts test                  # signs a test note, publishes nothing
```

`pair` refuses to save unless the bunker signs as `GMSTR_PUBLISH_AS`. For the
timers to run unattended the bunker must **auto-approve kind 1** for this client.
No pairing, or no answer within `GMSTR_BUNKER_TIMEOUT_S`: the run fails and
nothing is posted. It never falls back to Jester's key.

## Scheduling

Two systemd user timers (wall-clock exact, and `Persistent=true` so a missed
run happens when the machine comes back):

| Timer | When | Does |
| --- | --- | --- |
| `gmstr-gm.timer` | 07:30 | `--mode=gm` |
| `gmstr-gn.timer` | 22:30 | `--mode=gn` |

```sh
systemctl --user list-timers 'gmstr*'
systemctl --user start gmstr-gm.service      # run one now
journalctl --user -u gmstr-gm.service -f
```

Only these timers run gmstr. dumclaw has no gmstr skill or cron handler
(removed 2026-10-22): Jester's sole part is the key that signs the Blossom
upload.

## Configuration

| Env | Default | Meaning |
| --- | --- | --- |
| `GMSTR_SOURCE_NPUB` | TugaJoe (`joe@pleb.world`) | whose web of trust to read |
| `GMSTR_RELAYS` | primal, nos.lol, einundzwanzig, damus | relays to read/publish on |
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
