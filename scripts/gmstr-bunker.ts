/**
 * Pair gmstr with Zapa's NIP-46 bunker, and check the pairing.
 *
 * The Jester Report is signed by Zapa's own identity (TugaJoe by default,
 * GMSTR_PUBLISH_AS) through his bunker, never with a key on this machine.
 * gmstr gets its own NIP-46 client key, separate from dumclaw's sudo pairing.
 *
 *   pnpm exec tsx scripts/gmstr-bunker.ts pair 'bunker://...'   # once; approve on the phone
 *   pnpm exec tsx scripts/gmstr-bunker.ts test                  # signs a test note, publishes nothing
 *
 * For the 07:30 / 22:30 runs to work unattended, the bunker must auto-approve
 * sign_event kind 1 for this client.
 */

import { nip19 } from 'nostr-tools';

import { CONFIG, pairBunker, say, shutdown, signWithBunker } from './lib/gmstr-core';

async function main() {
  const [cmd, uri] = process.argv.slice(2);

  if (cmd === 'pair' && uri) {
    say(`pairing - approve the connection in the bunker app (waiting up to ${CONFIG.bunkerTimeoutMs / 1000}s)`);
    const pubkey = await pairBunker(uri);
    say(`paired: the bunker signs as ${nip19.npubEncode(pubkey)}; saved to ${CONFIG.bunkerFile}`);
    say('now allow sign_event kind 1 for this client in the bunker, then run: test');
    shutdown(0);
  }

  if (cmd === 'test') {
    const t0 = Date.now();
    say('asking the bunker to sign a test note (not published)');
    const event = await signWithBunker({
      kind: 1,
      content: 'gmstr bunker test - not published',
      tags: [],
      created_at: Math.floor(Date.now() / 1000),
    });
    say(`signed by ${nip19.npubEncode(event.pubkey)} in ${((Date.now() - t0) / 1000).toFixed(1)}s - pairing works`);
    shutdown(0);
  }

  console.error("usage: gmstr-bunker.ts pair 'bunker://...' | test");
  shutdown(2);
}

main().catch((e) => {
  console.error('[gmstr] FAILED:', e instanceof Error ? e.message : e);
  shutdown(1);
});
