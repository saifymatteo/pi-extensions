import test from 'node:test';
import assert from 'node:assert/strict';
import { loadExtension } from '../../../test/load-extension.mjs';
test('child process guard prevents all title hooks and registrations', () => {
  const extension = loadExtension(new URL('../src/index.ts', import.meta.url), {}, {
    process: { env: { PI_CHILD: '1' } },
  });
  extension.default(new Proxy({}, { get: () => { throw new Error('child registered behavior'); } }));
  assert.equal(typeof extension.default, 'function');
});

test('model entries with baseUrl are called directly with the auth.json key, and a cut-off reply falls through to the next entry', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'pi-rename-'));
  mkdirSync(join(dir, 'extensions'));
  writeFileSync(join(dir, 'auth.json'), JSON.stringify({ '9router': { type: 'oauth', access: 'router-key' } }));
  writeFileSync(join(dir, 'extensions', 'session-rename.json'), JSON.stringify({
    model: { provider: '9router', id: 'nous/title:free', thinking: 'max', baseUrl: 'https://router.invalid/v1/' },
    fallbackModels: [{ provider: '9router', id: 'omlx/backup', thinking: 'off', baseUrl: 'https://router.invalid/v1' }, { provider: 'unused', id: 'model', thinking: 'off' }],
  }));
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization, body: JSON.parse(init.body) });
    // The first model runs out of tokens while reasoning; the fallback answers.
    if (calls.length === 1) return { ok: true, json: async () => ({ choices: [{ finish_reason: 'length', message: { content: '' } }] }) };
    return { ok: true, json: async () => ({ model: 'omlx/picked-by-router', choices: [{ finish_reason: 'stop', message: { content: '{"isNewTopic": true, "title": "Fix login bug"}' } }] }) };
  };
  const entries = [];
  const extension = loadExtension(new URL('../src/index.ts', import.meta.url), {}, {
    process: { ...process, env: { PI_CODING_AGENT_DIR: dir } }, fetch,
  });
  const handlers = {};
  let name;
  let titled, failed;
  const done = new Promise((r, j) => { titled = r; failed = j; });
  extension.default({
    on: (event, fn) => { handlers[event] = fn; }, registerCommand() {},
    getSessionName: () => name,
    setSessionName: n => { name = n; titled(); },
    appendEntry: (type, data) => entries.push({ type, data }),
  });
  const registry = { find: () => { throw new Error('registry used'); }, hasConfiguredAuth: () => false };
  const ctx = { mode: 'tui', ui: { notify: m => failed(new Error(m)) }, modelRegistry: registry,
    sessionManager: { getHeader: () => ({}), getBranch: () => [], getSessionFile: () => undefined } };
  await handlers.session_start({}, ctx);
  await handlers.input({ text: 'the login page throws' }, ctx);
  await done;
  assert.equal(name, 'Fix login bug');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://router.invalid/v1/chat/completions');
  assert.equal(calls[0].auth, 'Bearer router-key');
  assert.equal(calls[0].body.model, 'nous/title:free');
  assert.equal(calls[0].body.reasoning_effort, 'high');
  assert.equal(calls[0].body.max_tokens, 4096);
  assert.equal(calls[1].body.model, 'omlx/backup');
  assert.equal(calls[1].body.reasoning_effort, undefined);
  assert.equal(calls[1].body.max_tokens, 128);
  // The title entry names the configured model that answered and the model the router picked.
  assert.deepEqual(JSON.parse(JSON.stringify(entries.at(-1))), {
    type: 'session-rename', data: { name: 'Fix login bug', model: '9router/omlx/backup', served: 'omlx/picked-by-router' },
  });
});

