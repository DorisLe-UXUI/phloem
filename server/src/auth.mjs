// Accounts for the relay: scrypt password hashes, HMAC-signed bearer tokens, revocable sessions, users in SQLite.
// Zero dependencies. The relay never stores plaintext passwords and never emails anyone.
import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
const scryptAsync = promisify(scrypt);
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from './db.mjs';

const TOKEN_TTL = 30 * 24 * 3600 * 1000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export async function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  return `${salt}:${(await scryptAsync(String(password), salt, 32)).toString('hex')}`;
}

export async function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const a = await scryptAsync(String(password), salt, 32), b = Buffer.from(hash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function signToken(userId, secret, now = Date.now(), ttl = TOKEN_TTL) {
  const body = Buffer.from(JSON.stringify({ u: userId, e: now + ttl, n: randomBytes(6).toString('hex') })).toString('base64url');
  const sig = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyToken(token, secret, now = Date.now()) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) return null;
  const expect = createHmac('sha256', secret).update(body).digest('base64url');
  if (expect.length !== sig.length || !timingSafeEqual(Buffer.from(expect), Buffer.from(sig))) return null;
  try {
    const j = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return j && typeof j.u === 'string' && typeof j.e === 'number' && j.e > now ? j.u : null;
  } catch { return null; }
}

/** Returns an error code or null. Codes match the client: name, email, password. */
export function validate(input, { register = false } = {}) {
  const name = String(input?.name || '').trim(), email = String(input?.email || '').trim().toLowerCase(), password = String(input?.password || '');
  if (register && name.length < 2) return 'name';
  if (!EMAIL.test(email) || email.length > 254) return 'email';
  if (password.length < 8 || password.length > 1024) return 'password';
  return null;
}

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

export function createAuth({ dataDir, secret = '', adminEmails = [], adminNeedsGoogle = true }) {
  mkdirSync(dataDir, { recursive: true });
  const db = openDb(join(dataDir, 'phloem.db'));
  if (!secret) {
    // Without AUTH_SECRET the signing key lives in the database, which the backup restores on an ephemeral host. A file
    // next to it is lost each time a free instance sleeps and wakes, and every token then dies (users signed out).
    db.raw.exec('CREATE TABLE IF NOT EXISTS relay_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    const row = db.raw.prepare("SELECT value FROM relay_meta WHERE key = 'auth_secret'").get();
    if (row) secret = row.value;
    else {
      const f = join(dataDir, 'auth-secret');
      secret = existsSync(f) ? readFileSync(f, 'utf8').trim() : randomBytes(32).toString('hex');
      db.raw.prepare("INSERT INTO relay_meta (key, value) VALUES ('auth_secret', ?)").run(secret);
    }
  }
  // One-time migration from the JSON store the first version used.
  const legacy = join(dataDir, 'users.json');
  if (existsSync(legacy)) {
    try {
      for (const u of JSON.parse(readFileSync(legacy, 'utf8'))) if (!db.users.byEmail(u.email)) db.users.insert({ id: u.id, name: u.name, email: u.email, brand: u.brand || '', password: u.password, createdAt: u.createdAt });
      renameSync(legacy, `${legacy}.migrated`);
    } catch (e) { console.error('[auth] users.json migration failed:', e?.message || e); }
  }
  // Admin = an ADMIN_EMAILS address whose ownership Google has proven (signed in with Google once); the AI is open to
  // admins and to users an admin granted (or who redeemed an admin's code).
  const isAdmin = (u) => adminEmails.includes(String(u.email).toLowerCase()) && (!adminNeedsGoogle || !!u.google_sub);
  const pub = (u) => { const admin = isAdmin(u); return { id: u.id, name: u.name, email: u.email, brand: u.brand || '', createdAt: u.created_at || u.createdAt, ai: admin || !!u.ai_access, admin, ...(!admin && adminEmails.includes(String(u.email).toLowerCase()) ? { adminPending: true } : {}) }; };
  const session = (u, agent) => { const token = signToken(u.id, secret); db.sessions.add(token, u.id, agent); return { token, user: pub(u) }; };

  return {
    db,
    secret,
    async register(input, agent = '') {
      const code = validate(input, { register: true });
      if (code) throw fail(400, code, { name: 'Tên cần ít nhất 2 ký tự.', email: 'Email không hợp lệ.', password: 'Mật khẩu cần ít nhất 8 ký tự.' }[code]);
      const email = String(input.email).trim().toLowerCase();
      if (db.users.byEmail(email)) throw fail(409, 'exists', 'Email này đã có tài khoản. Hãy đăng nhập.');
      const u = db.users.insert({ id: `u_${randomBytes(8).toString('hex')}`, name: String(input.name).trim().slice(0, 80), email, brand: String(input.brand || '').trim().slice(0, 80), password: await hashPassword(input.password), createdAt: new Date().toISOString() });
      return session(u, agent);
    },
    async login(input, agent = '') {
      const code = validate(input);
      if (code) throw fail(400, code, code === 'email' ? 'Email không hợp lệ.' : 'Mật khẩu cần ít nhất 8 ký tự.');
      const u = db.users.byEmail(String(input.email).trim().toLowerCase());
      if (!u) throw fail(404, 'notfound', 'Chưa có tài khoản với email này.');
      if (!(await verifyPassword(input.password, u.password))) throw fail(401, 'badpass', 'Mật khẩu không đúng.');
      return session(u, agent);
    },
    /** Google Sign-In: the relay verified the ID token with Google. Matched by Google subject first; an existing
     *  password account with that email is linked only when its owner is signed in (otherwise anyone who pre-registered
     *  the victim's email would own the Google login too). */
    async loginWithGoogle(profile, agent = '', linkedUserId = '') {
      const email = String(profile.email).trim().toLowerCase();
      const sub = String(profile.sub || '');
      let u = db.users.byGoogle(sub);
      if (!u) {
        u = db.users.byEmail(email);
        if (u && !u.google_sub) {
          // Google proved this email belongs to the person signing in. A password account nobody verified could have been
          // pre-registered by someone else: unless its owner is the one signed in right now, its password and sessions die.
          db.users.linkGoogle(u.id, sub);
          if (linkedUserId !== u.id) { db.users.setPassword(u.id, await hashPassword(randomBytes(24).toString('hex'))); db.sessions.removeAll(u.id); }
          u = db.users.byId(u.id);
        }
        if (!u) u = db.users.insert({ id: `u_${randomBytes(8).toString('hex')}`, name: String(profile.name || email.split('@')[0]).slice(0, 80), email, brand: '', password: await hashPassword(randomBytes(24).toString('hex')), createdAt: new Date().toISOString(), googleSub: sub });
      }
      return session(u, agent || 'google');
    },
    /** Token → user, or null when the signature, expiry or the session row (revoked) fails. */
    me(token) {
      const id = verifyToken(token, secret);
      if (!id) return null;
      if (db.sessions.check(token) !== id) return null;
      const u = db.users.byId(id);
      return u ? pub(u) : null;
    },
    /** Full user row by token (for admin / AI checks). */
    meRow(token) { const id = verifyToken(token, secret); if (!id || db.sessions.check(token) !== id) return null; return db.users.byId(id) || null; },
    isAdmin,
    pub,
    /** A new session for a user already signed in elsewhere (one-time hand-off to Phloem served on the user's own Mac). */
    sessionFor(userId, agent) { const u = db.users.byId(userId); return u ? session(u, agent || 'handoff') : null; },
    logout(token) { db.sessions.remove(token); },
    logoutAll(userId) { db.sessions.removeAll(userId); },
    count() { return db.users.count(); },
  };
}
