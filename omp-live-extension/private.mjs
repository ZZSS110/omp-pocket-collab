// Same Unix login is the plugin/daemon trust boundary. Never publish a TCP listener.
import * as fs from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';

export const random = n => randomBytes(n).toString('hex');
export const exactKey = value => typeof value === 'string' && value.length === 64 && /^[a-f0-9]+$/.test(value);
export const equalKey = (a, b) => exactKey(a) && exactKey(b) && timingSafeEqual(Buffer.from(a, 'ascii'), Buffer.from(b, 'ascii'));
export const error = code => Object.assign(new Error(code), { liveCode: code });
export const fail = code => { throw error(code); };

function posix() {
  if (typeof process.getuid !== 'function' || !fs.constants.O_NOFOLLOW) fail('unsupported');
}
function ownerOnly(stat) { return stat.uid === process.getuid() && (stat.mode & 0o077) === 0; }
export function assertPrivate(path, type) {
  posix();
  const s = fs.lstatSync(path);
  if (!ownerOnly(s) || !(type === 'dir' ? s.isDirectory() : type === 'sock' ? s.isSocket() : s.isFile())) fail('denied');
  return s;
}
function parentSafe(dir) {
  // Protect against replacement of the otherwise-private child. A sticky root-owned
  // temp dir is permitted; this matters for short per-user runtime directories.
  const p = fs.lstatSync(dirname(dir)), uid = process.getuid();
  if (!p.isDirectory() || (p.uid !== uid && p.uid !== 0) ||
      ((p.mode & 0o022) && !(p.uid === 0 && (p.mode & 0o1000)))) fail('denied');
}
export function privateDir(dir, create) {
  posix();
  if (create) fs.mkdirSync(dir, { mode: 0o700, recursive: true });
  parentSafe(dir);
  return assertPrivate(dir, 'dir');
}
export function runtimeDir() {
  const override = process.env.OMP_MOBILE_LIVE_DIR;
  if (override && !isAbsolute(override)) fail('unsupported');
  return resolve(override || join(homedir(), '.omp-mobile', 'live'));
}
function policyFile() {
  const base = process.env.XDG_CONFIG_HOME;
  return join(base && isAbsolute(base) ? base : join(homedir(), '.config'), 'omp-mobile-live', 'policy.json');
}
const defaultPolicy = () => ({ v: 1, revision: 'never', enabled: false, access: 'view' });

export function policy() {
  posix();
  const f = policyFile();
  try {
    privateDir(dirname(f), false);
    const fd = fs.openSync(f, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW);
    try {
      const s = fs.fstatSync(fd);
      if (!ownerOnly(s) || !s.isFile() || s.size > 1024) fail('denied');
      const b = Buffer.alloc(1025);
      const n = fs.readSync(fd, b, 0, b.length, null);
      if (n > 1024) fail('denied');
      const p = JSON.parse(b.toString('utf8', 0, n));
      if (p?.v !== 1 || typeof p.enabled !== 'boolean' || !['prompt', 'view'].includes(p.access) ||
          typeof p.revision !== 'string' || !/^[0-9a-f]{32}$/.test(p.revision)) fail('denied');
      return p;
    } finally { fs.closeSync(fd); }
  } catch (e) {
    if (e.code === 'ENOENT') return defaultPolicy();
    fail('denied');
  }
}
export function writePolicy(enabled, access) {
  const p = policy(), target = policyFile(), dir = dirname(target);
  privateDir(dir, true);
  // Enabling an unchanged policy should not invalidate other sessions.
  if (enabled && p.enabled && p.access === access) return p;
  const next = { v: 1, enabled, access, revision: random(16) };
  const tmp = join(dir, '.tmp-' + random(12));
  let temp = false;
  try {
    const fd = fs.openSync(tmp, 'wx', 0o600); temp = true;
    try { fs.fchmodSync(fd, 0o600); fs.writeFileSync(fd, JSON.stringify(next) + '\n'); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(tmp, target); temp = false;
  } finally { if (temp) fs.unlinkSync(tmp); }
  return next;
}
