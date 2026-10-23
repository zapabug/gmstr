/**
 * Benchmark the voice across local models, one model at a time.
 *
 * The card holds one model (router --models-max 1), so each model runs through
 * ALL the picks before the next is requested: four loads, not one per joke.
 * Output is the drafts side by side, for a human to read - the 8B judge is not
 * trusted for this.
 *
 *   bun run scripts/gmstr-bench.ts --models=a,b,c --picks=p1.json,p2.json,p3.json
 */

import { readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? '';
const models = arg('models').split(',').filter(Boolean);
const picks = arg('picks').split(',').filter(Boolean);
const summary = arg('summary') || 'x';
const out = arg('out') || '/tmp/gmstr-bench.md';
const voice = join(dirname(fileURLToPath(import.meta.url)), 'gmstr-voice.ts');
const bun = join(process.env.HOME ?? '', '.bun/bin/bun');

const results: Record<string, string[][]> = {};
for (const model of models) {
  console.log(`\n=== ${model}`);
  results[model] = [];
  for (const pick of picks) {
    const r = spawnSync(bun, ['run', voice, '--mode=gm', `--summary=${summary}`, `--pick=${pick}`], {
      env: { ...process.env, LLM_MODEL: model },
      encoding: 'utf8',
      timeout: 600_000,
    });
    const m = r.stdout.match(/---VOICE---\n([\s\S]*?)\n---END---/);
    const drafts: string[] = m ? (JSON.parse(m[1]).drafts ?? []) : [`(failed: ${r.stderr.slice(-200)})`];
    results[model].push(drafts);
    console.log(`  ${pick.split('/').pop()}: ${drafts.length} drafts`);
  }
}

let md = '# voice benchmark\n';
for (const [i, pick] of picks.entries()) {
  const p = JSON.parse(await readFile(pick, 'utf8'));
  md += `\n## exchange ${i + 1}\n**post:** ${p.post}\n\n**reply:** ${p.reply}\n`;
  for (const model of models) {
    md += `\n### ${model}\n${results[model][i].map((d, n) => `${n + 1}. ${d}`).join('\n')}\n`;
  }
}
await writeFile(out, md);
console.log(`\nwritten: ${out}`);
