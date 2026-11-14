/**
 * Explicit lettering in an image prompt.
 *
 * The scene director and the render writer are told to keep text out of the picture,
 * and the NO_TEXT tail says so again. When a word still gets in (2026-11-14: a chest
 * "marked in muted teal letters Reserve" drew as "reserse") the prompt has to ask for it
 * the way Flux can spell it: quoted, capitals, spelled out, one short text, big and flat.
 * Flux has no negative prompt, so the tail changes from "no text at all" to "no OTHER text".
 */

const MAX_TEXT_CHARS = 24;
const MAX_TEXT_WORDS = 3;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The one short text the prompt asks to be drawn, or null when it asks for none.
 *  A quoted phrase wins; otherwise a Capitalised word right after a lettering cue. */
export function explicitText(prompt: string): string | null {
  for (const m of prompt.matchAll(/"([^"\n]+)"/g)) {
    const t = m[1].trim();
    if (t.length <= MAX_TEXT_CHARS && /^[A-Za-z0-9 !?'-]+$/.test(t) && t.split(/\s+/).length <= MAX_TEXT_WORDS) return t;
  }
  const cue = prompt.match(
    /\b(?:letters?|lettering|word|text|reads?|says|inscribed|labell?ed)\s+(?:of\s+|:\s*)?([A-Z][A-Za-z]{2,11})\b/,
  );
  return cue ? cue[1] : null;
}

/** The prompt with its text asked for in the way Flux can draw it, plus the matching tail.
 *  Returns null when the prompt asks for no text (the caller keeps the plain no-text tail). */
export function withTextTricks(prompt: string): { prompt: string; text: string } | null {
  const text = explicitText(prompt);
  if (!text) return null;
  const shown = text.toUpperCase();
  const spelled = shown
    .split(/\s+/)
    .map((w) => w.split('').join('-'))
    .join(' ');
  // one quoted capitals occurrence in the prompt body; stray quotes around other phrases go
  const unquoted = prompt.replace(/"([^"\n]+)"/g, '$1');
  const body = unquoted.replace(new RegExp(`\\b${esc(text)}\\b`, 'i'), `"${shown}"`);
  const trick =
    `The only text in the image is "${shown}", spelled ${spelled}, in large bold capital letters, ` +
    'sharp and clearly legible, flat on a plain surface facing the camera.';
  return { prompt: `${body} ${trick}`, text: shown };
}

export const NO_OTHER_TEXT = 'No other text, letters, words, numbers, logos or writing anywhere in the image.';
