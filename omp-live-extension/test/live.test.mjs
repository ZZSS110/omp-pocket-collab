import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { createServer, connect } from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, chmodSync, readFileSync, readdirSync, statSync, rmSync, lstatSync, symlinkSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { acceptSocket } from '../ipc.mjs';
import { runtimeDir } from '../private.mjs';

const root = new URL('../', import.meta.url), manifest = JSON.parse(readFileSync(new URL('package.json', root)));
const { default: actual, registerMobileLive } = await import(new URL(manifest.omp.extensions[0], root));
const id32 = () => randomBytes(16).toString('hex'), key = () => randomBytes(32).toString('hex');
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
function sandbox(t) {
  const path = mkdtempSync(join(tmpdir(), 'ml-')), a = process.env.OMP_MOBILE_LIVE_DIR, b = process.env.XDG_CONFIG_HOME;
  process.env.OMP_MOBILE_LIVE_DIR = join(path, 'live'); process.env.XDG_CONFIG_HOME = join(path, 'cfg');
  t.after(() => {
    if (a === undefined) delete process.env.OMP_MOBILE_LIVE_DIR; else process.env.OMP_MOBILE_LIVE_DIR = a;
    if (b === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = b;
    rmSync(path, { recursive: true, force: true });
  });
  return path;
}

// Only the connected socket transport is in memory. Real NDJSON parser, crypto
// checks, lifecycle code, grants, OMP API adapter and private policy files run.
function transport(instanceId, token, ensure, dispatch, raw) {
  return new Promise(resolve => {
    const s = new EventEmitter(); s.unref = () => {}; s.setTimeout = () => {};
    s.destroy = () => { s.destroyed = true; resolve(null); };
    s.end = text => { s.destroyed = true; resolve(JSON.parse(text)); };
    acceptSocket(s, instanceId, token, ensure, dispatch);
    for (const part of Array.isArray(raw) ? raw : [raw]) s.emit('data', Buffer.from(part, 'utf8'));
  });
}
function harness(t, { inMemory = true } = {}) {
  const commands = new Map(), hooks = new Map(), messages = [], outputs = [], sends = [], endpoints = [];
  let interval;
  const state = { id: 'sess-' + id32(), idle: true, pending: false, approvals: [], header: {}, confirm: async () => true };
  const ctx = { mode: 'tui', hasUI: true, agent: { kind: 'main' }, sessionManager: {
    getSessionId: () => state.id, getSessionName: () => 'Lab Conversation', getHeader: () => state.header,
    getBranch: () => [...messages], getSessionFile: () => '/data/session.jsonl',
  }, ui: { confirm: (...a) => state.confirm(...a), notify: msg => outputs.push(msg), setStatus() {} },
    isIdle: () => state.idle, hasPendingMessages: () => state.pending,
    getPendingToolApprovals: () => state.approvals, getPendingPlanReview: () => null,
    setInterval: fn => { interval = fn; return fn; }, clearTimer: () => { interval = null; } };
  const pi = { on: (evt, fn) => hooks.set(evt, fn), registerCommand: (id, { handler }) => commands.set(id, handler),
    sendUserMessage: (text, opts) => { sends.push({ text, opts }); messages.push({ type: 'message', message: { role: 'user', content: text } }); return Promise.resolve(); } };
  if (inMemory) registerMobileLive(pi, { publishEndpoint: async (instanceId, dispatch) => {
    const token = key(), endpoint = { instanceId, token, closed: false };
    endpoint.frame = raw => transport(instanceId, token, () => {
      if (endpoint.closed) throw Object.assign(Error(), { liveCode: 'gone' });
    }, dispatch, raw);
    endpoint.call = fields => endpoint.frame(JSON.stringify({ v: 1, token, instanceId, ...fields }) + '\n');
    endpoints.push(endpoint); return { close() { endpoint.closed = true; } };
  } });
  else actual(pi);
  const event = (e, val = {}) => hooks.get(e)(val, ctx), command = (args, c = ctx) => commands.get('mobile-live')(args, c);
  t.after(() => event('session_shutdown'));
  return { pi, ctx, state, outputs, messages, sends, event, command, endpoints, last: () => endpoints.at(-1), tick: () => interval?.() };
}
const source = (role, content) => ({ type: 'message', message: { role, content } });
const a = { peerId: 'paired-device-a', connectionId: 'peer-a-current' };
const b = { peerId: 'paired-device-b', connectionId: 'peer-b-current' };
async function attach(h, auth = a, access) {
  const ep = h.last(), result = await ep.call({ op: 'info' });
  assert.equal(result.ok, true);
  const { generation } = result.data, res = await ep.call({ op: 'attach', generation, ...auth, ...(access ? { access } : {}) });
  assert.equal(res.ok, true, JSON.stringify(res)); assert.match(res.data.grant, /^[0-9a-f]{64}$/);
  return { ep, args: { ...auth, generation, grant: res.data.grant }, access: res.data.access };
}
const bad = (r, code) => assert.deepEqual(r, { ok: false, error: code });

test('default off, explicit consent; bound grants, original desktop and one ordinary message', async t => {
  const dir = sandbox(t), h = harness(t); await h.event('session_start'); assert.equal(h.endpoints.length, 0);
  h.state.confirm = async () => false; await h.command('enable'); assert.equal(h.endpoints.length, 0);
  h.state.confirm = async () => true; await h.command('enable');
  const policy = join(dir, 'cfg/omp-mobile-live/policy.json');
  assert.equal(statSync(policy).mode & 0o777, 0o600); assert.equal(statSync(join(policy, '..')).mode & 0o777, 0o700);
  h.messages.push(source('user', 'written at desktop'), source('toolResult', 'TOOL SECRET'), source('assistant', [
    { type: 'thinking', thinking: 'THOUGHT SECRET' }, { type: 'text', text: 'answer' } ]));
  const { ep, args } = await attach(h);
  const list = (await ep.call({ op: 'info' })).data;
  assert.equal(list.sessionId, h.state.id); assert.equal(list.title, 'Lab Conversation'); assert(!('messages' in list));
  assert(!('grant' in list)); assert(!('token' in list)); assert(!JSON.stringify(list).includes('written at desktop'));
  let snap = (await ep.call({ op: 'snapshot', ...args })).data;
  assert.deepEqual(snap.messages, [{ role: 'user', text: 'written at desktop' }, { role: 'assistant', text: 'answer' }]);
  const orig = snap.revision; const p = { op: 'prompt', ...args, id: randomUUID(), text: 'from my phone' };
  assert.deepEqual((await ep.call(p)).data, { id: p.id, state: 'accepted' }); assert.deepEqual((await ep.call(p)).data, { id: p.id, state: 'accepted' });
  bad(await ep.call({ ...p, text: 'different' }), 'invalid');
  assert.deepEqual(h.sends, [{ text: 'from my phone', opts: { deliverAs: 'followUp' } }]);
  h.messages.push(source('assistant', 'desktop replied')); await h.event('message_update', { message: { role: 'assistant', content: 'partial stream' } });
  snap = (await ep.call({ op: 'snapshot', ...args })).data; assert(snap.revision > orig);
  assert.deepEqual(snap.messages.slice(-3).map(x => x.text), ['from my phone', 'desktop replied', 'partial stream']); assert(snap.messages.at(-1).partial);
  bad(await ep.call({ op: 'snapshot', ...args, ...b }), 'denied'); bad(await ep.call({ op: 'snapshot', ...args, grant: key() }), 'denied');
  const viewer = await attach(h, b, 'view'); bad(await ep.call({ ...p, ...viewer.args, id: randomUUID() }), 'denied');
  assert.deepEqual((await ep.call({ op: 'detach', ...args })).data, { detached: true });
  bad(await ep.call({ op: 'snapshot', ...args }), 'denied');
  assert((await ep.call({ op: 'snapshot', ...viewer.args })).ok, 'disconnecting one phone must not stop OMP/another viewer');
  assert(h.outputs.every(x => !x.includes(ep.token) && !x.includes(args.grant)));
});

test('scope gates and prompt allowlist; subagent/RPC/guest replicas do not publish', async t => {
  sandbox(t); const h = harness(t);
  for (const mod of [{ mode: 'rpc' }, { agent: { kind: 'sub' } }, { hasUI: false },
                     { sessionManager: { ...h.ctx.sessionManager, getHeader: undefined } }]) {
    await h.command('on', { ...h.ctx, ...mod }); assert.equal(h.endpoints.length, 0);
  }
  h.state.header = { forkTrigger: 'collab' }; await h.command('on'); assert.equal(h.endpoints.length, 0); h.state.header = {};
  await h.command('on view'); const view = await attach(h); assert.equal(view.access, 'view');
  bad(await view.ep.call({ op: 'attach', ...b, generation: view.args.generation, access: 'prompt' }), 'denied');
  await h.command('on'); const { ep, args } = await attach(h);
  for (const t of [' \u200B/new', '!x', '$x', 'x\u0000', 'x'.repeat(4001)]) bad(await ep.call({ op: 'prompt', ...args, id: randomUUID(), text: t }), 'invalid');
  for (const prop of [{ pending: true }, { idle: false }, { approvals: [{}] }]) {
    Object.assign(h.state, { idle: true, pending: false, approvals: [] }, prop);
    bad(await ep.call({ op: 'prompt', ...args, id: randomUUID(), text: 'ordinary' }), 'busy');
  }
  for (const op of ['exec', 'takeover', 'resume', 'create', 'approve', 'abort', 'command']) bad(await ep.call({ op, ...args }), 'unsupported');
  assert.equal(h.sends.length, 0);
});

test('reconnect replaces self not other phone; inactivity and generation cannot cross sessions', async t => {
  sandbox(t); const h = harness(t); await h.event('session_start'); await h.command('enable');
  const old = await attach(h), viewer = await attach(h, b, 'view'), newer = await attach(h, { ...a, connectionId: 'new-connect' });
  bad(await old.ep.call({ op: 'snapshot', ...old.args }), 'denied');
  assert((await viewer.ep.call({ op: 'snapshot', ...viewer.args })).ok);
  const now = Date.now;
  try {
    const later = now() + 47_000; Date.now = () => later;
    bad(await newer.ep.call({ op: 'snapshot', ...newer.args }), 'denied');
  } finally { Date.now = now; }
  const current = await attach(h); h.state.id = 'different-live-session';
  bad(await current.ep.call({ op: 'snapshot', ...current.args }), 'gone');
  await h.event('session_before_switch'); await h.event('session_switch');
  assert(current.ep.closed); assert.notEqual(h.last().instanceId, current.ep.instanceId);
  bad(await h.last().call({ op: 'snapshot', ...current.args }), 'stale');
  await h.command('off'); await h.event('session_clear'); await h.tick(); assert(h.last().closed, 'off survives a same-ID clear');
});

test('persistent disable revokes another running TUI immediately; no cancelled-confirmation race', async t => {
  sandbox(t); const h = harness(t), other = harness(t);
  await h.command('enable'); await other.event('session_start'); const x = await attach(other);
  await h.command('disable'); bad(await x.ep.call({ op: 'snapshot', ...x.args }), 'stale');
  await other.tick(); assert(x.ep.closed);
  const wait = deferred(); h.state.confirm = () => wait.promise;
  const begin = h.command('on'); await h.event('session_before_branch'); wait.resolve(true); await begin;
  assert(h.last().closed);
});

test('ambiguous admission stays unknown without replay; explicit OMP drop does not become accepted', async t => {
  sandbox(t); const h = harness(t); await h.command('on'); const { ep, args } = await attach(h);
  let n = 0; h.pi.sendUserMessage = () => { n++; return Promise.reject(Error('opaque outcome')); };
  const p = { op: 'prompt', ...args, id: randomUUID(), text: 'normal' };
  assert.equal((await ep.call(p)).data.state, 'unknown'); assert.equal((await ep.call(p)).data.state, 'unknown'); assert.equal(n, 1);
  h.pi.sendUserMessage = () => Promise.reject(Object.assign(Error('dropped'), { name: 'PromptDroppedError' }));
  bad(await ep.call({ ...p, id: randomUUID() }), 'dropped');
  const wait = deferred(); h.pi.sendUserMessage = () => wait.promise;
  const p2 = ep.call({ ...p, id: randomUUID() }); await sleep(5);
  assert((await ep.call({ op: 'snapshot', ...args })).data.busy); await ep.call({ op: 'detach', ...args });
  wait.resolve(); bad(await p2, 'denied');
});

test('framing, auth, malformed input and secret-free errors', async t => {
  sandbox(t); const h = harness(t); await h.command('on'); const ep = h.last();
  bad(await ep.call({ op: 'info', token: key() }), 'denied'); bad(await ep.call({ op: 'info', instanceId: id32() }), 'denied');
  bad(await ep.frame('bad-json\n'), 'invalid'); bad(await ep.frame('{}\n{}\n'), 'invalid');
  bad(await ep.frame('x'.repeat(30_001)), 'invalid');
  const raw = JSON.stringify({ v: 1, token: ep.token, instanceId: ep.instanceId, op: 'info' }) + '\n';
  assert((await ep.frame([raw.slice(0, 20), raw.slice(20)])).ok);
});

test('malformed/insecure local policy fails closed, cannot follow symlink', async t => {
  const dir = sandbox(t), h = harness(t);
  await h.command('enable'); const x = await attach(h);
  const file = join(dir, 'cfg/omp-mobile-live/policy.json'); chmodSync(file, 0o644);
  bad(await x.ep.call({ op: 'snapshot', ...x.args }), 'denied');
  await h.tick(); // safe failure must not return any data
  bad(await x.ep.call({ op: 'info' }), 'gone');
  // A default-off installation with a symlink config directory may not publish.
  const other = harness(t); mkdirSync(join(dir, 'alt'), 0o700); symlinkSync(join(dir, 'cfg/omp-mobile-live'), join(dir, 'alt/omp-mobile-live'));
  process.env.XDG_CONFIG_HOME = join(dir, 'alt');
  await other.command('on'); assert.equal(other.endpoints.length, 0);
});

test('actual OMP package entry and private POSIX socket (requires OS permitting AF_UNIX)', async t => {
  const dir = sandbox(t); const probe = createServer();
  try {
    await new Promise((ok, no) => { probe.once('error', no); probe.listen(join(dir, 'probe.sock'), ok); });
    await new Promise(r => probe.close(r));
  } catch (e) {
    let code = e.code;
    // Bun 1.4 loses errno on this path. Independently confirm it with Node rather
    // than masking an actual permission/configuration bug as a sandbox skip.
    if (!code && process.versions.bun) {
      const script = 'const s=require("node:net").createServer();s.once("error",e=>console.log(e.code));s.listen(process.argv[1],()=>{console.log("OK");s.close()})';
      const probe = spawnSync('node', ['-e', script, join(dir, 'node-probe.sock')], { encoding: 'utf8', timeout: 2000 });
      code = probe.stdout?.trim();
    }
    if (code === 'EPERM' || code === 'EAFNOSUPPORT') { t.skip('Host OS blocks AF_UNIX bind; memory byte-stream tests ran.'); return; }
    throw e;
  }
  const h = harness(t, { inMemory: false }); await h.event('session_start'); await h.command('on');
  const file = readdirSync(runtimeDir()).find(x => x.endsWith('.json')); assert(file);
  const descriptor = JSON.parse(readFileSync(join(runtimeDir(), file)));
  assert.equal(lstatSync(descriptor.endpoint).mode & 0o777, 0o600); assert.equal(statSync(join(runtimeDir(), file)).mode & 0o777, 0o600);
  assert.equal(statSync(runtimeDir()).mode & 0o777, 0o700); assert.deepEqual(Object.keys(descriptor).sort(), ['endpoint', 'instanceId', 'token', 'v']);
  const call = async fields => {
    const s = connect(descriptor.endpoint), bufs = []; s.on('data', b => bufs.push(b)); const closed = once(s, 'close');
    await once(s, 'connect'); s.end(JSON.stringify({ v: 1, instanceId: descriptor.instanceId, token: descriptor.token, ...fields }) + '\n');
    await closed; return JSON.parse(Buffer.concat(bufs).toString());
  };
  bad(await call({ op: 'info', token: key() }), 'denied');
  const stamp = (await call({ op: 'info' })).data;
  const attached = (await call({ op: 'attach', generation: stamp.generation, ...a })).data;
  const grant = { grant: attached.grant, generation: stamp.generation, ...a };
  assert((await call({ op: 'prompt', ...grant, id: randomUUID(), text: 'mobile' })).ok);
  assert.deepEqual((await call({ op: 'snapshot', ...grant })).data.messages, [{ role: 'user', text: 'mobile' }]);
  await h.command('off'); assert(!readdirSync(runtimeDir()).includes(file)); assert.equal(h.sends.length, 1);
});
