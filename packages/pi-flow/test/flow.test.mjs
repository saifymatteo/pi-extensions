import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadExtension } from '../../../test/load-extension.mjs';

function load(config) {
  const dir = mkdtempSync(join(tmpdir(), 'pi-flow-'));
  if (config) { mkdirSync(join(dir, 'extensions')); writeFileSync(join(dir, 'extensions', 'flow.json'), JSON.stringify(config)); }
  const ext = loadExtension(new URL('../src/index.ts', import.meta.url), {}, { process: { ...process, env: { PI_CODING_AGENT_DIR: dir } } });
  return { ext, dir };
}

// One fake Pi host: a session is a list of entries; newSession builds a fresh one and re-runs the
// extension factory like Pi does, so the model switch must happen in the new instance.
// The log records ['send', userContent] for the user's message and ['flow', text, delivery] for
// the instructions message.
const KNOWN = new Set(['claude-code/claude-fable-5-2', 'claude-code/claude-opus-5-5']);
function host(ext, claim) {
  const log = [];
  let entries = [];
  let instance;
  const ui = { editor: '', setStatus: (k, v) => { ui.status = v; }, notify: m => log.push(['notify', m]), setEditorText: t => { ui.editor = t; }, getEditorText: () => ui.editor };
  const senders = {
    sendUserMessage: async t => log.push(['send', t]),
    sendMessage: async (m, o) => log.push(['flow', m.content, o.deliverAs ?? (o.triggerTurn ? 'trigger' : '')]),
  };
  const ctx = () => ({
    ui, isIdle: () => true, model: { id: 'old' },
    modelRegistry: { find: (p, id) => KNOWN.has(`${p}/${id}`) ? { provider: p, id } : undefined, hasConfiguredAuth: () => true },
    sessionManager: { getBranch: () => entries, getSessionFile: () => `/s/${log.filter(l => l[0] === 'new').length}.jsonl` },
    newSession: async ({ setup, withSession }) => {
      entries = [];
      log.push(['new']);
      await setup({ appendCustomEntry: (customType, data) => entries.push({ type: 'custom', customType, data }) });
      bind();
      await instance.handlers.session_start({ reason: 'new' }, ctx());
      await withSession({ ...ctx(), ...senders });
      return { cancelled: false };
    },
  });
  function bind() {
    const handlers = {}, commands = {};
    ext.default({
      on: (e, fn) => { handlers[e] = fn; }, registerCommand: (n, c) => { commands[n] = c; },
      setModel: async m => { log.push(['model', `${m.provider}/${m.id}`]); return true; },
      setThinkingLevel: l => log.push(['thinking', l]),
      appendEntry: (customType, data) => entries.push({ type: 'custom', customType, data }),
      ...senders,
      events: { emit: (channel, data) => { if (channel === 'pi-clipboard-image:claim' && claim) data.accept(Promise.resolve(claim(data.text))); } },
    });
    instance = { handlers, commands };
  }
  bind();
  return { log, ui, state: () => entries.findLast(e => e.customType === 'flow')?.data,
    run: args => instance.commands.flow.handler(args, ctx()),
    end: messages => instance.handlers.agent_end({ messages }, ctx()) };
}

// A run where the agent creates issues with `gh issue create`, then mentions an unrelated issue in prose.
const ghRun = urls => [
  { role: 'assistant', content: urls.map((_, i) => ({ type: 'toolCall', id: `c${i}`, name: 'bash', arguments: { command: `gh issue create --title t${i} --body-file -` } })) },
  ...urls.map((url, i) => ({ role: 'toolResult', toolCallId: `c${i}`, isError: false, content: [{ type: 'text', text: `Creating issue in acme/app\n\n${url}\n` }] })),
  { role: 'assistant', content: [{ type: 'text', text: 'Done. Related: https://github.com/acme/app/issues/1' }] },
];
const issue = n => `https://github.com/acme/app/issues/${n}`;

