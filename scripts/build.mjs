// Builds dist/: the TypeScript compiled to JavaScript, plus the report page's stylesheet and script, which are read at run time.
import { execFileSync } from 'node:child_process';
import { cpSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
/* the compiler's own entry, read from its package.json: a script that runs under node on every platform, with no shell in between */
const ts = join(root, 'node_modules', 'typescript');
const bin = JSON.parse(readFileSync(join(ts, 'package.json'), 'utf8')).bin;
const tsc = join(ts, typeof bin === 'string' ? bin : bin.tsc);

rmSync(join(root, 'dist'), { recursive: true, force: true });
execFileSync(process.execPath, [tsc, '-p', join(root, 'tsconfig.build.json')], { stdio: 'inherit' });
cpSync(join(root, 'src', 'page'), join(root, 'dist', 'page'), { recursive: true });
