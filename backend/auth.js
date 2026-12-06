// Accounts and sign-in. Two user groups:
//   - admin: exactly one account, created from ADMIN_PHONE + ADMIN_PASSWORD in .env. Can open /admin.
//   - user:  customers. An account is made when someone signs up on the website, or automatically
//            when a guest checks out (from the phone number and email they enter).
// A checkout account has no password until the customer sets one (optional box at checkout, or
// later by signing up with the same phone number). Until then nobody can sign in to it.
// Everyone signs in with phone + password. The session is an HMAC-signed, httpOnly cookie.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { config } from './config.js';
import { nowIst } from '../database/time.js';

const scrypt = promisify(crypto.scrypt);
const COOKIE = 'adr_session';
const MAX_PASSWORD = 128;

// ---------- Passwords (scrypt, random salt per user) ----------
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

export async function verifyPassword(password, stored) {
  const [scheme, salt, hash] = String(stored || '').split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64url');
  const actual = await scrypt(password, Buffer.from(salt, 'base64url'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

/** Returns an error message for an unacceptable new password, or ''. */
export function passwordProblem(password) {
  if (typeof password !== 'string' || password.length < config.users.minPasswordLength) return `Use at least ${config.users.minPasswordLength} characters.`;
  if (password.length > MAX_PASSWORD) return 'That password is too long.';
  return '';
}

// Same rule as checkout: a 10-digit Indian mobile, with +91 / 0 prefixes removed.
export const normalizePhone = (v) => String(v ?? '').replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '');
const validPhone = (p) => /^[6-9]\d{9}$/.test(p);
// The admin number is only a sign-in name, so any 10 digits are allowed for it.
const validAdminPhone = (p) => /^\d{10}$/.test(p);

const newUserId = () => `U-${crypto.randomBytes(6).toString('hex')}`;

// ---------- Sessions ----------
const sign = (value) => crypto.createHmac('sha256', config.admin.sessionSecret).update(value).digest('base64url');

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return '';
}

// The password hash is part of the signature, so changing a password signs out every old session.
const sessionSig = (user, exp) => sign(`${user.id}.${exp}.${user.passwordHash}`);

export function startSession(res, user) {
  const ms = user.role === 'admin' ? config.admin.sessionHours * 3600 * 1000 : config.users.sessionDays * 86400 * 1000;
  const exp = String(Date.now() + ms);
  res.cookie(COOKIE, `${user.id}.${exp}.${sessionSig(user, exp)}`, {
    httpOnly: true, sameSite: 'strict', secure: config.isProd, maxAge: ms, path: '/'
  });
}

export const publicUser = (u) => (u ? { id: u.id, name: u.name, phone: u.phone, email: u.email || '', role: u.role } : null);

/**
 * Orders show in a customer's account only if they were placed while signed in to it (or while
 * setting its password at checkout). Guest orders are grouped under the account for the admin, but
 * stay private to whoever holds the order link: knowing a phone number never reveals someone's orders.
 */
export const ownsOrder = (user, order) => Boolean(user && order.userId === user.id && !order.placedAsGuest);

// ---------- Brute-force protection (in memory) ----------
const WINDOW_MS = 15 * 60 * 1000;
function limiter(max) {
  const hits = new Map();
  return {
    blocked(key) { const r = hits.get(key); return Boolean(r && Date.now() - r.first < WINDOW_MS && r.count >= max); },
    hit(key) {
      const r = hits.get(key); const now = Date.now();
      hits.set(key, !r || now - r.first >= WINDOW_MS ? { first: now, count: 1 } : { ...r, count: r.count + 1 });
    },
    clear(key) { hits.delete(key); }
  };
}

// Creates (or updates) the single admin account from .env, and makes sure no one else is admin.
export async function ensureAdmin(db) {
  const { phone, password } = config.admin;
  const configured = Boolean(phone && password);
  if (configured && !validAdminPhone(phone)) {
    console.warn('ADMIN_PHONE must be 10 digits; admin sign-in is disabled.');
  }
  const adminPhone = configured && validAdminPhone(phone) ? phone : null;

  for (const u of await db.users.list()) {
    if (u.role === 'admin' && u.phone !== adminPhone) await db.users.update(u.id, { role: 'user' });
  }
  if (!adminPhone) return null;

  const existing = await db.users.byPhone(adminPhone);
  if (existing) {
    const changes = {};
    if (existing.role !== 'admin') changes.role = 'admin';
    if (!(await verifyPassword(password, existing.passwordHash))) changes.passwordHash = await hashPassword(password);
    return Object.keys(changes).length ? db.users.update(existing.id, changes) : existing;
  }
  const now = nowIst();
  return db.users.create({
    id: newUserId(), name: 'Admin', phone: adminPhone, role: 'admin',
    passwordHash: await hashPassword(password), createdAt: now, updatedAt: now
  });
}

export function createAuth(db) {
  const loginIp = limiter(10);
  const loginPhone = limiter(5);
  const signupIp = limiter(10);

  // The signed-in account for this request, or null. Looked up once per request.
  function currentUser(req) {
    if (!req._userLookup) {
      req._userLookup = (async () => {
        const [id, exp, sig] = readCookie(req, COOKIE).split('.');
        if (!id || !exp || !sig || Number(exp) <= Date.now()) return null;
        const user = await db.users.get(id);
        if (!user || !user.passwordHash || !safeEqual(sessionSig(user, exp), sig)) return null;
        return user;
      })();
    }
    return req._userLookup;
  }

  // Express 4 doesn't catch rejected promises, so errors are passed to next() by hand.
  const guard = (check) => (req, res, next) => check(req, res).then((ok) => ok && next(), next);

  const requireUser = guard(async (req, res) => {
    const user = await currentUser(req);
    if (!user) { res.status(401).json({ error: 'Please sign in to continue.' }); return false; }
    req.user = user;
    return true;
  });

  const requireAdmin = guard(async (req, res) => {
    const user = await currentUser(req);
    if (!user) { res.status(401).json({ error: 'Please sign in.' }); return false; }
    if (user.role !== 'admin') { res.status(403).json({ error: 'This account does not have admin access.' }); return false; }
    req.user = user;
    return true;
  });

  /**
   * The customer account for a checkout, keyed by phone number: the signed-in customer, the existing
   * account with that number, or a new one. `password` (optional) sets the password on a new account
   * or on one that doesn't have a password yet, and signs the customer in.
   * Returns { user, status } with status 'signed-in' | 'created' | 'created-guest' | 'claimed' | 'existing' | 'none'.
   * Only 'signed-in', 'created' and 'claimed' prove the account is the customer's own.
   */
  async function accountForCheckout(req, res, customer, password) {
    const signedIn = await currentUser(req);
    if (signedIn && signedIn.role !== 'admin') return { user: signedIn, status: 'signed-in' };
    if (customer.phone === config.admin.phone) return { user: null, status: 'none' }; // never attach orders to the admin

    const now = nowIst();
    const existing = await db.users.byPhone(customer.phone);
    if (existing && existing.role === 'admin') return { user: null, status: 'none' };
    if (existing && existing.passwordHash) return { user: existing, status: 'existing' };
    if (existing) {
      if (!password) return { user: existing, status: 'existing' };
      const user = await db.users.update(existing.id, { name: customer.name, email: customer.email, passwordHash: await hashPassword(password) });
      startSession(res, user);
      return { user, status: 'claimed' };
    }
    let user;
    try {
      user = await db.users.create({
        id: newUserId(), name: customer.name, phone: customer.phone, email: customer.email, role: 'user',
        passwordHash: password ? await hashPassword(password) : '', createdAt: now, updatedAt: now
      });
    } catch (err) {
      // Two checkouts with the same new number at once: MySQL's unique phone index stops the second.
      if (err.code === 'ER_DUP_ENTRY') return { user: await db.users.byPhone(customer.phone), status: 'existing' };
      throw err;
    }
    if (!password) return { user, status: 'created-guest' };
    startSession(res, user);
    return { user, status: 'created' };
  }

  async function signup(req, res) {
    if (signupIp.blocked(req.ip)) return res.status(429).json({ error: 'Too many sign-ups from this network. Try again later.' });
    const body = req.body || {};
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : '';
    const phone = normalizePhone(body.phone);
    const password = typeof body.password === 'string' ? body.password : '';
    const fields = {};
    if (name.length < 2) fields.name = 'Please enter your name.';
    if (!validPhone(phone)) fields.phone = 'Enter a valid 10-digit Indian mobile number.';
    if (passwordProblem(password)) fields.password = passwordProblem(password);
    if (Object.keys(fields).length) return res.status(400).json({ error: 'Please check your details.', fields });

    const taken = () => res.status(409).json({ error: 'An account with this phone number already exists. Please sign in.', fields: { phone: 'Already registered.' } });
    // The admin's phone is reserved, so nobody can sign up as (or get mixed up with) the admin.
    if (phone === config.admin.phone) return taken();
    signupIp.hit(req.ip);
    const now = nowIst();
    const existing = await db.users.byPhone(phone);
    let user;
    if (existing) {
      // An account made at checkout without a password: setting one now takes it over.
      if (existing.passwordHash || existing.role === 'admin') return taken();
      user = await db.users.update(existing.id, { name, passwordHash: await hashPassword(password) });
    } else {
      try {
        user = await db.users.create({
          id: newUserId(), name, phone, role: 'user',
          passwordHash: await hashPassword(password), createdAt: now, updatedAt: now
        });
      } catch (err) {
        // Two sign-ups with the same number at once: MySQL's unique phone index stops the second.
        if (err.code === 'ER_DUP_ENTRY') return taken();
        throw err;
      }
    }
    startSession(res, user);
    res.status(201).json({ user: publicUser(user) });
  }

  async function login(req, res) {
    const phone = normalizePhone(req.body?.phone);
    const password = typeof req.body?.password === 'string' ? req.body.password.slice(0, MAX_PASSWORD) : '';
    if (loginIp.blocked(req.ip) || loginPhone.blocked(phone)) {
      return res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
    }
    const user = validPhone(phone) || validAdminPhone(phone) ? await db.users.byPhone(phone) : null;
    // Hash even when there's no password to check, so response time doesn't reveal which numbers are registered.
    const ok = user?.passwordHash ? await verifyPassword(password, user.passwordHash) : (await hashPassword(password), false);
    if (!ok) {
      loginIp.hit(req.ip); loginPhone.hit(phone);
      return res.status(401).json({ error: 'Incorrect phone number or password.' });
    }
    loginIp.clear(req.ip); loginPhone.clear(phone);
    startSession(res, user);
    res.json({ user: publicUser(user) });
  }

  function logout(req, res) {
    res.clearCookie(COOKIE, { path: '/' });
    res.json({ ok: true });
  }

  const me = async (req, res) => res.json({ user: publicUser(await currentUser(req)) });

  return { currentUser, requireUser, requireAdmin, accountForCheckout, signup, login, logout, me };
}
