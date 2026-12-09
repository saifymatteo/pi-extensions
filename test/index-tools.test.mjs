import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadExtension } from './load-extension.mjs';

const kit = loadExtension(fileURLToPath(new URL('../lib/pi-kit/src/index-tools.ts', import.meta.url)));

test('nestedIndexes finds sub-project indexes and skips vendor dirs', () => {
  const root = mkdtempSync(join(tmpdir(), 'kit-'));
  for (const d of ['.codegraph', 'projects/api/.codegraph', 'projects/web/.codegraph', 'vendor/pkg/.codegraph', 'projects/docs']) mkdirSync(join(root, d), { recursive: true });
  assert.deepEqual([...kit.nestedIndexes(root, '.codegraph')], ['projects/api', 'projects/web']);
  assert.match(kit.nestedIndexHint(['projects/api'], 'codegraph_explore'), /projects\/api.*path=/);
  assert.equal(kit.nestedIndexHint([], 'codegraph_explore'), '');
});

test('capOutput cuts long lines and total size, and says so', () => {
  assert.equal(kit.capOutput('a\nb', 100), 'a\nb');
  const out = kit.capOutput(`${'x'.repeat(1000)}\n${'y\n'.repeat(500)}`, 300, 50);
  assert.ok(out.length < 400);
  assert.ok(out.startsWith(`${'x'.repeat(50)}…`));
  assert.match(out, /Output capped: \d+ of 502 lines/);
});
