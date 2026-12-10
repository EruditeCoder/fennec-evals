// Stops with a plain sentence when Node is too old, before anything else runs: the source is TypeScript that only Node 24 and later
// run as it is, and an older Node fails on it with an error that does not say why. Plain JavaScript on purpose, so any Node reads it.
// Run: node scripts/node-check.mjs (npm runs it before the tests and the example)
var NEEDS = 24;
var major = Number(String(process.versions.node).split('.')[0]);
if (!(major >= NEEDS)) {
  process.stderr.write('fennec-evals needs Node ' + NEEDS + ' or later (this is ' + process.version + ').\n');
  process.exit(1);
}
