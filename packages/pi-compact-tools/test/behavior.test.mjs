import test from 'node:test';
import assert from 'node:assert/strict';
import * as tui from '@earendil-works/pi-tui';
import { loadExtension } from '../../../test/load-extension.mjs';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
// pi.events: synchronous emit, handlers return an unsubscribe.
const bus = () => { const e = new EventEmitter(); return { emit: (c, d) => e.emit(c, d), on: (c, h) => { e.on(c, h); return () => e.off(c, h); } }; };

// Loading the extension creates compact-tools.json; keep it out of the real agent dir.
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), 'compact-tools-'));

const theme = { fg: (_token, text) => text, bold: text => text };
const assistant = content => ({ role: 'assistant', content });
const call = id => ({ type: 'toolCall', id, name: 'bash', arguments: { command: id } });
const user = text => ({ role: 'user', content: text });

function harness(t) {
  const hooks = {};
  const branch = [];
  let resolver;
  let activity;
  const invalidated = [];
  const events = bus();
  const extension = loadExtension(new URL('../src/index.ts', import.meta.url), {
    '@earendil-works/pi-coding-agent': {
      AssistantMessageComponent: class { updateContent() {} },
      ToolExecutionComponent: class {},
      keyHint: (_key, label) => `Ctrl+O ${label}`,
    },
    '@earendil-works/pi-tui': tui,
  }, {
    // No wall-clock animation needed to check card ownership.
    setInterval: fn => { activity = fn; return 1; },
    clearInterval: () => { activity = undefined; },
  });
  extension.default({
    on: (name, handler) => { hooks[name] = handler; },
    events,
    registerToolRenderer: fn => { resolver = fn; },
    getSettings: () => ({}),
  });
  const emit = (name, message) => hooks[name]?.({ message });
  hooks.session_start({}, { sessionManager: {
    getSessionId: () => 'test',
    getLeafId: () => branch.at(-1)?.id,
    getBranch: () => branch,
  } });
  t.after(() => emit('session_shutdown'));
  const persist = message => branch.push({ type: 'message', id: String(branch.length), message });
  const render = id => resolver('bash', () => undefined).renderCall({ command: id }, theme, {
    toolCallId: id, [Symbol.for('compact-tools.tuiContext')]: true,
    expanded: false, isPartial: false, invalidate: () => invalidated.push(id),
  }).render(90).join('\n');
  return { emit, persist, render, invalidated, tick: () => activity?.(), resolver: (...args) => resolver(...args), events };
}

test('new request thinking does not appear in the previous tool card', t => {
  const h = harness(t);
  h.persist(user('first request'));
  h.persist(assistant([call('old')]));
  h.emit('agent_end');
  const before = h.render('old');
  assert.match(before, /Ran 1 command/);

  h.emit('agent_start');
  h.emit('message_start', user('second request'));
  h.persist(user('second request'));
  h.emit('message_start', assistant([]));
  h.emit('message_update', assistant([{ type: 'thinking', thinking: 'NEW REQUEST THOUGHT' }]));
  assert.equal(h.render('old'), before, 'previous card must not show new request activity');
});

test('new tool calls stay below the user boundary, live and persisted', t => {
  const h = harness(t);
  h.persist(user('first request'));
  h.persist(assistant([call('old')]));
  const before = h.render('old');
  h.emit('agent_start');
  h.emit('message_start', user('second request'));
  h.persist(user('second request'));
  h.emit('message_start', assistant([]));
  h.emit('message_update', assistant([call('new')]));
  assert.match(h.render('new'), /Ran 1 command/);
  assert.equal(h.render('old'), before);
  h.persist(assistant([call('new')]));
  assert.match(h.render('new'), /Ran 1 command/, 'persisted/live duplicate must not count twice');
  h.emit('agent_end');
  assert.match(h.render('new'), /Ran 1 command/);
  assert.equal(h.render('old'), before);
});

test('a steering user boundary stops previous card activity before persistence', t => {
  const h = harness(t);
  h.persist(user('first request'));
  h.persist(assistant([call('old')]));
  const before = h.render('old');
  h.emit('agent_start');
  h.emit('message_start', assistant([{ type: 'thinking', thinking: 'OLD THOUGHT' }]));
  assert.match(h.render('old'), /OLD THOUGHT/);
  h.emit('message_start', user('steering request'));
  assert.equal(h.render('old'), before);
  h.invalidated.length = 0;
  h.tick();
  assert.equal(h.invalidated.length, 0, 'old card animation stops at the pending boundary');
  h.persist(user('steering request'));
  h.emit('message_start', assistant([]));
  h.emit('message_update', assistant([call('new')]));
  assert.match(h.render('new'), /Ran 1 command/);
  assert.equal(h.render('old'), before);
  h.invalidated.length = 0;
  h.tick();
  assert.deepEqual(h.invalidated, ['new'], 'animation now belongs to the new card');
});

