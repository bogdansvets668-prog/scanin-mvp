'use strict';

const crypto = require('node:crypto');

const SESSION_COOKIE = 'scanin_session';

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, expectedHex] = storedHash.split(':');
  const actualBuf = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function hashSessionToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

function createSession(db, userId, ttlDays = 30) {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(rawToken);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlDays * 24 * 60 * 60 * 1000).toISOString();
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').run(
    tokenHash,
    userId,
    expiresAt,
    now.toISOString(),
  );
  return { token: rawToken, rawToken, expiresAt };
}

function deleteSession(db, rawToken) {
  if (!rawToken) return;
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashSessionToken(rawToken));
}

function revokeSession(db, req) {
  const cookies = parseCookies(req);
  deleteSession(db, cookies[SESSION_COOKIE]);
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function getAuthenticatedUser(db, req) {
  const cookies = parseCookies(req);
  const rawToken = cookies[SESSION_COOKIE];
  if (!rawToken) return null;
  const tokenHash = hashSessionToken(rawToken);
  const row = db
    .prepare(`
      SELECT u.id, u.email, u.name, u.faculty, u.year, u.languages, u.bio, u.is_mentor, u.email_verified, s.expires_at
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?
    `)
    .get(tokenHash);
  if (!row) return null;
  if (new Date(row.expires_at) <= new Date()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    faculty: row.faculty,
    year: row.year,
    languages: row.languages,
    bio: row.bio,
    isMentor: Boolean(row.is_mentor),
    emailVerified: Boolean(row.email_verified),
    rawToken,
  };
}

function buildSessionCookie(rawToken, req, ttlDays = 30) {
  const maxAge = Math.floor(ttlDays * 24 * 60 * 60);
  const isHttps = req?.headers?.['x-forwarded-proto'] === 'https' || Boolean(req?.socket?.encrypted);
  return `${SESSION_COOKIE}=${encodeURIComponent(rawToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps ? '; Secure' : ''}`;
}

function clearSessionCookieHeader(req) {
  const isHttps = req?.headers?.['x-forwarded-proto'] === 'https' || Boolean(req?.socket?.encrypted);
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isHttps ? '; Secure' : ''}`;
}

function setSessionCookie(res, rawToken, ttlDays = 30) {
  res.setHeader('Set-Cookie', buildSessionCookie(rawToken, null, ttlDays));
}

function clearSessionCookie(reqOrRes) {
  if (reqOrRes && typeof reqOrRes.setHeader === 'function') {
    reqOrRes.setHeader('Set-Cookie', clearSessionCookieHeader(null));
    return;
  }
  return clearSessionCookieHeader(reqOrRes);
}

async function verifyGoogleIdToken(idToken, expectedClientId) {
  if (!expectedClientId) {
    throw new Error('Google Sign-In nie je nakonfigurovaný na serveri (chýba GOOGLE_CLIENT_ID).');
  }
  const url = `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error('Google token nie je platný.');
  }
  const payload = await response.json();
  if (payload.aud !== expectedClientId) {
    throw new Error('Google token nepatrí tejto aplikácii.');
  }
  if (!(payload.email_verified === true || payload.email_verified === 'true') || !payload.email || !payload.sub) {
    throw new Error('Google účet nemá overený e-mail.');
  }
  return {
    sub: String(payload.sub),
    email: String(payload.email).toLowerCase(),
    name: String(payload.name || payload.email.split('@')[0] || 'Študent').slice(0, 60),
  };
}

module.exports = {
  SESSION_COOKIE,
  hashPassword,
  verifyPassword,
  createSession,
  deleteSession,
  revokeSession,
  getAuthenticatedUser,
  getSessionUser: getAuthenticatedUser,
  buildSessionCookie,
  setSessionCookie,
  clearSessionCookie,
  verifyGoogleIdToken,
};
