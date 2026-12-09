import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadExtension } from '../../../test/load-extension.mjs';

const SCHEMA_URL = 'https://raw.githubusercontent.com/saifymatteo/pi-extensions/main/packages/pi-stamp/schemas/stamp.schema.json';
const load = dir => loadExtension(new URL('../src/index.ts', import.meta.url), {}, {
  process: { ...process, env: { PI_CODING_AGENT_DIR: dir } },
});

test('formatStamp: 24h and 12h clocks, reply time, and a date on other days', () => {
  const { formatStamp } = load(tmpdir());
  const at = new Date(2026, 11, 9, 14, 32, 8).getTime();
  const now = new Date(2026, 11, 9, 20);
  assert.equal(formatStamp({ timestamp: at }, { clock: '24h', showDuration: true }, now), '14:32:08');
  assert.equal(formatStamp({ timestamp: at, durationMs: 3240 }, { clock: '12h', showDuration: true }, now), '2:32:08 PM · 3.2s');
  assert.equal(formatStamp({ timestamp: at, durationMs: 125_000 }, { clock: '24h', showDuration: true }, now), '14:32:08 · 2m 05s');
  assert.equal(formatStamp({ timestamp: at, durationMs: 3240 }, { clock: '24h', showDuration: false }, now), '14:32:08');
  assert.equal(formatStamp({ timestamp: new Date(2026, 11, 9, 0, 5).getTime() }, { clock: '12h', showDuration: true }, now), '12:05:00 AM');
  assert.equal(formatStamp({ timestamp: at }, { clock: '24h', showDuration: true }, new Date(2026, 11, 10)), '2026-12-09 14:32:08');
});

test('missing config is created once with $schema and defaults; an existing file is kept', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-stamp-create-'));
  const { ensureConfig, readConfig } = load(dir);
  const path = join(dir, 'extensions', 'stamp.json');
  ensureConfig();
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { $schema: SCHEMA_URL, clock: '24h', showDuration: true });
  writeFileSync(path, '{"clock":"12h","showDuration":"bad"}');
  ensureConfig();
  assert.equal(readFileSync(path, 'utf8'), '{"clock":"12h","showDuration":"bad"}');
  assert.deepEqual({ ...readConfig() }, { clock: '12h', showDuration: true });
});

test('schema properties match the default config keys plus $schema', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-stamp-schema-'));
  load(dir).ensureConfig();
  const created = JSON.parse(readFileSync(join(dir, 'extensions', 'stamp.json'), 'utf8'));
  const schema = JSON.parse(readFileSync(new URL('../schemas/stamp.schema.json', import.meta.url), 'utf8'));
  assert.equal(schema.$id, SCHEMA_URL);
  assert.deepEqual(Object.keys(schema.properties).sort(), Object.keys(created).sort());
});

test('two stamps per prompt: prompt time after its attachments, finish time plus total at agent_end', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-stamp-flow-'));
  const handlers = {};
  const entries = [];
  load(dir).default({
    on: (event, fn) => { handlers[event] = fn; },
    appendEntry: (type, data) => entries.push({ type, data }),
    registerEntryRenderer() {}, registerCommand() {},
  });
  handlers.session_start({}, { mode: 'tui' });
  const promptAt = Date.now() - 5000;
  handlers.message_end({ message: { role: 'user', timestamp: promptAt } });
  handlers.message_start({ message: { role: 'custom' } }); // an attachment message
  assert.equal(entries.length, 0, 'prompt stamp waits for the first assistant message');
  for (const timestamp of [promptAt + 1, promptAt + 2]) {
    handlers.message_start({ message: { role: 'assistant', timestamp } });
    handlers.message_end({ message: { role: 'assistant', timestamp } });
  }
  handlers.message_end({ message: { role: 'user', timestamp: promptAt + 3 } }); // steering keeps the first time
  assert.equal(entries.length, 1, 'one prompt stamp, not one per message');
  assert.equal(entries[0].type, 'stamp');
  assert.equal(entries[0].data.timestamp, promptAt);
  assert.equal(entries[0].data.durationMs, undefined);
  handlers.agent_end();
  assert.equal(entries.length, 2);
  assert.ok(entries[1].data.timestamp >= promptAt + 5000, 'finish time');
  assert.ok(entries[1].data.durationMs >= 5000, 'total time');
  handlers.agent_end();
  assert.equal(entries.length, 2, 'a run without a new prompt adds nothing');

  handlers.message_end({ message: { role: 'user', timestamp: promptAt } });
  handlers.agent_end(); // aborted before any reply: both rows still appear
  assert.equal(entries.length, 4);

  handlers.session_start({}, { mode: 'rpc' });
  handlers.message_end({ message: { role: 'user', timestamp: promptAt } });
  handlers.message_start({ message: { role: 'assistant' } });
  handlers.agent_end();
  assert.equal(entries.length, 4, 'no stamps outside the TUI');
});
