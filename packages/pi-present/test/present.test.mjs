import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadExtension } from '../../../test/load-extension.mjs';

const stub = new Proxy({}, { get: () => () => ({}) });
const { loadImage, default: extension } = loadExtension(fileURLToPath(new URL('../src/index.ts', import.meta.url)), {
  '@earendil-works/pi-tui': stub, typebox: { Type: stub },
});
const dir = mkdtempSync(join(tmpdir(), 'pi-present-'));
const file = (name, data) => { const p = join(dir, name); writeFileSync(p, data); return p; };
const PNG = Buffer.from('89504e470d0a1a0a0000', 'hex');

test('loadImage trusts magic bytes, not the extension', () => {
  assert.equal(loadImage(file('shot.txt', PNG)).mimeType, 'image/png');
  assert.match(loadImage(file('notes.png', '# hi')).error, /not a PNG/);
  assert.equal(loadImage(join(dir, 'nope')).error, 'file not found');
});

test('present returns one line; only the path rides in UI-only details', async () => {
  let tool;
  extension({ registerTool: t => { tool = t; } });
  const path = file('shot.png', PNG);
  const result = await tool.execute('1', { path: 'shot.png' }, undefined, undefined, { cwd: dir, mode: 'tui' });
  assert.equal(JSON.stringify(result), JSON.stringify({ content: [{ type: 'text', text: `Shown to the user: ${path}` }], details: { path } }));
  await assert.rejects(tool.execute('2', { path: 'nope' }, undefined, undefined, { cwd: dir, mode: 'tui' }), /file not found/);
});
