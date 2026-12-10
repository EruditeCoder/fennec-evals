/**
 * The report as one HTML file with nothing to fetch: it opens from disk, attaches to a pull request and reads on a phone.
 * The report's data rides in a JSON block; the page's script draws it with textContent only, so nothing a tape said can run.
 *
 * A report holds outputs and tool inputs from the tapes: keep it where you keep the tapes.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import type { CheckReport } from './compare.ts';
import type { Report, Verdict } from './run.ts';

const asset = (name: string): string => readFileSync(new URL('./page/' + name, import.meta.url), 'utf8');

/** JSON that is safe inside a script element: no "<" survives, so no closing tag and no comment can be formed by the data */
/* U+2028 and U+2029 end a line in older script parsers, so they are written as escapes too (built from their code points: a raw one in this file would end the line here) */
const LINE_ENDS = new RegExp('[' + String.fromCharCode(0x2028, 0x2029) + ']', 'g');
export const safeJson = (v: unknown): string => JSON.stringify(v).replace(/</g, '\\u003c').replace(LINE_ENDS, c => '\\u' + c.charCodeAt(0).toString(16));

const escapeHtml = (s: string): string => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export function renderReport(r: Report): string {
  const title = (r.agent ?? 'Agent') + (r.variant ? ', ' + r.variant : '') + ' · fennec-evals';
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex">',
    '<title>' + escapeHtml(title) + '</title>',
    '<style>' + asset('page.css') + '</style>',
    '</head>',
    '<body>',
    '<header class="top"><span class="brand">fennec-evals</span><button class="pick" id="theme" type="button"></button></header>',
    '<main></main>',
    '<script type="application/json" id="data">' + safeJson(r) + '</script>',
    '<script>' + asset('page.js') + '</script>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

/** each verdict in the words a line of text uses */
export const VERDICT_WORDS: Record<Verdict, string> = { worse: 'worse', better: 'better', changed: 'changed', same: 'the same', left: 'left the tape', mismatch: 'not the recorded request', error: 'failed', skipped: 'not run' };

/** the run in one sentence: how many turns, and how many got each verdict */
export function totalsLine(r: Report): string {
  const v = r.totals.verdicts;
  const parts = (Object.keys(VERDICT_WORDS) as Verdict[]).filter(k => v[k]).map(k => v[k] + ' ' + VERDICT_WORDS[k]);
  return r.totals.tapes + ' turn' + (r.totals.tapes === 1 ? '' : 's') + ': ' + (parts.join(', ') || 'none') + '.';
}

/** one check as a phrase: what it did in the recording and what it does now */
export const checkPhrase = (k: CheckReport): string =>
  k.name + ': ' + (k.before ? 'passed' : 'failed') + ' in the recording, ' + (k.of === 0 ? 'no run finished' : k.of === 1 ? (k.passed ? 'passes now' : 'fails now') : 'passes ' + k.passed + ' of ' + k.of + ' now');

/* text from a tape or a config set into Markdown: no markup, no table cell break, one line */
const mdCell = (s: string): string => s.replace(/[\r\n]+/g, ' ').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!).replace(/([\\`*_|[\]])/g, '\\$1');

/** the report as a short Markdown summary: the totals, the cases that got worse or better with their checks, and where the page is */
export function renderMarkdown(r: Report, page?: string): string {
  const title = (r.agent ?? 'Agent') + (r.variant ? ', ' + r.variant : '') + (r.mode === 'exact' ? ' (exact replay)' : '');
  const lines = ['## fennec-evals: ' + mdCell(title), '', totalsLine(r)];
  if (r.totals.spent !== null && r.mode === 'live') lines.push('Spent $' + r.totals.spent.toFixed(4) + '.');
  const moved = r.cases.filter(c => c.verdict === 'worse' || c.verdict === 'better');
  lines.push('');
  if (moved.length) {
    lines.push('| Case | Verdict | Checks |', '| --- | --- | --- |');
    for (const c of [...moved.filter(c => c.verdict === 'worse'), ...moved.filter(c => c.verdict === 'better')]) {
      const changed = c.checks.filter(k => k.change === 'broke' || k.change === 'fixed' || k.change === 'flaky');
      lines.push('| ' + mdCell(c.id) + ' | ' + c.verdict + ' | ' + mdCell(changed.length ? changed.map(checkPhrase).join('; ') : c.why) + ' |');
    }
  } else lines.push('No case got worse or better.');
  if (page) lines.push('', 'Report: `' + page.replace(/`/g, '') + '`');
  return lines.join('\n') + '\n';
}

/** writes report.json, report.html and report.md into a folder and returns the page's path */
export function writeReport(r: Report, dir: string): string {
  const page = join(dir, 'report.html');
  mkdirSync(dirname(page), { recursive: true });
  writeFileSync(join(dir, 'report.json'), JSON.stringify(r, null, 2));
  writeFileSync(page, renderReport(r));
  writeFileSync(join(dir, 'report.md'), renderMarkdown(r, shortPath(page)));
  return page;
}

/* a path as a person in this folder would type it, or whole when it is somewhere else */
const shortPath = (p: string): string => { const rel = relative(process.cwd(), p); return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : p; };
