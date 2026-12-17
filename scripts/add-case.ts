/**
 * Unpacks a debug bundle (saved from the review screen) into tests/cases/<name>/, where it runs
 * with every `npm test`. Usage: npm run add-case path/to/bundle.zip [case-name]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzip } from '../src/engine/zip';

const [zipPath, nameArg] = process.argv.slice(2);
if (!zipPath) {
  console.error('Usage: npm run add-case path/to/bundle.zip [case-name]');
  process.exit(1);
}
const entries = unzip(new Uint8Array(readFileSync(zipPath)));
const bundleEntry = entries.find((e) => e.name === 'bundle.json');
if (!bundleEntry) {
  console.error('Not a stitch debug bundle: bundle.json is missing');
  process.exit(1);
}
const name = (nameArg ?? basename(zipPath, '.zip')).replace(/[^a-z0-9._-]+/gi, '-');
const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'cases', name);
for (const e of entries) {
  const out = join(root, e.name);
  if (!out.startsWith(root)) throw new Error(`Refusing to write outside the case folder: ${e.name}`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, e.data);
}
console.log(`Added tests/cases/${name} (${entries.length - 1} files). Run npm test.`);
