// Desktop TUI is the single writer/owner. The paired daemon requests ordinary text
// admission, never commands, keys, approval answers, new/resumed sessions or a PTY.
import { createHash } from 'node:crypto';
import { equalKey, fail, policy, random, writePolicy } from './private.mjs';
import { publish } from './ipc.mjs';

const LEASE_MS = 45_000, MAX_GRANTS = 16, MAX_SENDS = 1024;
const validPeer = v => typeof v === 'string' && v.length <= 160 && /^[A-Za-z0-9._:@-]+$/.test(v);
const validId = id => typeof id === 'string' && id.length === 36 &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id);
const validText = t => typeof t === 'string' && t.trim().length > 0 && t.length <= 4000 &&
  !/^[\s\u200B-\u200F\uFEFF]*[!/$]/u.test(t) && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(t);
const digest = text => createHash('sha256').update(text).digest('hex');
function textOf(m) {
  if (typeof m?.content === 'string') return m.content.slice(0, 2000);
  if (!Array.isArray(m?.content)) return '';
  let out = '';
  for (const part of m.content) {
    if (part?.type !== 'text' || typeof part.text !== 'string' || !part.text) continue;
    out = (out + (out ? '\n' : '') + part.text.slice(0, 2000 - out.length)).slice(0, 2000);
    if (out.length >= 2000) break;
  }
  return out;
}
function session(ctx) {
  try {
    if (ctx?.mode !== 'tui' || ctx.hasUI !== true || ctx.agent?.kind !== 'main' ||
        typeof ctx.ui?.confirm !== 'function' || typeof ctx.ui?.notify !== 'function' ||
        typeof ctx.sessionManager?.getBranch !== 'function' || typeof ctx.sessionManager.getHeader !== 'function' ||
        typeof ctx.hasPendingMessages !== 'function' || typeof ctx.isIdle !== 'function') return null;
    // Guest replicas are interactive TUIs too. The native guest marks their session header.
    const header = ctx.sessionManager.getHeader(), file = ctx.sessionManager.getSessionFile?.();
    if (header?.forkTrigger === 'collab' || (typeof file === 'string' && /[/\\]collab[/\\][^/\\]+\.jsonl$/.test(file))) return null;
    const id = ctx.sessionManager.getSessionId();
    return typeof id === 'string' && id.length > 0 && id.length <= 256 &&
      !/[\u0000-\u001f\u007f]/.test(id) ? id : null;
  } catch { return null; }
}
function title(ctx) {
  try { return String(ctx.sessionManager.getSessionName?.() || 'OMP 会话').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, 128); }
  catch { return 'OMP 会话'; }
}
function busy(s) {
  try { return !!s.admitting || !s.ctx.isIdle() || s.ctx.hasPendingMessages() === true ||
    !!s.ctx.getPendingToolApprovals?.()?.length || !!s.ctx.getPendingPlanReview?.(); } catch { return true; }
}
function snapshot(s) {
  const branch = s.ctx.sessionManager.getBranch(), messages = [];
  for (let i = branch.length - 1; i >= 0 && messages.length < 24; i--) {
    const row = branch[i], m = row?.message;
    if (row?.type !== 'message' || (m?.role !== 'user' && m?.role !== 'assistant')) continue;
    const text = textOf(m); if (text) messages.push({ role: m.role, text });
  }
  messages.reverse();
  if (s.partial && !(messages.at(-1)?.role === 'assistant' && messages.at(-1)?.text === s.partial)) {
    messages.push({ role: 'assistant', text: s.partial, partial: true });
    if (messages.length > 24) messages.shift();
  }
  const fingerprint = digest(JSON.stringify(messages));
  if (s.fingerprint !== fingerprint) { s.fingerprint = fingerprint; s.revision++; }
  return messages;
}
const stamp = s => ({ instanceId: s.instanceId, generation: s.generation });
const info = s => ({ ...stamp(s), sessionId: s.sessionId, title: title(s.ctx), busy: busy(s), access: s.access });
const clean = s => { const now = Date.now(); for (const [k, g] of s.grants) if (g.until <= now) s.grants.delete(k); };
const keyOf = r => JSON.stringify([r.peerId, r.connectionId]);
const show = (ctx, text, type = 'info') => { try { ctx?.ui?.notify?.(text, type); } catch {} };
const footer = (ctx, text) => { try { ctx?.ui?.setStatus?.('omp-mobile-live', text); } catch {} };

