/**
 * Between the analyst and everything else: the audit.
 *
 * One job: check the analyst's report against the notes it was written from
 * and cut whatever the notes do not support. The analyst may be a wilder model
 * (Revenant); the auditor is the careful one (llmModel, Mistral). It never
 * sees the image or the jokes, only the notes and the report.
 *
 *   pnpm exec tsx scripts/gmstr-audit.ts --mode gm --report=<report.md> --notes=<notes.txt>
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { CONFIG, askLocalModel, parseMode, say, shutdown } from './lib/gmstr-core';

const MODE = parseMode();

const SYSTEM = [
  'You are a strict fact-checker for a Nostr news report.',
  'You get the NOTES the report was written from and the REPORT.',
  'Check every key point and the summary against the notes.',
  'Remove or fix anything the notes do not support: invented facts, wrong numbers, wrong names, things nobody said.',
  'Do not add anything new. Do not write jokes. Keep it plain.',
  '',
  'Output exactly:',
  '',
  'KEY POINTS:',
  '- three to six short bullets, only what the notes support',
  'SUMMARY: one or two plain, factual sentences, max 220 characters',
  'REMOVED: what you cut or fixed, in a few words, or none',
].join('\n');

async function main() {
  const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
  const reportPath = arg('report');
  const notesPath = arg('notes');
  if (!reportPath || !notesPath) {
    console.error('need --report=<path> and --notes=<path>');
    process.exit(2);
  }
  const report = await readFile(reportPath, 'utf8');
  const notes = await readFile(notesPath, 'utf8');
  say(`audit - mode ${MODE}`);

  const agentOutput = report.split('## agent output')[1]?.trim() ?? report;
  const text = await askLocalModel(SYSTEM, `NOTES:\n${notes}\n\nREPORT:\n${agentOutput}`, 'audit', 400, 0.2);

  const keyPoints = text.match(/KEY POINTS:\**\s*([\s\S]*?)\n\s*\**SUMMARY/i)?.[1]?.replace(/\*/g, '').trim();
  const summary = text
    .match(/SUMMARY:\**\s*(.+?)(?:\n\s*\**REMOVED|$)/is)?.[1]
    ?.replace(/[*_`"“”]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const removed = text.match(/REMOVED:\**\s*(.+)/i)?.[1]?.replace(/\*/g, '').trim() ?? '';
  if (!keyPoints || !summary) {
    // an audit that cannot be read must not replace a report: keep the original
    say('audit unreadable - keeping the analyst report');
    shutdown(5);
  }

  // same file, same header (style, palette, colour for the prompt builder), audited body
  const header = report.split('## agent output')[0];
  const tone = agentOutput.match(/^\s*\**TONE:\**.*$/im)?.[0] ?? '';
  const theme = agentOutput.match(/^\s*\**THEME:\**.*$/im)?.[0] ?? '';
  const subject = agentOutput.match(/^\s*\**SUBJECT:\**.*$/im)?.[0] ?? '';
  const body = [tone, theme, subject, 'KEY POINTS:', keyPoints, `SUMMARY: ${summary}`].filter(Boolean).join('\n');
  const audited = `${header}## agent output\n${body}`;

  await mkdir(CONFIG.reportDir, { recursive: true });
  const path = join(CONFIG.reportDir, `gmstr-${MODE}-${Date.now()}-report-audited.md`);
  await writeFile(path, audited);
  say(`audit written: ${path} (removed: ${removed || 'none'})`);
  console.log('---AUDIT---');
  console.log(JSON.stringify({ path, summary, removed, report: audited }));
  console.log('---END---');
  shutdown(0);
}

main().catch((e) => {
  console.error('[gmstr] audit FAILED:', e);
  shutdown(1);
});
