# gmstr headless cron worker

`scripts/gmstr-cron.ts` runs the gmstr pipeline without a browser, on a
schedule, and publishes a gm/gn visual to Nostr.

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
4. **Jester** - the local LLM (`llama.cpp` on `:8081`, no cloud, no API key)
   reads the notes plus the analysis and writes the summary and the final
   image prompt, following the gmstr standards.
5. **Confy** - the prompt goes to ComfyUI through `confyctl`, which juggles the
   single GPU: LLM out -> ComfyUI in -> LLM back. Never both at once.
6. **Publish** - the PNG goes to Blossom (through the app's own
   `@nostrify/nostrify` uploader - Blossom auth is BUD-01 kind **24242**, not
   the NIP-98 kind 27235) and we publish a kind-1 note:

       gm
       <summary>
       <blossom url>

   with tags `visual-sentiment`, the sentiment, the topic, the style, an
   `alt`, and a `p` tag for the source npub.

## Running it

```sh
bun run scripts/gmstr-cron.ts --mode gm            # morning post
bun run scripts/gmstr-cron.ts --mode gn            # evening post
bun run scripts/gmstr-cron.ts --mode gm --dry-run  # everything but publish
```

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

Jester can also trigger it on demand through the dumclaw skill
`gmstr_visual` (`src/dumclaw/skills/gmstr.py` in the dumclaw repo).

## Configuration

| Env | Default | Meaning |
| --- | --- | --- |
| `GMSTR_SOURCE_NPUB` | TugaJoe (`joe@pleb.world`) | whose web of trust to read |
| `GMSTR_RELAYS` | primal, nos.lol, einundzwanzig, damus | relays to read/publish on |
| `GMSTR_PUBLISH_NSEC` | dumclaw's agent nsec | key to publish with |
| `GMSTR_WINDOW_HOURS` | 12 | fallback window when there is no state yet |
| `GMSTR_MIN_WINDOW_H` | 2 | refuse to post inside this window |
| `GMSTR_STYLE_BIAS` | 45 | trend weight vs sentiment (see the UI slider) |
| `GMSTR_FOLLOW_LIMIT` | 120 | how many of the source's follows to read |
| `LLM_URL` | `http://127.0.0.1:8081/v1` | local model endpoint |
| `BLOSSOM_SERVERS` | `https://blossom.primal.net/` | Blossom servers to try |

## Notes

- Everything is local. The only network traffic is relays, Blossom and the
  model files - no cloud API, no key.
- The `p` tag for the source is what "tagging tugajoe" means in Nostr; the
  note body stays a clean `gm` + image.
- `nostr-tools` 2.x returns an npub's hex as **ASCII bytes** and an nsec's key
  as **raw bytes**. `hexOf()` / `secretKeyOf()` in the worker handle both
  shapes - getting it wrong shows up as "Invalid public key" from a relay.
