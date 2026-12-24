import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as tui from '@earendil-works/pi-tui';
import { loadExtension } from '../../../test/load-extension.mjs';
import { EventEmitter } from 'node:events';
// pi.events: synchronous emit, handlers return an unsubscribe.
const bus = () => { const e = new EventEmitter(); return { emit: (c, d) => e.emit(c, d), on: (c, h) => { e.on(c, h); return () => e.off(c, h); } }; };

const theme = { fg: (_token, text) => text, bold: text => text };
const stubs = {
  '@earendil-works/pi-coding-agent': { AssistantMessageComponent: class { updateContent() {} }, ToolExecutionComponent: class {}, keyHint: (_key, label) => `Ctrl+O ${label}` },
  '@earendil-works/pi-tui': tui,
};
const load = () => loadExtension(new URL('../src/index.ts', import.meta.url), stubs, { setInterval: () => 1, clearInterval: () => {} });

function agentDir(config) {
  const dir = mkdtempSync(join(tmpdir(), 'compact-tools-'));
  process.env.PI_CODING_AGENT_DIR = dir;
  if (config !== undefined) {
    mkdirSync(join(dir, 'extensions'));
    writeFileSync(join(dir, 'extensions', 'compact-tools.json'), typeof config === 'string' ? config : JSON.stringify(config));
  }
  return join(dir, 'extensions', 'compact-tools.json');
}

test('a missing config is created once with $schema and the defaults; an existing one is kept', () => {
  const m = load();
  const file = agentDir();
  m.loadToolSpecs(file);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { $schema: m.SCHEMA_URL, tools: {} });
  writeFileSync(file, '{"tools":{"bash":{"label":["x","y","z"]}}}');
  assert.deepEqual([...m.loadToolSpecs(file).specs.bash.label], ['x', 'y', 'z']);
  assert.equal(readFileSync(file, 'utf8'), '{"tools":{"bash":{"label":["x","y","z"]}}}');
});

test('schema properties match the default config keys plus $schema', () => {
  const m = load();
  const schema = JSON.parse(readFileSync(new URL('../schemas/compact-tools.schema.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(schema.properties).sort(), [...Object.keys(m.DEFAULT_CONFIG), '$schema'].sort());
  assert.equal(schema.$id, m.SCHEMA_URL);
});

test('user entries merge over built-ins field by field; a broken file keeps the built-ins', () => {
  const m = load();
  const merged = m.loadToolSpecs(agentDir({ tools: { bash: { topLevel: true } } })).specs.bash;
  assert.equal(merged.topLevel, true);
  assert.equal(merged.label.join(), 'ran,command,commands', 'unlisted fields keep the built-in value');
  const broken = m.loadToolSpecs(agentDir('{ not json'));
  assert.equal(broken.specs.bash.label.join(), 'ran,command,commands');
  assert.match(broken.error, /compact-tools: ignoring .*compact-tools\.json/);
});

test('built-ins name only host tools; other packages\' tools come from user config', () => {
  const m = load();
  const { specs } = m.loadToolSpecs(agentDir({ tools: {} }));
  assert.deepEqual([...Object.keys(specs)].sort(), ['bash', 'codemode', 'edit', 'find', 'grep', 'ls', 'powershell', 'read', 'write']);
});

test('subject templates: first filled template wins, arrays join, counts take a noun', () => {
  const { subjectText } = load();
  const recall = ['{refs} {query}', 'history'];
  assert.equal(subjectText(recall, { refs: ['#12', '#14'], query: 'auth' }), '#12, #14 auth');
  assert.equal(subjectText(recall, { query: 'auth' }), 'auth');
  assert.equal(subjectText(recall, {}), 'history');
  const ask = ['{title}', '{#questions:question:questions}'];
  assert.equal(subjectText(ask, { title: '', questions: [{}] }), '1 question');
  assert.equal(subjectText(ask, { questions: [{}, {}] }), '2 questions');
  assert.equal(subjectText(['{path}'], {}), undefined);
});

test('a configured external tool (recall) gets a closed top-level row, a subject and a fold rule', t => {
  agentDir({ tools: { recall: {
    label: ['recalled', 'lookup', 'lookups'], subject: ['{refs} {query}', 'history'],
    topLevel: true, open: false, foldWhen: { text: '^No session file' },
  } } });
  const hooks = {};
  const branch = [];
  let resolver;
  load().default({ on: (name, handler) => { hooks[name] = handler; }, events: bus(), registerToolRenderer: fn => { resolver = fn; }, getSettings: () => ({}) });
  hooks.session_start({}, { sessionManager: { getSessionId: () => 'recall', getLeafId: () => branch.at(-1)?.id, getBranch: () => branch } });
  t.after(() => hooks.session_shutdown?.());
  const calls = [
    ['r1', { refs: '#12', query: 'auth' }, 'RECALL BODY'],
    ['r2', { query: 'gone' }, 'No session file available.'],
  ];
  branch.push({ type: 'message', id: '0', message: { role: 'user', content: 'go' } });
  branch.push({ type: 'message', id: '1', message: { role: 'assistant', content: calls.map(([id, args]) => ({ type: 'toolCall', id, name: 'recall', arguments: args })) } });
  const ctx = id => ({ toolCallId: id, [Symbol.for('compact-tools.tuiContext')]: true, expanded: false, isPartial: false, isError: false, executionStarted: true, invalidate() {} });
  const r = resolver('recall', () => undefined);
  for (const [id, args, text] of calls) {
    r.renderCall(args, theme, ctx(id));
    r.renderResult({ content: [{ type: 'text', text }] }, { isPartial: false, expanded: false }, theme, ctx(id));
  }
  const card = r.renderCall(calls[0][1], theme, ctx('r1')).render(90).join('\n');
  assert.match(card, /Recalled 2 lookups/, card);
  assert.match(card, /recall: #12 auth/, 'the header stays visible while the card is folded');
  assert.doesNotMatch(card, /RECALL BODY/, 'open: false starts the row closed');
  assert.doesNotMatch(card, /recall: gone/, 'foldWhen keeps the error a folded child');
  // Outside a card (no TUI context) the call row uses the subject, not raw JSON.
  assert.equal(r.renderCall({ refs: '#12', query: 'auth' }, theme, {}).render(90).join('').trim(), 'recall #12 auth');
});
