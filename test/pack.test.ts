import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/* The package as a user gets it: packed (which builds dist/), installed from the tarball into an empty project, and run. Zero
   dependencies, so the install needs no network. The mutation runner skips this one: it tests the packaging, not src/, and it is
   the slow test. */
const root = join(import.meta.dirname, '..');
const skip = process.env.FENNEC_EVALS_SKIP_PACK ? 'the mutation runner skips the packaging test' : false;

const npm = (args: string[], cwd: string): SpawnSyncReturns<string> => {
  /* under "npm test" the npm that runs the tests runs these too; otherwise the one on the PATH */
  const cliJs = process.env.npm_execpath;
  return cliJs && /npm-cli\.[cm]?js$/.test(cliJs)
    ? spawnSync(process.execPath, [cliJs, ...args], { cwd, encoding: 'utf8' })
    : spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { cwd, encoding: 'utf8', shell: process.platform === 'win32' });
};

test('the packed package installs offline, runs its bin, and carries the report page and the tape schema', { skip, timeout: 240_000 }, () => {
  const packs = mkdtempSync(join(tmpdir(), 'fennec-evals-pack-')), app = mkdtempSync(join(tmpdir(), 'fennec-evals-install-'));
  try {
    const packed = npm(['pack', '--pack-destination', packs], root);
    assert.equal(packed.status, 0, packed.stderr);
    const tgz = readdirSync(packs).filter(f => f.endsWith('.tgz'));
    assert.equal(tgz.length, 1, 'npm pack wrote ' + tgz.length + ' tarballs');

    writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'pack-check', version: '0.0.0', private: true, type: 'module' }));
    const installed = npm(['install', '--offline', '--no-audit', '--no-fund', join(packs, tgz[0]!)], app);
    assert.equal(installed.status, 0, installed.stderr);
    const here = join(app, 'node_modules', 'fennec-evals');
    const manifest = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')) as { version: string; bin: Record<string, string> };
    for (const f of ['dist/page/page.js', 'dist/page/page.css', 'schema/tape.v1.schema.json', 'dist/cli.js', 'dist/index.js', 'dist/index.d.ts', 'LICENSE', 'README.md']) {
      assert.ok(existsSync(join(here, f)), f + ' is not in the installed package');
    }
    assert.ok(!existsSync(join(here, 'src')) && !existsSync(join(here, 'test')), 'the package carries its source or its tests');

    const bin = join(here, manifest.bin['fennec-evals']!);
    const v = spawnSync(process.execPath, [bin, '--version'], { cwd: app, encoding: 'utf8' });
    assert.deepEqual([v.status, v.stdout], [0, manifest.version + '\n']);

    /* the library and its package.json resolve by name */
    const lib = spawnSync(process.execPath, ['--input-type=module', '-e', "const m = await import('fennec-evals'); const p = (await import('fennec-evals/package.json', { with: { type: 'json' } })).default; console.log(typeof m.runEvals, typeof m.renderMarkdown, p.name);"], { cwd: app, encoding: 'utf8' });
    assert.deepEqual([lib.status, lib.stdout, lib.stderr], [0, 'function function fennec-evals\n', '']);

    /* a .ts config on a Node that does not strip types is refused with the reason */
    writeFileSync(join(app, 'fennec.config.ts'), 'export default { turn: async () => 1 };\n');
    const ts = spawnSync(process.execPath, ['--no-experimental-strip-types', bin, 'run'], { cwd: app, encoding: 'utf8' });
    assert.equal(ts.status, 2);
    assert.match(ts.stderr, /could not be loaded: a \.ts config needs Node 24 or later with type stripping on/);
  } finally {
    rmSync(packs, { recursive: true, force: true });
    rmSync(app, { recursive: true, force: true });
  }
});
