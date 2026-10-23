/**
 * The Jester's background knowledge: context/nostr.md.
 *
 * An 8B model knows nothing about Bitchat, zaps or relays, so jokes come out as
 * keyword soup. Entries whose trigger words appear in the picked exchange are
 * handed to the model as a short factual hint (two entries, ~250 chars at most):
 * a small model repeats whatever it is given, so more context makes it worse.
 */

import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FILE = join(dirname(fileURLToPath(import.meta.url)), '../../context/nostr.md');

export async function contextFor(text: string, maxChars = 250): Promise<string> {
  let raw = '';
  try {
    raw = await readFile(FILE, 'utf8');
  } catch {
    return '';
  }
  const hay = text.toLowerCase();
  const out: string[] = [];
  for (const block of raw.split(/^## /m).slice(1)) {
    const [head, ...body] = block.split('\n');
    const words = head.split(',').map((w) => w.trim().toLowerCase()).filter(Boolean);
    if (out.length < 2 && words.some((w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(hay))) {
      out.push(`- ${body.join(' ').replace(/\s+/g, ' ').trim()}`);
    }
  }
  return out.join('\n').slice(0, maxChars);
}