test('herdr tab sync runs in the background, in order, and shutdown waits for the restore', async () => {
  const { mkdtempSync, mkdirSync, readFileSync, existsSync } = await import('node:fs');
  const { join } = await import('node:path');
  const os = await import('node:os');
  const home = mkdtempSync(join(os.tmpdir(), 'pi-rename-herdr-'));
  mkdirSync(join(home, 'agent', 'extensions'), { recursive: true });
  const calls = [];
  // A herdr that answers only when the test says so.
  const child_process = { execFile: (_cmd, args, _opts, cb) => { calls.push({ args, cb }); } };
  const answer = (i, stdout = '') => calls[i].cb(null, stdout);
  const tick = () => new Promise(r => setTimeout(r, 10));
  const extension = loadExtension(new URL('../src/index.ts', import.meta.url), {
    'node:child_process': child_process,
    'node:os': { ...os, homedir: () => home },
  }, { process: { ...process, env: { HERDR_ENV: '1', HERDR_TAB_ID: 't1', PI_CODING_AGENT_DIR: join(home, 'agent') } } });
  const handlers = {};
  extension.default({ on: (e, fn) => { handlers[e] = fn; }, registerCommand() {}, getSessionName: () => undefined, setSessionName: () => {}, appendEntry: () => {} });
  const ctx = { mode: 'tui', ui: { notify: () => {} }, modelRegistry: {},
    sessionManager: { getHeader: () => ({}), getBranch: () => [], getSessionFile: () => undefined } };
  const started = await Promise.race([handlers.session_start({}, ctx).then(() => 'returned'), new Promise(r => setTimeout(() => r('blocked'), 500))]);
  assert.equal(started, 'returned');
  await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.map(c => c.args))), [['tab', 'get', 't1']]);
  answer(0, JSON.stringify({ result: { tab: { label: 'shell' } } }));
  await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(calls[1].args)), ['tab', 'rename', 't1', '(no messages)']);
  const stateFile = join(home, '.pi', 'herdr-tab-state.json');
  assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).t1, 'shell');
  answer(1);
  let shutDown = false;
  const shutdown = handlers.session_shutdown({}, ctx).then(() => { shutDown = true; });
  await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(calls[2].args)), ['tab', 'rename', 't1', 'shell']);
  assert.equal(shutDown, false, 'shutdown waits for the restore');
  answer(2);
  await shutdown;
  assert.equal(existsSync(stateFile), false);
});

test('schema properties match the config keys the loader reads plus $schema', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'pi-rename-schema-'));
  mkdirSync(join(dir, 'extensions'));
  const url = 'https://raw.githubusercontent.com/saifymatteo/pi-extensions/main/packages/pi-session-rename/schemas/session-rename.schema.json';
  writeFileSync(join(dir, 'extensions', 'session-rename.json'), JSON.stringify({ $schema: url }));
  // Record the top-level keys read from the parsed config file.
  const read = new Set();
  const json = { ...JSON, parse: (text, ...rest) => {
    const value = JSON.parse(text, ...rest);
    return value?.$schema === url ? new Proxy(value, { get: (t, k) => (read.add(k), t[k]) }) : value;
  } };
  const extension = loadExtension(new URL('../src/index.ts', import.meta.url), {}, {
    process: { ...process, env: { PI_CODING_AGENT_DIR: dir } }, JSON: json,
  });
  assert.equal(extension.readConfig().models.length, 0);
  const schema = JSON.parse(readFileSync(new URL('../schemas/session-rename.schema.json', import.meta.url), 'utf8'));
  assert.equal(schema.$id, 'https://raw.githubusercontent.com/saifymatteo/pi-extensions/main/packages/pi-session-rename/schemas/session-rename.schema.json');
  assert.deepEqual(Object.keys(schema.properties).sort(), [...read, '$schema'].sort());
});

test('missing config is created once with only $schema; an existing file is kept', async () => {
  const { mkdtempSync, readFileSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'pi-rename-create-'));
  const { ensureConfig } = loadExtension(new URL('../src/index.ts', import.meta.url), {}, {
    process: { ...process, env: { PI_CODING_AGENT_DIR: dir } },
  });
  const path = join(dir, 'extensions', 'session-rename.json');
  ensureConfig();
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), {
    $schema: 'https://raw.githubusercontent.com/saifymatteo/pi-extensions/main/packages/pi-session-rename/schemas/session-rename.schema.json',
  });
  writeFileSync(path, '{"model":"a/b"}');
  ensureConfig();
  assert.equal(readFileSync(path, 'utf8'), '{"model":"a/b"}');
});

