import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadExtension } from '../../../test/load-extension.mjs';

function setup(providers) {
  let tool;
  const handlers = {};
  const host = { pending: false, emit: (name, event) => handlers[name](event) };
  const Type = new Proxy({}, { get: () => () => ({}) });
  const { default: extension } = loadExtension(fileURLToPath(new URL('../src/index.ts', import.meta.url)), { typebox: { Type } });
  extension({ on: (name, handler) => { handlers[name] = handler; }, registerTool: value => { tool = value; }, events: { emit: (name, discovery) => {
    assert.equal(name, 'async-work:providers:v1');
    for (const provider of providers) discovery.add(provider);
  } } });
  const run = params => tool.execute('test', params, undefined, undefined, {
    sessionManager: { getSessionFile: () => 'fixture-session' }, hasPendingMessages: () => host.pending,
  });
  return Object.assign(run, { host });
}

function unfinishedJob() {
  const actions = [];
  const provider = { source: 'agent', claim: () => ({
    result: new Promise(() => {}), commit: () => actions.push('commit'), release: () => actions.push('release'),
  }) };
  return { actions, provider };
}

test('a queued steer ends wait and releases the jobs without consuming them', async () => {
  const { actions, provider } = unfinishedJob();
  const run = setup([provider]);
  const waiting = run({ jobs: ['agent:1'], timeoutMs: 5000 });
  run.host.emit('input', { streamingBehavior: 'steer' });
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(actions.length, 0, 'wait holds until Pi has queued the steer');
  run.host.pending = true;
  const result = await waiting;
  assert.match(result.content[0].text, /user message.*agent:1/);
  assert.equal(actions.join(','), 'release');
});

test('a follow-up or an already delivered steer does not end wait', async () => {
  const { provider } = unfinishedJob();
  const run = setup([provider]);
  run.host.emit('input', { streamingBehavior: 'steer' });
  run.host.emit('message_start', { message: { role: 'user' } });
  run.host.emit('input', { streamingBehavior: 'followUp' });
  run.host.pending = true;
  await assert.rejects(run({ jobs: ['agent:1'], timeoutMs: 300 }), /timed out/);
});

test('wait validates references before discovery', async () => {
  const run = setup([]);
  await assert.rejects(run({ jobs: ['shell:0'] }), /Invalid job reference/);
  await assert.rejects(run({ jobs: ['shell:1', 'shell:1'] }), /unique job references/);
  await assert.rejects(run({ jobs: ['shell:1'], timeoutMs: 0 }), /timeoutMs/);
  await assert.rejects(run({ jobs: ['shell:1'] }), /No shell provider/);
});

test('wait joins in requested order and commits then releases all leases', async () => {
  const actions = [];
  const provider = source => ({ source, claim: ids => ({
    result: Promise.resolve(ids.map(id => ({ source, id, content: `${source} output`, details: {} }))),
    commit: () => actions.push(`commit:${source}`), release: () => actions.push(`release:${source}`),
  }) });
  const result = await setup([provider('shell'), provider('agent')])({ jobs: ['agent:2', 'shell:1'] });
  assert.match(result.content[0].text, /^\[agent:2\][\s\S]*\[shell:1\]/);
  assert.equal(actions.join(','), 'commit:agent,commit:shell,release:agent,release:shell');
});

test('malformed provider output is released without consumption', async () => {
  let committed = false;
  let released = false;
  const run = setup([{ source: 'shell', claim: () => ({ result: Promise.resolve([]), commit: () => { committed = true; }, release: () => { released = true; } }) }]);
  await assert.rejects(run({ jobs: ['shell:1'] }), /Invalid provider result/);
  assert.equal(committed, false);
  assert.equal(released, true);
});
