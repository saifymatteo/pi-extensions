import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadExtension } from '../../../test/load-extension.mjs';

const stub = new Proxy({}, { get: () => () => ({}) });
const photon = createRequire(import.meta.url)('@silvia-odwyer/photon-node');
const { loadImage, imageStrips, default: extension } = loadExtension(fileURLToPath(new URL('../src/index.ts', import.meta.url)), {
  '@earendil-works/pi-tui': stub, typebox: { Type: stub },
  '@earendil-works/pi-coding-agent': { convertToPng: async (data) => ({ data, mimeType: 'image/png' }) },
  '@silvia-odwyer/photon-node': photon,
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

test('a tall image of any format becomes 4-row strips that rebuild the original pixels', async () => {
  // 3x40 RGBA gradient; cells 3x2px at 1 column make a 4-row strip 8px tall.
  const width = 3, height = 40, pixels = new Uint8Array(width * height * 4).map((_, i) => (i * 37) & 0xff);
  const source = new photon.PhotonImage(pixels, width, height);
  const cell = { widthPx: 3, heightPx: 2 };
  for (const [mime, bytes] of [['image/png', source.get_bytes()], ['image/webp', source.get_bytes_webp()]]) {
    const strips = await imageStrips(Buffer.from(bytes).toString('base64'), mime, 1, cell);
    const decoded = strips.map(s => photon.PhotonImage.new_from_byteslice(new Uint8Array(Buffer.from(s, 'base64'))));
    assert.equal(decoded.map(d => d.get_height()).join(), '8,8,8,8,8', mime);
    if (mime === 'image/png') assert.ok(Buffer.concat(decoded.map(d => d.get_raw_pixels())).equals(Buffer.from(pixels)));
  }
  assert.equal(await imageStrips(Buffer.from(source.get_bytes()).toString('base64'), 'image/png', 1, { widthPx: 3, heightPx: 20 }), undefined, 'fits in one strip');
});
