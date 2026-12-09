/**
 * The report as one HTML file with nothing to fetch: it opens from disk, attaches to a pull request and reads on a phone.
 * The report's data rides in a JSON block; the page's script draws it with textContent only, so nothing a tape said can run.
 *
 * A report holds outputs and tool inputs from the tapes: keep it where you keep the tapes.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Report } from './run.ts';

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

/** writes report.json and report.html into a folder and returns the page's path */
export function writeReport(r: Report, dir: string): string {
  const page = join(dir, 'report.html');
  mkdirSync(dirname(page), { recursive: true });
  writeFileSync(join(dir, 'report.json'), JSON.stringify(r, null, 2));
  writeFileSync(page, renderReport(r));
  return page;
}
