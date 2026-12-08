// One bounded NDJSON exchange per private UNIX socket. There is no arbitrary URL,
// program, executable, file name or shell command in this protocol.
import { createServer } from 'node:net';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { assertPrivate, equalKey, fail, privateDir, random, runtimeDir } from './private.mjs';

// Connected-stream parser also exercised in memory if the OS denies AF_UNIX.
export function acceptSocket(sock, instanceId, token, ensurePublication, dispatch) {
  sock.unref(); sock.setTimeout(5000, () => sock.destroy());
  sock.on('error', () => {});
  let length = 0, chunks = [], received = false;
  const reply = result => {
    if (sock.destroyed) return;
    const json = JSON.stringify(result);
    if (Buffer.byteLength(json) > 315_000) return sock.end('{"ok":false,"error":"invalid"}\n');
    sock.end(json + '\n');
  };
  sock.on('end', () => { if (!received) sock.destroy(); });
  sock.on('data', chunk => {
    if (received) { sock.destroy(); return; }
    length += chunk.length;
    if (length > 30_000) { received = true; reply({ ok: false, error: 'invalid' }); return; }
    chunks.push(chunk);
    const nl = chunk.indexOf(10);
    if (nl < 0) return;
    received = true;
    if (nl !== chunk.length - 1) { reply({ ok: false, error: 'invalid' }); return; }
    const data = Buffer.concat(chunks); chunks = [];
    let request;
    try { request = JSON.parse(data.toString('utf8')); }
    catch { reply({ ok: false, error: 'invalid' }); return; }
    if (!request || typeof request !== 'object' || Array.isArray(request) || request.v !== 1 ||
        request.instanceId !== instanceId || !equalKey(request.token, token)) {
      reply({ ok: false, error: 'denied' }); return;
    }
    // Recheck after local policy changes; never disclose unexpected exception strings.
    void (async () => {
      try {
        ensurePublication();
        const data = await dispatch(request);
        reply({ ok: true, data });
      } catch (e) { reply({ ok: false, error: e?.liveCode || 'denied' }); }
    })();
  });
}

export async function publish(instanceId, dispatch) {
  const dir = runtimeDir(); privateDir(dir, true);
  const endpoint = join(dir, instanceId + '.sock'), descriptor = join(dir, instanceId + '.json');
  // Be explicit rather than letting the runtime truncate a Unix address.
  if (Buffer.byteLength(endpoint) > 100) fail('path_too_long');
  const token = random(32), sockets = new Set();
  let ended = false, metaStat;
  const server = createServer({ allowHalfOpen: true }, sock => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    acceptSocket(sock, instanceId, token, () => {
      if (ended) fail('gone');
      privateDir(dir, false); const m = assertPrivate(descriptor, 'file'); assertPrivate(endpoint, 'sock');
      if (!metaStat || m.dev !== metaStat.dev || m.ino !== metaStat.ino) fail('denied');
    }, dispatch);
  });
  server.maxConnections = 32;
  await new Promise((ok, reject) => {
    server.once('error', reject);
    server.listen({ path: endpoint, backlog: 16 }, () => { server.removeListener('error', reject); ok(); });
  });
  server.unref(); server.on('error', () => {});
  const close = () => {
    if (ended) return;
    ended = true;
    try {
      const m = fs.lstatSync(descriptor);
      if (metaStat && m.dev === metaStat.dev && m.ino === metaStat.ino) fs.unlinkSync(descriptor);
    } catch {}
    for (const s of sockets) s.destroy();
    // Node/Bun remove the Unix socket they listened on when the server closes.
    server.close();
  };
  try {
    fs.chmodSync(endpoint, 0o600); assertPrivate(endpoint, 'sock');
    const fd = fs.openSync(descriptor, 'wx', 0o600);
    try {
      fs.fchmodSync(fd, 0o600); metaStat = fs.fstatSync(fd);
      fs.writeFileSync(fd, JSON.stringify({ v: 1, instanceId, endpoint, token }) + '\n');
    } finally { fs.closeSync(fd); }
    return { close };
  } catch (e) { close(); throw e; }
}