function runAdmission(pi, s, id, text, record) {
  s.admitting = id;
  const final = state => { if (s.admitting === id) s.admitting = null; record.state = state; return state; };
  try {
    // Current OMP resolves followUp on queue admission, not model completion. If
    // the desktop starts a turn first, this cannot steer or interrupt that turn.
    return Promise.resolve(pi.sendUserMessage(text, { deliverAs: 'followUp' }))
      .then(() => final('accepted'), e => final(e?.name === 'PromptDroppedError' ? 'dropped' : 'unknown'));
  } catch (e) { return Promise.resolve(final(e?.name === 'PromptDroppedError' ? 'dropped' : 'unknown')); }
}
async function bounded(promise) {
  let timer;
  try { return await Promise.race([promise, new Promise(resolve => { timer = setTimeout(() => resolve('unknown'), 900); timer.unref?.(); })]); }
  finally { clearTimeout(timer); }
}

export default function mobileLive(pi) { return registerMobileLive(pi); }

// Explicit test seam. The OMP entry above always uses the private Unix publisher;
// no environment switch or remote packet can select a different transport.
export function registerMobileLive(pi, { publishEndpoint = publish } = {}) {
  let current = null, room = null, counter = 0, serial = 0, stopped = false, transitioning = false;
  let pausedSessionId = null, choice = 'inherit', localAccess = 'prompt', localPolicyRevision, cancelMonitor = null, lastFailure = '';
  const retire = () => {
    const s = room; room = null;
    if (!s) return;
    s.closed = true; s.grants.clear(); s.seen.clear(); s.partial = '';
    s.endpoint?.close(); footer(s.ctx, undefined);
  };
  const guard = s => {
    if (room !== s || s.closed || stopped || transitioning || session(s.ctx) !== s.sessionId) fail('gone');
    let p;
    try { p = policy(); } catch { s.grants.clear(); fail('denied'); }
    // Changing machine policy invalidates *all* old grants, including /on-only grants,
    // before any new reads/admissions, even in other already-running OMP processes.
    if (p.revision !== s.policyRevision || (!s.manual && !p.enabled)) { s.grants.clear(); fail('stale'); }
  };
  async function dispatch(s, r) {
    guard(s);
    if (r.op === 'info') return info(s); // metadata only; granted devices only at outer daemon
    if (!['attach', 'snapshot', 'prompt', 'detach'].includes(r.op)) fail('unsupported');
    if (!Number.isSafeInteger(r.generation) || r.generation !== s.generation) fail('stale');
    if (!validPeer(r.peerId) || !validPeer(r.connectionId)) fail('denied');
    clean(s);
    const who = keyOf(r);
    let grant = s.grants.get(who);
    if (r.op === 'attach') {
      const access = r.access ?? s.access;
      if (!['view', 'prompt'].includes(access) || (s.access === 'view' && access !== 'view')) fail('denied');
      // The outer daemon authenticates peerId/connectionId via pinned Noise. A
      // reconnect replaces this device's previous connection, not another user's.
      for (const [k, other] of s.grants) if (other.peerId === r.peerId && k !== who) s.grants.delete(k);
      if (!grant || grant.access !== access) {
        if (!grant && s.grants.size >= MAX_GRANTS) fail('busy');
        grant = { grant: random(32), access, peerId: r.peerId, until: 0 };
        s.grants.set(who, grant);
      }
      grant.until = Date.now() + LEASE_MS;
      return { ...stamp(s), grant: grant.grant, access: grant.access };
    }
    if (!grant || !equalKey(r.grant, grant.grant)) fail('denied');
    if (r.op === 'detach') { s.grants.delete(who); return { detached: true }; }
    grant.until = Date.now() + LEASE_MS;
    if (r.op === 'snapshot') {
      const messages = snapshot(s);
      return { ...info(s), access: grant.access, revision: s.revision, messages };
    }
    if (grant.access !== 'prompt') fail('denied');
    if (!validId(r.id) || !validText(r.text)) fail('invalid');
    const hash = digest(r.text), previous = s.seen.get(r.id);
    if (previous) {
      if (previous.peerId !== r.peerId) fail('denied');
      if (previous.hash !== hash) fail('invalid');
      if (previous.state === 'dropped') fail('dropped');
      return { id: r.id, state: previous.state }; // never submit twice or replay uncertain data
    }
    if (s.seen.size >= MAX_SENDS) fail('limit');
    if (busy(s)) fail('busy');
    const record = { hash, peerId: r.peerId, state: 'unknown' };
    s.seen.set(r.id, record);
    const result = await bounded(runAdmission(pi, s, r.id, r.text, record));
    guard(s);
    if (s.grants.get(who) !== grant) fail('denied');
    if (result === 'dropped') fail('dropped');
    return { id: r.id, state: result };
  }

  async function refresh(report = false) {
    const observed = room;
    try {
      const ctx = current, id = session(ctx);
      if (!id || stopped || transitioning || typeof pi.sendUserMessage !== 'function') { retire(); return; }
      const p = policy();
      if (choice === 'current' && localPolicyRevision !== p.revision) choice = 'inherit';
      const manual = choice === 'current';
      const access = manual ? localAccess : p.access;
      if (choice === 'paused' || (!manual && !p.enabled)) { retire(); return; }
      if (room && room.sessionId === id && room.policyRevision === p.revision && room.access === access && room.manual === manual) {
        clean(room); return;
      }
      retire();
      const s = { ctx, instanceId: random(16), generation: ++counter, sessionId: id,
        policyRevision: p.revision, manual, access, grants: new Map(), seen: new Map(),
        revision: 0, fingerprint: null, partial: '', admitting: null, closed: false, endpoint: null };
      room = s;
      try {
        const endpoint = await publishEndpoint(s.instanceId, req => dispatch(s, req));
        if (room !== s || s.closed) { endpoint.close(); return; }
        s.endpoint = endpoint; guard(s);
        footer(ctx, s.access === 'view' ? 'Mobile Live · 仅查看' : 'Mobile Live · 已配对设备可加入');
        lastFailure = '';
      } catch (e) { if (room === s) retire(); throw e; }
    } catch (e) {
      if (room && room === observed) retire();
      // No secret, path, token, socket descriptor, title or arbitrary exception reaches UI/logs.
      const code = e?.liveCode || 'unavailable';
      if (report || lastFailure !== code) {
        lastFailure = code;
        show(current, code === 'path_too_long' ? '本地 socket 路径太长，请给插件与 daemon 指定相同的短路径 OMP_MOBILE_LIVE_DIR。'
          : '未公开会话：请检查 Linux/macOS 运行环境、插件接口和私有目录权限（0700）。', 'warning');
      }
    }
  }
  function monitor(ctx) {
    if (cancelMonitor || !session(ctx)) return;
    if (typeof ctx.setInterval === 'function' && typeof ctx.clearTimer === 'function') {
      const timer = ctx.setInterval(() => refresh(), 4000); cancelMonitor = () => ctx.clearTimer(timer);
    } else {
      const timer = setInterval(() => { void refresh(); }, 4000); timer.unref?.(); cancelMonitor = () => clearInterval(timer);
    }
  }
  function before() {
    ++serial; transitioning = true; retire();
  }
  async function after(_event, ctx) {
    if (!session(ctx) || typeof pi.sendUserMessage !== 'function') { before(); current = null; return; }
    ++serial; retire(); stopped = false; transitioning = false; current = ctx;
    if (pausedSessionId !== session(ctx)) pausedSessionId = null;
    choice = pausedSessionId ? 'paused' : 'inherit'; localPolicyRevision = undefined; monitor(ctx); await refresh();
  }
  pi.on('session_start', after);
  for (const evt of ['session_before_branch', 'session_before_switch', 'session_before_tree']) pi.on(evt, before);
  for (const evt of ['session_switch', 'session_branch', 'session_tree', 'session_clear']) pi.on(evt, after);
  pi.on('session_shutdown', () => {
    ++serial; stopped = true; transitioning = true; retire(); current = null;
    try { cancelMonitor?.(); } catch {} cancelMonitor = null;
  });
  const stream = (e, ctx) => {
    const s = room;
    if (s && !s.closed && session(ctx || s.ctx) === s.sessionId && e?.message?.role === 'assistant') s.partial = textOf(e.message);
  };
  pi.on('message_start', stream); pi.on('message_update', stream);
  pi.on('message_end', (e, ctx) => {
    if (room && session(ctx || room.ctx) === room.sessionId && e?.message?.role === 'assistant') room.partial = '';
  });
  pi.registerCommand('mobile-live', {
    description: 'Allow your paired OMP Mobile device to join this TUI without taking it over.',
    handler: async (args, ctx) => {
      const [op = 'status', access = 'prompt', extra] = String(args || '').trim().toLowerCase().split(/\s+/);
      if (!session(ctx) || typeof pi.sendUserMessage !== 'function') {
        show(ctx, '只支持具有扩展接口的本地 OMP 交互主会话（不包括子代理、RPC、原生 Collab 访客）。', 'warning'); return;
      }
      if (extra || !['view', 'prompt'].includes(access)) { show(ctx, '/mobile-live enable [view|prompt] · on [view|prompt] · off · disable · status'); return; }
      current = ctx;
      if (op === 'disable') {
        ++serial; pausedSessionId = session(ctx); choice = 'paused'; retire();
        try { writePolicy(false, 'view'); show(ctx, '已在此用户下停用长期手机协作；旧授权失效，电脑会话继续。'); }
        catch { show(ctx, '当前 TUI 已停止；无法写入全局停用策略，请检查配置目录权限。', 'warning'); }
        return;
      }
      if (op === 'off') { ++serial; pausedSessionId = session(ctx); choice = 'paused'; retire(); show(ctx, '本会话不再接受手机加入；电脑会话继续。'); return; }
      if (op === '' || op === 'status') {
        show(ctx, room?.endpoint ? '这个会话已可在配对手机上选择；/mobile-live off 可立即停止。'
          : '这个会话暂未公开。用 /mobile-live enable 一次性允许配对手机发现会话，或 /mobile-live on 仅开本次。');
        return;
      }
      if (op !== 'enable' && op !== 'on') { show(ctx, '/mobile-live enable [view|prompt] · on [view|prompt] · off · disable · status'); return; }
      const generation = ++serial, id = session(ctx);
      const yes = await ctx.ui.confirm(op === 'enable' ? '长期允许已配对的 OMP Mobile 设备？' : '只允许配对的手机加入本会话？',
        (op === 'enable' ? '这个系统用户下已装本插件的当前及以后的交互主会话都会出现在已授权手机上。' : '只开放这个交互主会话，切换后不继承本次授权。') +
        '手机可读最近 24 条用户/助手文字。' + (access === 'view' ? '本设置只读。' : '手机可发普通提问并使用原有模型预算；工具与审批沿用电脑，不提供远程批准或终端按键。') +
        '不需再复制会话链接。本会话用 off 撤销，长期授权用 disable 撤销。');
      if (!yes || generation !== serial || id !== session(ctx)) return;
      try {
        const p = op === 'enable' ? writePolicy(true, access) : policy();
        pausedSessionId = null; localPolicyRevision = p.revision; localAccess = access; choice = op === 'enable' ? 'inherit' : 'current';
        transitioning = false; stopped = false; monitor(ctx); await refresh(true);
        if (room?.endpoint) show(ctx, '已就绪。在 OMP Mobile 已配对的电脑下选择「协作会话」；不需要链接。');
      } catch { show(ctx, '未能写入私有策略或启用当前 TUI；请检查用户配置目录权限。', 'warning'); }
    },
  });
}