test('grill → spec → tickets → implement → review: typed text in the user message, instructions in a flow message', async () => {
  const { ext } = load({ phases: {
    grill: { start: true, model: 'claude-code/claude-fable-5-2', thinking: 'high', prompt: '/skill:grill-with-docs {args}' },
    implement: { model: 'claude-code/claude-opus-5-5', thinking: 'high', prompt: '/skill:implement-spec {args?}\nSpec: {spec}\n{tickets?}' },
    review: { model: 'claude-code/claude-fable-5-2', prompt: '{args?}\nReview.\n{context}' },
  } });
  const h = host(ext);
  await h.run('grill https://kanban.example/task/42 keep it small');
  assert.deepEqual(h.log, [['new'], ['model', 'claude-code/claude-fable-5-2'], ['thinking', 'high'],
    ['send', '/skill:grill-with-docs https://kanban.example/task/42 keep it small']]);
  assert.equal(h.state().task, 'https://kanban.example/task/42');

  await h.run('spec');
  assert.deepEqual(h.log.at(-1), ['send', '/skill:to-spec']);
  // to-spec first asks the user about seams: a run without issues keeps capture armed.
  await h.end([{ role: 'assistant', content: [{ type: 'text', text: `Do these seams match? See ${issue(1)}` }] }]);
  assert.equal(h.state().spec, undefined);
  assert.match(h.ui.status, /waiting for the spec/);
  await h.end(ghRun([issue(9)]));
  assert.equal(h.state().spec, issue(9));
  assert.equal(h.state().tickets.length, 0);
  assert.equal(h.ui.editor, '/flow implement');
  assert.equal(h.ui.status, undefined);

  // /to-tickets in the same session: every created issue is a ticket; prose links are ignored.
  h.ui.editor = '';
  await h.run('tickets');
  assert.deepEqual(h.log.slice(-2), [['flow', `Spec: ${issue(9)}`, 'nextTurn'], ['send', '/skill:to-tickets']]);
  await h.end(ghRun([issue(10), issue(11), issue(12)]));
  assert.equal(h.state().spec, issue(9));
  assert.equal(h.state().tickets.map(u => u.split('/').at(-1)).join(), '10,11,12');

  h.ui.editor = '';
  await h.run('implement start with the API');
  assert.deepEqual(h.log.slice(-4), [['model', 'claude-code/claude-opus-5-5'], ['thinking', 'high'],
    ['flow', `Spec: ${issue(9)}\nTickets: ${issue(10)} ${issue(11)} ${issue(12)}`, 'nextTurn'],
    ['send', '/skill:implement-spec start with the API']]);

  // Nothing typed: only the instructions are sent, and they start the turn.
  await h.run('review');
  const [kind, prompt, delivery] = h.log.at(-1);
  assert.deepEqual([kind, delivery], ['flow', 'trigger']);
  assert.match(prompt, /^Review\.\nTask: https:\/\/kanban\.example\/task\/42\nSpec: .*issues\/9\nTickets: .*issues\/10 .*issues\/12\nPrevious session .*\/s\/\d\.jsonl$/);
});

test('a missing, unknown or failed model stops the phase before any session opens', async () => {
  const unset = host(load().ext);
  await unset.run(`implement ${issue(3)}`);
  assert.deepEqual(unset.log.map(l => l[0]), ['notify']);
  assert.match(unset.log[0][1], /set phases\.implement\.model/);

  const unknown = host(load({ phases: { implement: { model: 'claude-code/claude-fable-9', prompt: 'x {spec}' } } }).ext);
  await unknown.run(`implement ${issue(3)}`);
  assert.deepEqual(unknown.log.map(l => l[0]), ['notify']);
  assert.match(unknown.log[0][1], /claude-fable-9 .*not in the model registry/);
});

test('/flow bug keeps the report as typed; with no report nothing opens and /flow bug returns to the editor', async () => {
  const { ext } = load({ phases: {
    implement: { model: 'claude-code/claude-opus-5-5', prompt: '/skill:implement-spec\nSpec: {spec}' },
    bug: { start: true, model: 'claude-code/claude-opus-5-5', prompt: '{args}\nFix the bug reported above.' },
  } });
  const h = host(ext);
  await h.run(`implement ${issue(3)}`);
  const opened = h.log.filter(l => l[0] === 'new').length;
  await h.run('bug');
  assert.equal(h.log.filter(l => l[0] === 'new').length, opened);
  assert.equal(h.ui.editor, '/flow bug ');
  assert.match(h.log.at(-1)[1], /add your text/);

  await h.run('bug checkout total is wrong\non mobile');
  assert.deepEqual(h.log.slice(-2), [['flow', 'Fix the bug reported above.', 'nextTurn'], ['send', 'checkout total is wrong\non mobile']]);
  assert.equal(h.state().spec, undefined, 'a starting phase drops the earlier spec');
});

test('the created config holds $schema and the default phases; schema keys match', () => {
  const { ext, dir } = load();
  ext.default({ on() {}, registerCommand() {} });
  const created = JSON.parse(readFileSync(join(dir, 'extensions', 'flow.json'), 'utf8'));
  assert.equal(created.$schema, ext.SCHEMA_URL);
  assert.deepEqual(Object.keys(created.phases), ['grill', 'spec', 'tickets', 'implement', 'review', 'bug']);
  const schema = JSON.parse(readFileSync(new URL('../schemas/flow.schema.json', import.meta.url), 'utf8'));
  assert.equal(schema.$id, ext.SCHEMA_URL);
  assert.deepEqual(Object.keys(schema.properties).sort(), [...Object.keys(ext.DEFAULTS), '$schema'].sort());
  // An existing file is kept.
  writeFileSync(join(dir, 'extensions', 'flow.json'), '{"phases":{}}');
  ext.ensureConfig();
  assert.equal(readFileSync(join(dir, 'extensions', 'flow.json'), 'utf8'), '{"phases":{}}');
});

test('clipboard images pasted after /flow bug go with the user message; their paths go with the instructions', async () => {
  const { ext } = load({ phases: { bug: { start: true, model: 'claude-code/claude-opus-5-5', prompt: '{args}\nFix the bug reported above.' } } });
  const image = { type: 'image', data: 'cG5n', mimeType: 'image/png' };
  const h = host(ext, text => (text.includes('[Image #1]') ? { images: [image], details: 'Image #1: /tmp/clipboard-1.png' } : { images: [], details: '' }));
  await h.run('bug checkout total is wrong [Image #1]');
  const [[, instructions], [, content]] = h.log.slice(-2);
  assert.equal(instructions, 'Fix the bug reported above.\n\nImage #1: /tmp/clipboard-1.png');
  assert.equal(content[0].text, 'checkout total is wrong [Image #1]');
  assert.equal(content[1].data, 'cG5n');
});