test('assistant text ends the active card while thinking alone preserves it', t => {
  const h = harness(t);
  h.persist(user('request'));
  h.persist(assistant([call('first')]));
  const before = h.render('first');
  h.emit('agent_start');
  h.emit('message_start', assistant([]));
  h.emit('message_update', assistant([{ type: 'thinking', thinking: 'SAME REQUEST' }]));
  assert.match(h.render('first'), /SAME REQUEST/);
  h.emit('message_update', assistant([
    { type: 'thinking', thinking: 'SAME REQUEST' },
    { type: 'text', text: 'Visible response' },
  ]));
  assert.equal(h.render('first'), before);
});

test('consecutive tool-only assistant messages still share one card', t => {
  const h = harness(t);
  h.persist(user('request'));
  h.persist(assistant([call('first')]));
  h.emit('message_start', assistant([]));
  h.emit('message_update', assistant([call('second')]));
  assert.match(h.render('first'), /Ran 2 commands/);
  assert.equal(h.render('second'), '');
});

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

test('top-level rows follow call order: skills, failures and presented images', t => {
  const hooks = {};
  const branch = [];
  let resolver;
  // Other packages' tools get their rows from user config (the snippets in their READMEs).
  const dir = mkdtempSync(join(tmpdir(), 'compact-tools-'));
  mkdirSync(join(dir, 'extensions'));
  writeFileSync(join(dir, 'extensions', 'compact-tools.json'), JSON.stringify({ tools: {
    present: { topLevel: true, subject: ['{path}'], summary: 'images' },
    ask_user: { label: ['asked', 'question form', 'question forms'], topLevel: true, subject: ['{title}', '{#questions:question:questions}'], foldWhen: { 'details.status': '^queued$' } },
  } }));
  const previousDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => { process.env.PI_CODING_AGENT_DIR = previousDir; });
  const extension = loadExtension(new URL('../src/index.ts', import.meta.url), {
    '@earendil-works/pi-coding-agent': { AssistantMessageComponent: class { updateContent() {} }, ToolExecutionComponent: class {}, keyHint: (_key, label) => `Ctrl+O ${label}` },
    '@earendil-works/pi-tui': tui,
  }, { setInterval: () => 1, clearInterval: () => {} });
  extension.default({ on: (name, handler) => { hooks[name] = handler; }, events: bus(), registerToolRenderer: fn => { resolver = fn; }, getSettings: () => ({}) });
  hooks.session_start({}, { sessionManager: { getSessionId: () => 'order', getLeafId: () => branch.at(-1)?.id, getBranch: () => branch } });
  t.after(() => hooks.session_shutdown?.());
  const calls = [
    ['s1', 'read', { path: '/skills/alpha/SKILL.md' }, 'skill text', false],
    ['b1', 'bash', { command: 'false' }, 'exit 1: boom', true],
    ['p1', 'present', { path: '/tmp/shot.png' }, 'Shown to the user: /tmp/shot.png', false],
    ['s2', 'read', { path: '/skills/beta/SKILL.md' }, 'skill text', false],
    ['a1', 'ask_user', { title: 'Deploy plan', questions: [{ id: 'q' }] }, 'answers', false],
    ['a2', 'ask_user', { title: 'Queued plan', questions: [{ id: 'q' }] }, 'queued', false],
  ];
  branch.push({ type: 'message', id: '0', message: user('go') });
  branch.push({ type: 'message', id: '1', message: assistant(calls.map(([id, name, args]) => ({ type: 'toolCall', id, name, arguments: args }))) });
  const own = { renderResult: () => new tui.Text('IMAGE BODY', 0, 0) };
  const clicks = [];
  const askOwn = { renderResult: () => ({ render: () => ['ANSWER BODY'], invalidate() {}, handleMouse: event => { clicks.push(event.y); return { handled: true }; } }) };
  const ctx = (id, isError) => ({ toolCallId: id, [Symbol.for('compact-tools.tuiContext')]: true, expanded: false, isPartial: false, isError, executionStarted: true, invalidate() {} });
  for (const [id, name, args, text, isError] of calls) {
    const r = resolver(name, () => name === 'present' ? own : name === 'ask_user' ? askOwn : undefined);
    r.renderCall(args, theme, ctx(id, isError));
    const picture = id === 'a1' ? [{ type: 'image', data: PNG_1PX, mimeType: 'image/png' }] : [];
    r.renderResult({ content: [{ type: 'text', text }, ...picture], details: id === 'a2' ? { status: 'queued' } : {} }, { isPartial: false, expanded: false }, theme, ctx(id, isError));
  }
  const card = resolver('read', () => undefined).renderCall(calls[0][2], theme, ctx('s1', false)).render(90).join('\n');
  const at = pattern => card.search(pattern);
  assert.ok(at(/Skills: alpha/) < at(/bash: exit 1: boom/), card);
  assert.ok(at(/bash: exit 1: boom/) < at(/present: \/tmp\/shot\.png/), card);
  assert.ok(at(/IMAGE BODY/) < at(/Skills: beta/), card);
  assert.match(card, /Ran 1 command, asked 2 question forms, showed 1 image/);
  // Answers stay visible while the card is folded.
  assert.ok(at(/Skills: beta/) < at(/ask_user: Deploy plan/), card);
  assert.ok(at(/ask_user: Deploy plan/) < at(/ANSWER BODY/), card);
  // A background receipt holds no answers, so it stays folded.
  assert.equal(at(/Queued plan/), -1, card);
  // ask_user draws its own picture rows; the card adds none and passes clicks through.
  assert.equal(at(/Image #1/), -1, card);
  const lines = card.split('\n');
  const component = resolver('read', () => undefined).renderCall(calls[0][2], theme, ctx('s1', false));
  component.render(90);
  component.handleMouse({ type: 'click', button: 'left', x: 4, y: lines.findIndex(line => line.includes('ANSWER BODY')), width: 90, height: lines.length });
  assert.deepEqual(clicks, [0], card);
});

test('an outer resolver restyles a shell call line through Text\'s setText', t => {
  const h = harness(t);
  h.persist(user('go'));
  h.persist(assistant([call('first'), call('second')]));
  h.emit('agent_end');
  // Collapsed: the call line is compact-tools' own capped component, not a pi-tui Text.
  const ctx = id => ({ toolCallId: id, [Symbol.for('compact-tools.tuiContext')]: true, expanded: false, isPartial: false, invalidate() {} });
  const line = h.resolver('bash', () => undefined).renderCall({ command: 'second' }, theme, ctx('second'));
  assert.equal(typeof line.setText, 'function', 'call components expose pi-tui Text\'s setText');
  line.setText(`[BG] ${line.text}`);
  const card = h.resolver('bash', () => undefined).renderCall({ command: 'first' }, theme, { ...ctx('first'), expanded: true }).render(90).join('\n');
  assert.match(card, /\[BG\] \$ second/, card);
});

test('answers a versioned tool-group request with the calls its card draws', t => {
  const h = harness(t);
  h.persist(user('go'));
  h.persist(assistant([call('first'), call('second')]));
  h.emit('agent_end');
  h.render('first');
  const replies = [];
  h.events.emit('pi-cell-actions:tool-group', { version: 1, head: 'first', reply: ids => replies.push([...ids]) });
  h.events.emit('pi-cell-actions:tool-group', { version: 2, head: 'first', reply: ids => replies.push(ids) });
  assert.deepEqual(replies, [['first', 'second']]);
});

test('the pointer on a divider row reports the call above it', t => {
  const h = harness(t);
  h.persist(user('go'));
  h.persist(assistant([call('first'), call('second')]));
  h.emit('agent_end');
  const hovers = [];
  h.events.on('pi-cell-actions:tool-hover', hover => hovers.push(hover));
  const ctx = id => ({ toolCallId: id, [Symbol.for('compact-tools.tuiContext')]: true, expanded: true, isPartial: false, invalidate() {} });
  h.resolver('bash', () => undefined).renderCall({ command: 'second' }, theme, ctx('second'));
  const card = h.resolver('bash', () => undefined).renderCall({ command: 'first' }, theme, ctx('first'));
  const lines = card.render(90);
  const row = lines.findIndex(line => line.includes('$ first'));
  assert.match(lines[row + 1], /^├─+┤$/, lines.join('\n'));
  card.handleMouse({ type: 'move', x: 10, y: row + 1, screenY: row + 1, width: 90, height: lines.length });
  assert.equal(hovers.at(-1)?.id, 'first', JSON.stringify(hovers));
});