test('a hung model times out per entry and falls through; when all fail the first prompt becomes the title', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'pi-rename-timeout-'));
  mkdirSync(join(dir, 'extensions'));
  writeFileSync(join(dir, 'extensions', 'session-rename.json'), JSON.stringify({
    timeoutSeconds: 0.05,
    model: { provider: 'r', id: 'hangs', baseUrl: 'https://router.invalid/v1' },
    fallbackModels: [{ provider: 'r', id: 'also-hangs', baseUrl: 'https://router.invalid/v1' }],
  }));
  const calls = [];
  // Never answers and ignores the abort signal, like a stuck upstream.
  const fetch = async (_url, init) => { calls.push(JSON.parse(init.body).model); return new Promise(() => {}); };
  const extension = loadExtension(new URL('../src/index.ts', import.meta.url), {}, {
    process: { ...process, env: { PI_CODING_AGENT_DIR: dir } }, fetch,
  });
  const handlers = {};
  let name;
  const warnings = [];
  let titled;
  const done = new Promise(r => { titled = r; });
  extension.default({
    on: (event, fn) => { handlers[event] = fn; }, registerCommand() {},
    getSessionName: () => name,
    setSessionName: n => { name = n; titled(); },
    appendEntry: () => {},
  });
  const ctx = { mode: 'tui', ui: { notify: m => warnings.push(m) }, modelRegistry: {},
    sessionManager: { getHeader: () => ({}), getBranch: () => [], getSessionFile: () => undefined } };
  await handlers.session_start({}, ctx);
  await handlers.input({ text: 'the login page throws' }, ctx);
  await done;
  assert.deepEqual(calls, ['hangs', 'also-hangs']);
  assert.equal(name, 'the login page throws');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /r\/hangs: timed out after 0\.05s; r\/also-hangs: timed out/);
  // A title now exists, so a later prompt neither calls a model nor renames.
  await handlers.input({ text: 'something else entirely' }, ctx);
  assert.equal(calls.length, 2);
  assert.equal(name, 'the login page throws');
});

test('trigger "latest" retitles on a new topic; /session-rename now titles from the latest prompt over a manual name', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'pi-rename-latest-'));
  mkdirSync(join(dir, 'extensions'));
  writeFileSync(join(dir, 'extensions', 'session-rename.json'), JSON.stringify({
    trigger: 'latest', model: { provider: 'r', id: 'm', baseUrl: 'https://router.invalid/v1' },
  }));
  // The model titles each message with its text; "same:" prompts are not a new topic.
  const asked = [];
  const fetch = async (_url, init) => {
    const user = JSON.parse(init.body).messages[1].content;
    asked.push(user);
    const message = user.split('Message:\n')[1];
    const reply = { isNewTopic: !message.startsWith('same:'), title: message };
    return { ok: true, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(reply) } }] }) };
  };
  const extension = loadExtension(new URL('../src/index.ts', import.meta.url), {}, {
    process: { ...process, env: { PI_CODING_AGENT_DIR: dir } }, fetch,
  });
  const handlers = {};
  const commands = {};
  let name;
  const branch = [];
  extension.default({
    on: (event, fn) => { handlers[event] = fn; },
    registerCommand: (n, cmd) => { commands[n] = cmd; },
    getSessionName: () => name,
    setSessionName: n => { name = n; },
    appendEntry: () => {},
  });
  const ctx = { mode: 'tui', ui: { notify: () => {} }, modelRegistry: {},
    sessionManager: { getHeader: () => ({}), getBranch: () => branch, getSessionFile: () => undefined } };
  const settle = () => new Promise(r => setTimeout(r, 20));
  const prompt = async text => {
    branch.push({ type: 'message', message: { role: 'user', content: [{ type: 'text', text }] } });
    await handlers.input({ text }, ctx);
    await settle();
  };
  await handlers.session_start({}, ctx);
  await prompt('fix login');
  assert.equal(name, 'fix login');
  await prompt('same: still login');
  assert.equal(name, 'fix login');
  assert.match(asked[1], /Current title: fix login/);
  await prompt('deploy docs');
  assert.equal(name, 'deploy docs');
  // A manual name stops automatic titles, but /session-rename now replaces it.
  name = 'my name';
  await handlers.session_info_changed({ name }, ctx);
  await prompt('another topic');
  assert.equal(name, 'my name');
  const before = asked.length;
  await commands['session-rename'].handler('now', ctx);
  assert.equal(name, 'another topic');
  assert.match(asked[before], /Current title: \(none\)/);
  // Naming is automatic again after the manual trigger.
  await prompt('brand new thing');
  assert.equal(name, 'brand new thing');
});
