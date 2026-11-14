/**
 * Agent 2 of 4: the prompt builder.
 *
 * One focused job: turn agent 1's REPORT into one image prompt for confy.
 *
 * It never sees the notes, the relays, the engagement or the image - only the
 * report. That is the point: the prompt is a separate artefact from the
 * analysis, so it cannot bleed into the published post.
 *
 * Two passes (GMSTR_PROMPT_PASSES=1 brings back the old single call):
 *   1. scene  - one concrete scene: who or what, doing what, where. Abstract
 *               subjects (project names, protocols) become a visual metaphor.
 *   2. render - that scene as a ~90 word render prompt with composition,
 *               camera, light, materials and medium. Flux Klein is a small
 *               distilled model: it only adds detail the prompt hands it.
 * The look (medium and palette) varies within the sentiment instead of being
 * one fixed style per mood, and never repeats the previous run's medium.
 *
 *   pnpm exec tsx scripts/gmstr-prompt.ts --mode gm
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { contextFor } from './lib/gmstr-context';
import { CONFIG, askLocalModel, parseMode, say, shutdown } from './lib/gmstr-core';
import { NO_OTHER_TEXT, withTextTricks } from './lib/gmstr-text';

const MODE = parseMode();

const NO_TEXT =
  'Purely visual image with no text, no letters, no words, no numbers, no logos and no writing anywhere.';

// ---- the look: a medium per run, chosen within the sentiment ----------------

const MEDIUMS: Record<string, string> = {
  Painting: 'oil painting with visible brushwork and rich texture',
  Cartoon: 'bold-outline animated cartoon illustration with flat saturated colour',
  '3D': 'stylized 3D render with soft studio lighting and tactile materials',
  Realistic: 'natural documentary photograph with a shallow depth of field',
  Photorealistic: 'cinematic 35mm photograph with film grain',
  Abstract: 'abstract composition of flowing shapes, layered light and texture',
};

const LOOKS: Record<string, string[]> = {
  euforic: ['Painting', 'Cartoon', '3D'],
  positive: ['Painting', 'Cartoon', '3D', 'Realistic'],
  neutral: ['Realistic', 'Photorealistic', '3D', 'Abstract'],
  negative: ['Abstract', 'Photorealistic', 'Painting'],
};

const LOOK_STATE = join(homedir(), '.dumclaw/gmstr_look.json');

async function chooseMedium(tone: string, reported: string): Promise<string> {
  const pool = LOOKS[tone.toLowerCase()] ?? [reported];
  let last = '';
  try {
    last = JSON.parse(await readFile(LOOK_STATE, 'utf8')).last ?? '';
  } catch {
    // first run, or no state yet
  }
  const fresh = pool.filter((m) => m !== last);
  const pick = (fresh.length ? fresh : pool)[Math.floor(Math.random() * (fresh.length || pool.length))];
  await writeFile(LOOK_STATE, JSON.stringify({ last: pick })).catch(() => undefined);
  return pick;
}

// ---- pass 1: the scene --------------------------------------------------------

const SCENE_SYSTEM = [
  'You are the scene director for a Nostr visual bot.',
  'You get a report of what happened. You decide ONE concrete scene that carries its feeling.',
  '',
  'Rules:',
  '- name the subject (a person, animal, creature or object), what it is doing, and where. One or two sentences.',
  '- a subject that is a name, project, protocol or brand becomes a visual metaphor: coffee chain -> a long line of steaming cups passed hand to hand; relay -> lighthouses signalling across a bay.',
  '- pick the single strongest happening from the report THEME and KEY POINTS, not a collage of all of them',
  '- the strongest reaction (if given) only tints the mood; its topic and words never enter the scene',
  '- no logos, brand marks or emblems, not even as décor: show a protocol or app as an object or place',
  '- no text, letters, screens with writing or logos in the scene',
  '',
  'Output exactly:',
  'SCENE: <the scene>',
  'MOOD: <two or three words>',
  'COLOURS: <three specific colours that suit this scene and mood, drawn from the palette family given>',
].join('\n');

// ---- pass 2: the render prompt ------------------------------------------------

const RENDER_SYSTEM = [
  'You write prompts for Flux, a small text-to-image model. It adds no detail of its own: it draws what the prompt says, so say it.',
  'You get a scene, a medium and colours. Write ONE render prompt of 70 to 100 words, as one paragraph in plain sentences.',
  '',
  'Cover, in this order: the main subject and its action, the setting, the composition and camera angle, the light and where it falls, the materials and textures, the medium, the colours.',
  '',
  'Rules:',
  '- be specific: say what is in the foreground, the middle and the background',
  '- show the mood through light and body language, never name an emotion list',
  '- no text, letters, numbers, logos, writing or captions anywhere in the image, and do not mention them; never spell out a brand or app name, describe the object instead',
  '- aim for 80 words: a short prompt gives a generic image',
  '- no preamble, no quotes, no labels, no markdown',
  '',
  'Output exactly:',
  'PROMPT: <the render prompt>',
].join('\n');

const wordCount = (t: string) => t.split(/\s+/).filter(Boolean).length;

function tidyPrompt(t: string): string {
  // a short double-quoted text is lettering the prompt asks for: it keeps its quotes
  // (the explicit-text tricks in gmstr-text.ts need them); every other quote goes
  const kept: string[] = [];
  const marked = t.replace(/[“”]/g, '"').replace(/"([^"\n]{1,24})"/g, (_m, inner: string) => {
    if (/^[A-Za-z0-9 !?'-]+$/.test(inner) && wordCount(inner) <= 3) {
      kept.push(inner.trim());
      return `@@TXT${kept.length - 1}@@`;
    }
    return inner;
  });
  return marked
    .replace(/^\s*[*_#>-]+\s*/gm, '')
    .replace(/[*_`"'“”]/g, '')
    // the model likes to restate the ban; the code appends it once
    .replace(/,?\s*(with\s+)?no (text|logos?|letters|words|writing|numbers|captions|watermarks)(,?\s*(no|and)\s+\w+)*\.?/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/@@TXT(\d+)@@/g, (_m, i: string) => `"${kept[Number(i)]}"`)
    .trim();
}

// any four words in a row shared with the picked exchange: its text leaked
function leaks(prompt: string, pickText: string): boolean {
  const grams = (t: string) => {
    const w = t.toLowerCase().match(/[a-z0-9']+/g) ?? [];
    return new Set(w.slice(3).map((_, i) => w.slice(i, i + 4).join(' ')));
  };
  const src = grams(pickText);
  return [...grams(prompt)].some((g) => src.has(g));
}

const SYSTEM = [
  'You are the image prompt writer for a Nostr visual bot.',
  '',
  'You are given a report of what happened, and the style and palette the bot uses.',
  'You turn that into ONE image prompt for a text-to-image model.',
  '',
  'Rules:',
  '- one paragraph, max 55 words',
  '- it must express the tone, the theme and the subject of the report',
  '- it must follow the given style and palette',
  '- no preamble, no quotes, no labels, no bullet points, no markdown',
  '- the image must contain NO text: no letters, words, numbers, logos, screens with writing, captions or watermarks',
  '- never quote figures, names or brand names from the report; show them as shapes, light, objects or scenes instead',
  '',
  'Output exactly:',
  '',
  'PROMPT: <the image prompt>',
].join('\n');

// The image is the window's sentiment and topics (the report: zaps -> theme,
// replies -> subject, reposts -> colour). The most engaging reply is a second
// signal for the feeling, never the subject itself.
const PICK_NOTE =
  'This exchange got the strongest reaction. Let its mood colour the scene. Draw the vibe and feeling of what people are saying as a scene with characters, objects and light - never its literal words, names, brands or writing.';

// the old one-call builder, kept for comparing against the two passes
async function singlePass(
  report: string,
  style: string,
  palette: string,
  colour: string,
  background: string,
  pick: { post: string; reply: string } | null,
): Promise<string> {
  const user = [
    'Report:',
    report,
    background ? `Background:\n${background}` : '',
    pick ? `Strongest reaction - Post: ${pick.post}\nReply: ${pick.reply}\n${PICK_NOTE}` : '',
    '',
    `The bot renders in ${style} style. Its palette is: ${palette}.`,
    colour ? `The repost signal says the colour should be: ${colour}.` : '',
    CONFIG.promptNotes ? `Standing note from the operator: ${CONFIG.promptNotes}` : '',
    '',
    'Write the image prompt now.',
  ]
    .filter(Boolean)
    .join('\n');
  const text = await askLocalModel(SYSTEM, user, 'prompt builder', 220);
  const raw = text.match(/PROMPT:\s*(.+)$/is)?.[1]?.trim() || text.trim();
  // The local model likes markdown; this string goes straight into a
  // text-to-image prompt where '**' and '*' become literal noise.
  return raw
    .replace(/^\s*[*_#>-]+\s*/gm, '')
    .replace(/[*_`"'“”]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function main() {
  const pickPath = process.argv.find((a) => a.startsWith('--pick='))?.split('=')[1];
  const pick = pickPath ? JSON.parse(await readFile(pickPath, 'utf8')) : null;
  say(`prompt builder - mode ${MODE}`);

  const reportPath = process.argv.find((a) => a.startsWith('--report='))?.split('=')[1];
  if (!reportPath) {
    console.error('need --report=<path to the analyst report>');
    process.exit(2);
  }
  const report = await readFile(reportPath, 'utf8');

  const style = report.match(/^style:\s*(.+)$/m)?.[1]?.trim() ?? 'Realistic';
  const palette = report.match(/^palette:\s*(.+)$/m)?.[1]?.trim() ?? '';
  const colour = report.match(/^colour:\s*(.+)$/m)?.[1]?.trim() ?? '';

  const background = pick ? await contextFor(`${pick.post} ${pick.reply}`) : '';

  const tone = report.match(/^tone:\s*(.+)$/m)?.[1]?.trim() ?? 'Neutral';
  const pickText = pick ? `${pick.post} ${pick.reply}` : '';
  let prompt = '';

  if (process.env.GMSTR_PROMPT_PASSES === '1') {
    prompt = await singlePass(report, style, palette, colour, background, pick);
  } else {
    const medium = await chooseMedium(tone, style);
    say(`look: ${medium} (${tone})`);
    const scene = await askLocalModel(
      SCENE_SYSTEM,
      [
        'Report:',
        report,
        background ? `Background:\n${background}` : '',
        pick ? `Strongest reaction (mood only, NOT the subject):\nPost: ${pick.post}\nReply: ${pick.reply}` : '',
        `Palette family: ${palette}.`,
        colour ? `The repost signal leans: ${colour}.` : '',
        CONFIG.promptNotes ? `Standing note from the operator: ${CONFIG.promptNotes}` : '',
        '',
        'Write the scene now.',
      ]
        .filter(Boolean)
        .join('\n'),
      'prompt scene',
      160,
    );
    const field = (k: string) => scene.match(new RegExp(`${k}:\\s*(.+)`, 'i'))?.[1]?.replace(/[*_`]/g, '').trim() ?? '';
    const sceneText = field('SCENE') || scene.replace(/\s+/g, ' ').trim();
    const mood = field('MOOD');
    const colours = field('COLOURS') || palette;

    // up to two tries: a render prompt must be detailed enough and must not
    // carry the picked exchange's words
    for (let attempt = 0; attempt < 2 && !prompt; attempt++) {
      const text = await askLocalModel(
        RENDER_SYSTEM,
        [
          `Scene: ${sceneText}`,
          mood ? `Mood: ${mood}` : '',
          `Medium: ${MEDIUMS[medium] ?? medium}`,
          `Colours: ${colours}`,
          '',
          'Write the render prompt now.',
        ]
          .filter(Boolean)
          .join('\n'),
        'prompt render',
        320,
      );
      const candidate = tidyPrompt(text.match(/PROMPT:\s*(.+)$/is)?.[1] ?? text);
      const n = wordCount(candidate);
      if (n >= 60 && n <= 140 && !(pickText && leaks(candidate, pickText))) prompt = candidate;
      else say(`render prompt rejected (${n} words${pickText && leaks(candidate, pickText) ? ', leaks the exchange' : ''})`);
    }
    // two bad tries: the scene itself, in the chosen medium, is still better than nothing
    if (!prompt) prompt = tidyPrompt(`${sceneText} ${MEDIUMS[medium] ?? medium}, colours ${colours}`);
  }
  // Flux has no negative prompt, so the ban has to be in the positive text.
  // 'signage' is deliberately not in it: signs in a scene are fine.
  // When the prompt does ask for a short text, it gets the lettering tricks and the tail
  // turns into "no OTHER text" so the two do not contradict each other.
  const lettered = withTextTricks(prompt);
  if (lettered) {
    say(`explicit text in the prompt: "${lettered.text}" - lettering tricks added`);
    prompt = `${lettered.prompt} ${NO_OTHER_TEXT}`;
  } else {
    prompt = `${prompt} ${NO_TEXT}`;
  }

  await mkdir(CONFIG.reportDir, { recursive: true });
  const path = join(CONFIG.reportDir, `gmstr-${MODE}-${Date.now()}-prompt.txt`);
  await writeFile(path, prompt);
  say(`prompt written: ${path}`);
  console.log('---PROMPT---');
  console.log(JSON.stringify({ path, prompt }));
  console.log('---END---');
  shutdown(0);
}

main().catch((e) => {
  console.error('[gmstr] prompt builder FAILED:', e);
  shutdown(1);
});
