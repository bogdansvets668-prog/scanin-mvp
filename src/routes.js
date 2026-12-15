'use strict';

const crypto = require('node:crypto');
const {
  hashPassword,
  verifyPassword,
  createSession,
  getSessionUser,
  revokeSession,
  buildSessionCookie,
  clearSessionCookie,
  verifyGoogleIdToken,
} = require('./auth');
const { sendVerificationEmail } = require('./mailer');

const FACULTIES = new Set(['FEI', 'FBERG', 'SvF']);
const MAX_BODY_BYTES = 2_500_000;
const OTP_TTL_MS = 15 * 60 * 1000;
const OTP_RESEND_COOLDOWN_MS = 30 * 1000;
const OTP_MAX_ATTEMPTS = 5;

function isAllowedEmail(email, config) {
  const domains = config.allowedEmailDomains || [];
  if (!domains.length) return true;
  const at = email.lastIndexOf('@');
  if (at < 1) return false;
  const domain = email.slice(at + 1).toLowerCase();
  return domains.includes(domain);
}

function allowedEmailError(config) {
  const domains = config.allowedEmailDomains || ['student.tuke.sk'];
  const formatted = domains.map((d) => `@${d}`).join(', ');
  return `Registrácia je povolená iba so študentskou adresou (${formatted}). Učiteľské (@tuke.sk) ani súkromné e-maily nie sú povolené.`;
}

function hashOtp(email, code) {
  return crypto.createHash('sha256').update(`${email}:${String(code).trim()}`).digest();
}

function makeId(prefix = 'id') {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(5).toString('hex')}`;
}

function normalize(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('sk-SK');
}

function canonicalCourseTitle(value) {
  return normalize(
    String(value || '')
      .replace(/[\uFFFD\u0000-\u001F]/g, ' ')
      .replace(/\([^)]{1,35}\)\s*$/, '')
      .replace(/[\s\-–—_:;,.()]+/g, ' ')
      .trim()
  ).replace(/[^a-z0-9]+/g, '');
}

function sendJson(res, status, data, extraHeaders = {}) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Požiadavka je príliš veľká.'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Neplatný JSON formát.'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function findExistingSubject(db, title) {
  const key = canonicalCourseTitle(title);
  if (!key) return null;
  const rows = db.prepare('SELECT * FROM subjects').all();
  return rows.find((s) => canonicalCourseTitle(s.title) === key) || null;
}

function assignAutoMentor(db, subject) {
  if (!subject) return '';
  const tokens = normalize(subject.title)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 3);

  const mentors = db.prepare('SELECT id, name, faculty FROM users WHERE is_mentor = 1').all();
  if (!mentors.length) return '';

  const subjectsMap = new Map(db.prepare('SELECT id, title FROM subjects').all().map((s) => [s.id, s.title]));
  const mentorSubRows = db.prepare('SELECT user_id, subject_id FROM mentor_subjects').all();

  const ranked = mentors
    .map((m) => {
      const mSubs = mentorSubRows.filter((r) => r.user_id === m.id).map((r) => r.subject_id);
      const score = mSubs.reduce((sum, sid) => {
        const title = subjectsMap.get(sid);
        if (!title) return sum;
        const normTitle = normalize(title);
        return sum + tokens.filter((t) => normTitle.includes(t)).length;
      }, 0);
      return { mentor: m, score, hasSubject: mSubs.includes(subject.id) };
    })
    .sort((a, b) => b.score - a.score);

  const picked =
    ranked[0]?.score > 0
      ? ranked[0]
      : ranked.find((x) => x.mentor.faculty === (subject.faculty || 'FEI')) || ranked[0];

  if (!picked) return '';
  if (!picked.hasSubject) {
    db.prepare('INSERT OR IGNORE INTO mentor_subjects (user_id, subject_id, is_auto) VALUES (?, ?, 1)').run(
      picked.mentor.id,
      subject.id
    );
  }
  return picked.mentor.name;
}

function unlinkAutoMentorIfUnused(db, subjectId, userId) {
  const usedByOthers = db
    .prepare('SELECT 1 FROM user_subjects WHERE subject_id = ? AND user_id != ? LIMIT 1')
    .get(subjectId, userId);
  const usedInRequests = db
    .prepare('SELECT 1 FROM mentoring_requests WHERE subject_id = ? LIMIT 1')
    .get(subjectId);
  if (!usedByOthers && !usedInRequests) {
    db.prepare('DELETE FROM mentor_subjects WHERE subject_id = ? AND is_auto = 1').run(subjectId);
  }
}

function buildBootstrapPayload(db, user, config) {
  const subjects = db
    .prepare(
      `SELECT id, code, title, faculty, term, period, created_by AS createdBy, is_catalog AS catalog
       FROM subjects
       WHERE created_by IS NULL OR created_by = ?`
    )
    .all(user ? user.id : '')
    .map((s) => ({ ...s, catalog: Boolean(s.catalog) }));

  let mySubjectIds = [];
  const mySubjectTerms = {};
  if (user) {
    const mine = db.prepare('SELECT subject_id, custom_term FROM user_subjects WHERE user_id = ?').all(user.id);
    mySubjectIds = mine.map((r) => r.subject_id);
    for (const r of mine) {
      if (r.custom_term) mySubjectTerms[r.subject_id] = r.custom_term;
    }
  }

  const questionRows = db
    .prepare(
      `SELECT id, subject_id AS subjectId, author_id AS authorId, author_name AS author,
              title, body, solved, is_sample AS sample, created_at AS createdAt
       FROM questions
       ORDER BY created_at DESC`
    )
    .all();

  const answerRows = db
    .prepare(
      `SELECT id, question_id AS questionId, author_id AS authorId, author_name AS author,
              body, created_at AS createdAt
       FROM answers
       ORDER BY created_at ASC`
    )
    .all();

  const answersByQ = new Map();
  for (const a of answerRows) {
    if (!answersByQ.has(a.questionId)) answersByQ.set(a.questionId, []);
    answersByQ.get(a.questionId).push({
      id: a.id,
      authorId: a.authorId,
      author: a.author,
      body: a.body,
      createdAt: a.createdAt,
    });
  }

  const questions = questionRows.map((q) => ({
    ...q,
    solved: Boolean(q.solved),
    sample: Boolean(q.sample),
    answers: answersByQ.get(q.id) || [],
  }));

  const mentorSubRows = db.prepare('SELECT user_id, subject_id FROM mentor_subjects').all();
  const mentorSubsMap = new Map();
  for (const r of mentorSubRows) {
    if (!mentorSubsMap.has(r.user_id)) mentorSubsMap.set(r.user_id, []);
    mentorSubsMap.get(r.user_id).push(r.subject_id);
  }

  let requests = [];
  let messages = [];
  let meetings = [];
  const readAt = {};
  const requestSeen = {};
  const relatedIds = new Set();

  if (user) {
    requests = db
      .prepare(
        `SELECT id, student_id AS studentId, mentor_id AS mentorId, subject_id AS subjectId,
                description, status, request_deleted AS requestDeleted,
                request_edited_at AS requestEditedAt, created_at AS createdAt
         FROM mentoring_requests
         WHERE student_id = ? OR mentor_id = ?
         ORDER BY created_at DESC`
      )
      .all(user.id, user.id)
      .map((r) => {
        relatedIds.add(r.studentId);
        relatedIds.add(r.mentorId);
        return { ...r, requestDeleted: Boolean(r.requestDeleted) };
      });

    const acceptedIds = requests.filter((r) => r.status === 'Prijatá').map((r) => r.id);
    if (acceptedIds.length) {
      const placeholders = acceptedIds.map(() => '?').join(',');
      messages = db
        .prepare(
          `SELECT id, request_id AS requestId, sender_id AS senderId, body,
                  attachment_name, attachment_data, deleted, edited_at AS editedAt, created_at AS createdAt
           FROM messages
           WHERE request_id IN (${placeholders})
           ORDER BY created_at ASC`
        )
        .all(...acceptedIds)
        .map((m) => ({
          id: m.id,
          requestId: m.requestId,
          senderId: m.senderId,
          body: m.body,
          attachment: m.attachment_data
            ? { name: m.attachment_name || 'priloha', data: m.attachment_data }
            : undefined,
          deleted: Boolean(m.deleted),
          editedAt: m.editedAt || undefined,
          createdAt: m.createdAt,
        }));
    }

    const reqIds = requests.map((r) => r.id);
    if (reqIds.length) {
      const placeholders = reqIds.map(() => '?').join(',');
      meetings = db
        .prepare(
          `SELECT id, request_id AS requestId, proposer_id AS proposerId, place,
                  starts_at AS startsAt, status, created_at AS createdAt
           FROM meetings
           WHERE request_id IN (${placeholders})
           ORDER BY created_at DESC`
        )
        .all(...reqIds);
    }

    const receipts = db
      .prepare('SELECT kind, target_id, read_at FROM read_markers WHERE user_id = ?')
      .all(user.id);
    for (const rc of receipts) {
      if (rc.kind === 'chat') readAt[`${user.id}:${rc.target_id}`] = rc.read_at;
      if (rc.kind === 'request') requestSeen[`${user.id}:${rc.target_id}`] = true;
    }
  }

  const profileRows = db
    .prepare(
      `SELECT id, name, faculty, year, languages, bio, is_mentor AS isMentor
       FROM users`
    )
    .all()
    .filter((u) => u.isMentor || (user && u.id === user.id) || relatedIds.has(u.id))
    .map((u) => ({
      id: u.id,
      name: u.name,
      faculty: u.faculty,
      year: u.year,
      languages: u.languages,
      bio: u.bio,
      isMentor: Boolean(u.isMentor),
      subjectIds: mentorSubsMap.get(u.id) || [],
    }));

  return {
    user,
    isGuest: !user,
    config: {
      allowGuestMode: config.allowGuestMode,
      googleClientId: config.googleClientId,
      allowDemoGoogle: config.allowDemoGoogle,
      allowedEmailDomains: config.allowedEmailDomains || ['student.tuke.sk'],
      requireEmailVerification: config.requireEmailVerification !== false,
    },
    subjects,
    mySubjectIds,
    mySubjectTerms,
    questions,
    profiles: profileRows,
    requests,
    messages,
    meetings,
    readAt,
    requestSeen,
  };
}

function requireAuth(db, req, res) {
  const user = getSessionUser(db, req);
  if (!user) {
    sendJson(res, 401, {
      error: 'Na túto akciu sa musíš prihlásiť alebo zaregistrovať.',
      code: 'AUTH_REQUIRED',
    });
    return null;
  }
  return user;
}

async function handleApi(db, req, res, urlObj, config) {
  const pathname = urlObj.pathname;
  const method = req.method.toUpperCase();

  try {
    if (method === 'GET' && pathname === '/api/config') {
      return sendJson(res, 200, {
        allowGuestMode: config.allowGuestMode,
        googleClientId: config.googleClientId,
        allowDemoGoogle: config.allowDemoGoogle,
        allowedEmailDomains: config.allowedEmailDomains || ['student.tuke.sk'],
        requireEmailVerification: config.requireEmailVerification !== false,
      });
    }

    if (method === 'GET' && pathname === '/api/auth/me') {
      const user = getSessionUser(db, req);
      return sendJson(res, 200, {
        authenticated: Boolean(user),
        user,
        allowGuestMode: config.allowGuestMode,
        googleClientId: config.googleClientId,
        allowDemoGoogle: config.allowDemoGoogle,
        allowedEmailDomains: config.allowedEmailDomains || ['student.tuke.sk'],
        requireEmailVerification: config.requireEmailVerification !== false,
      });
    }

    if (method === 'POST' && pathname === '/api/auth/register') {
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim().slice(0, 60);
      const email = String(body.email || '').trim().toLowerCase().slice(0, 120);
      const password = String(body.password || '');
      const faculty = FACULTIES.has(body.faculty) ? body.faculty : 'FEI';
      const year = Math.max(1, Math.min(7, Number(body.year) || 1));

      if (name.length < 2) return sendJson(res, 400, { error: 'Meno musí mať aspoň 2 znaky.' });
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return sendJson(res, 400, { error: 'Zadaj platný e-mail.' });
      }
      if (!isAllowedEmail(email, config)) {
        return sendJson(res, 400, { error: allowedEmailError(config) });
      }
      if (password.length < 6) {
        return sendJson(res, 400, { error: 'Heslo musí mať aspoň 6 znakov.' });
      }

      const exists = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
      if (exists) {
        return sendJson(res, 409, { error: 'Účet s týmto e-mailom už existuje. Prihlás sa.' });
      }

      const passHash = hashPassword(password);
      const now = new Date();
      const nowIso = now.toISOString();

      if (config.requireEmailVerification === false) {
        const userId = makeId('user');
        db.prepare(
          `INSERT INTO users (id, name, email, password_hash, faculty, year, languages, bio, is_mentor, email_verified, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'SK, EN', '', 0, 0, ?)`
        ).run(userId, name, email, passHash, faculty, year, nowIso);

        const { token } = createSession(db, userId);
        const user = {
          id: userId,
          name,
          email,
          faculty,
          year,
          languages: 'SK, EN',
          bio: '',
          isMentor: false,
          emailVerified: false,
          hasGoogle: false,
        };
        return sendJson(res, 201, { user }, { 'Set-Cookie': buildSessionCookie(token, req) });
      }

      const code = String(crypto.randomInt(100000, 1000000));
      const mailResult = await sendVerificationEmail(config, { to: email, name, code });
      const codeHashHex = hashOtp(email, code).toString('hex');
      const expiresAt = new Date(now.getTime() + OTP_TTL_MS).toISOString();

      db.prepare(
        `INSERT INTO email_verifications (email, code_hash, name, password_hash, faculty, year, attempts, expires_at, last_sent_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
         ON CONFLICT(email) DO UPDATE SET
           code_hash = excluded.code_hash,
           name = excluded.name,
           password_hash = excluded.password_hash,
           faculty = excluded.faculty,
           year = excluded.year,
           attempts = 0,
           expires_at = excluded.expires_at,
           last_sent_at = excluded.last_sent_at`
      ).run(email, codeHashHex, name, passHash, faculty, year, expiresAt, nowIso, nowIso);

      return sendJson(res, 202, {
        verificationRequired: true,
        email,
        delivered: mailResult.delivered,
        previewCode: mailResult.previewCode,
        expiresInMinutes: 15,
      });
    }

    if (method === 'POST' && pathname === '/api/auth/verify-email') {
      const body = await readJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const code = String(body.code || '').replace(/\s+/g, '');

      if (!email || !/^\d{6}$/.test(code)) {
        return sendJson(res, 400, { error: 'Zadaj 6-miestny číselný kód z e-mailu.' });
      }

      const pending = db.prepare('SELECT * FROM email_verifications WHERE email = ?').get(email);
      if (!pending) {
        return sendJson(res, 400, { error: 'Overenie sa nenašlo alebo už vypršalo. Zaregistruj sa znova.' });
      }
      if (Date.parse(pending.expires_at) <= Date.now()) {
        db.prepare('DELETE FROM email_verifications WHERE email = ?').run(email);
        return sendJson(res, 400, { error: 'Platnosť kódu vypršala. Vyžiadaj si nový kód.' });
      }
      if (pending.attempts >= OTP_MAX_ATTEMPTS) {
        db.prepare('DELETE FROM email_verifications WHERE email = ?').run(email);
        return sendJson(res, 429, { error: 'Príliš veľa nesprávnych pokusov. Zaregistruj sa znova.' });
      }

      const expectedBuf = Buffer.from(pending.code_hash, 'hex');
      const actualBuf = hashOtp(email, code);
      const valid = expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf);

      if (!valid) {
        const nextAttempts = pending.attempts + 1;
        db.prepare('UPDATE email_verifications SET attempts = ? WHERE email = ?').run(nextAttempts, email);
        const left = OTP_MAX_ATTEMPTS - nextAttempts;
        return sendJson(res, 400, {
          error: left > 0 ? `Nesprávny overovací kód. Zostávajúce pokusy: ${left}.` : 'Nesprávny kód. Zaregistruj sa znova.',
        });
      }

      const exists = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
      if (exists) {
        db.prepare('DELETE FROM email_verifications WHERE email = ?').run(email);
        return sendJson(res, 409, { error: 'Účet s týmto e-mailom už existuje. Prihlás sa.' });
      }

      const userId = makeId('user');
      const nowIso = new Date().toISOString();
      db.exec('BEGIN');
      try {
        db.prepare(
          `INSERT INTO users (id, name, email, password_hash, faculty, year, languages, bio, is_mentor, email_verified, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'SK, EN', '', 0, 1, ?)`
        ).run(userId, pending.name, email, pending.password_hash, pending.faculty, pending.year, nowIso);
        db.prepare('DELETE FROM email_verifications WHERE email = ?').run(email);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      const { token } = createSession(db, userId);
      const user = {
        id: userId,
        name: pending.name,
        email,
        faculty: pending.faculty,
        year: pending.year,
        languages: 'SK, EN',
        bio: '',
        isMentor: false,
        emailVerified: true,
        hasGoogle: false,
      };
      return sendJson(res, 201, { user }, { 'Set-Cookie': buildSessionCookie(token, req) });
    }

    if (method === 'POST' && pathname === '/api/auth/resend-code') {
      const body = await readJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const pending = db.prepare('SELECT * FROM email_verifications WHERE email = ?').get(email);
      if (!pending) {
        return sendJson(res, 404, { error: 'Čakajúca registrácia sa nenašla. Zaregistruj sa znova.' });
      }
      if (Date.now() - Date.parse(pending.last_sent_at) < OTP_RESEND_COOLDOWN_MS) {
        return sendJson(res, 429, { error: 'Počkaj prosím 30 sekúnd pred opätovným odoslaním kódu.' });
      }

      const code = String(crypto.randomInt(100000, 1000000));
      const mailResult = await sendVerificationEmail(config, { to: email, name: pending.name, code });
      const now = new Date();
      db.prepare(
        `UPDATE email_verifications SET code_hash = ?, attempts = 0, expires_at = ?, last_sent_at = ? WHERE email = ?`
      ).run(
        hashOtp(email, code).toString('hex'),
        new Date(now.getTime() + OTP_TTL_MS).toISOString(),
        now.toISOString(),
        email
      );

      return sendJson(res, 200, {
        ok: true,
        delivered: mailResult.delivered,
        previewCode: mailResult.previewCode,
      });
    }

    if (method === 'POST' && pathname === '/api/auth/login') {
      const body = await readJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');

      if (!email || !password) {
        return sendJson(res, 400, { error: 'Zadaj e-mail aj heslo.' });
      }
      const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
      if (!row || !row.password_hash || !verifyPassword(password, row.password_hash)) {
        return sendJson(res, 401, { error: 'Nesprávny e-mail alebo heslo.' });
      }

      const { token } = createSession(db, row.id);
      const user = {
        id: row.id,
        name: row.name,
        email: row.email,
        faculty: row.faculty,
        year: row.year,
        languages: row.languages,
        bio: row.bio,
        isMentor: Boolean(row.is_mentor),
        emailVerified: Boolean(row.email_verified),
        hasGoogle: Boolean(row.google_sub),
      };
      return sendJson(res, 200, { user }, { 'Set-Cookie': buildSessionCookie(token, req) });
    }

    if (method === 'POST' && pathname === '/api/auth/google') {
      const body = await readJsonBody(req);
      let gUser = null;

      if (body.credential) {
        try {
          gUser = await verifyGoogleIdToken(String(body.credential), config.googleClientId);
        } catch (err) {
          return sendJson(res, 401, { error: err.message });
        }
      } else if (config.allowDemoGoogle && !config.googleClientId && body.demoEmail) {
        const email = String(body.demoEmail).trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          return sendJson(res, 400, { error: 'Neplatný e-mail.' });
        }
        gUser = {
          sub: `demo-google-${email}`,
          email,
          name: String(body.demoName || email.split('@')[0]).trim().slice(0, 60) || 'Google Študent',
        };
      } else {
        return sendJson(res, 400, {
          error: 'Google prihlásenie vyžaduje nastavený GOOGLE_CLIENT_ID na serveri.',
        });
      }

      if (!isAllowedEmail(gUser.email, config)) {
        return sendJson(res, 403, { error: allowedEmailError(config) });
      }

      let row =
        db.prepare('SELECT * FROM users WHERE google_sub = ?').get(gUser.sub) ||
        db.prepare('SELECT * FROM users WHERE email = ?').get(gUser.email);

      if (!row) {
        const userId = makeId('user');
        const now = new Date().toISOString();
        const faculty = FACULTIES.has(body.faculty) ? body.faculty : 'FEI';
        db.prepare(
          `INSERT INTO users (id, name, email, google_sub, faculty, year, languages, bio, is_mentor, email_verified, created_at)
           VALUES (?, ?, ?, ?, ?, 1, 'SK, EN', '', 0, 1, ?)`
        ).run(userId, gUser.name, gUser.email, gUser.sub, faculty, now);
        row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
      } else if (!row.google_sub) {
        db.prepare('UPDATE users SET google_sub = ?, email_verified = 1 WHERE id = ?').run(gUser.sub, row.id);
        row.google_sub = gUser.sub;
        row.email_verified = 1;
      }

      const { token } = createSession(db, row.id);
      const user = {
        id: row.id,
        name: row.name,
        email: row.email,
        faculty: row.faculty,
        year: row.year,
        languages: row.languages,
        bio: row.bio,
        isMentor: Boolean(row.is_mentor),
        emailVerified: Boolean(row.email_verified),
        hasGoogle: true,
      };
      return sendJson(res, 200, { user }, { 'Set-Cookie': buildSessionCookie(token, req) });
    }

    if (method === 'POST' && pathname === '/api/auth/logout') {
      revokeSession(db, req);
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie(req) });
    }

    if (method === 'DELETE' && pathname === '/api/auth/account') {
      const user = requireAuth(db, req, res);
      if (!user) return;
      db.exec('BEGIN');
      try {
        db.prepare('DELETE FROM answers WHERE author_id = ?').run(user.id);
        db.prepare('DELETE FROM questions WHERE author_id = ?').run(user.id);
        if (user.email) {
          db.prepare('DELETE FROM email_verifications WHERE LOWER(email) = LOWER(?)').run(user.email);
        }
        db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie(req) });
    }

    if (method === 'GET' && pathname === '/api/bootstrap') {
      const user = getSessionUser(db, req);
      if (!user && !config.allowGuestMode) {
        return sendJson(res, 401, {
          error: 'Pre prístup k aplikácii sa prihlás alebo zaregistruj.',
          code: 'AUTH_REQUIRED',
        });
      }
      return sendJson(res, 200, buildBootstrapPayload(db, user, config));
    }

    if (method === 'PUT' && pathname === '/api/profile') {
      const user = requireAuth(db, req, res);
      if (!user) return;
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim().slice(0, 60);
      const faculty = FACULTIES.has(body.faculty) ? body.faculty : user.faculty;
      if (name.length < 2) return sendJson(res, 400, { error: 'Meno musí mať aspoň 2 znaky.' });
      db.prepare('UPDATE users SET name = ?, faculty = ? WHERE id = ?').run(name, faculty, user.id);
      return sendJson(res, 200, { ok: true, name, faculty });
    }

    if (method === 'PUT' && pathname === '/api/mentor-profile') {
      const user = requireAuth(db, req, res);
      if (!user) return;
      const body = await readJsonBody(req);
      const year = Math.max(1, Math.min(7, Number(body.year) || 1));
      const faculty = FACULTIES.has(body.faculty) ? body.faculty : user.faculty;
      const languages = String(body.languages || '').trim().slice(0, 90) || 'SK';
      const bio = String(body.bio || '').trim().slice(0, 600);
      const isMentor = Boolean(body.isMentor);
      const subjectIds = Array.isArray(body.subjectIds)
        ? [...new Set(body.subjectIds.map(String))]
        : [];

      if (isMentor && !subjectIds.length) {
        return sendJson(res, 400, { error: 'Vyber aspoň jeden predmet pre mentoring.' });
      }

      db.exec('BEGIN');
      try {
        db.prepare(
          'UPDATE users SET year = ?, faculty = ?, languages = ?, bio = ?, is_mentor = ? WHERE id = ?'
        ).run(year, faculty, languages, bio, isMentor ? 1 : 0, user.id);
        db.prepare('DELETE FROM mentor_subjects WHERE user_id = ?').run(user.id);
        const ins = db.prepare(
          'INSERT OR IGNORE INTO mentor_subjects (user_id, subject_id, is_auto) VALUES (?, ?, 0)'
        );
        for (const sid of subjectIds) {
          const exists = db.prepare('SELECT 1 FROM subjects WHERE id = ?').get(sid);
          if (exists) ins.run(user.id, sid);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && pathname === '/api/subjects') {
      const user = requireAuth(db, req, res);
      if (!user) return;
      const body = await readJsonBody(req);
      const catalogId = body.catalogId ? String(body.catalogId) : '';
      const rawTitle = String(body.title || '').trim().slice(0, 130);
      const term = String(body.term || 'Aktuálny semester').trim().slice(0, 40) || 'Aktuálny semester';

      let subject = catalogId
        ? db.prepare('SELECT * FROM subjects WHERE id = ?').get(catalogId)
        : null;
      if (!subject && rawTitle.length >= 2) {
        subject = findExistingSubject(db, rawTitle);
      }
      if (!subject) {
        if (rawTitle.length < 2) {
          return sendJson(res, 400, { error: 'Zadaj názov predmetu (aspoň 2 znaky).' });
        }
        const sid = makeId('sub');
        const faculty = FACULTIES.has(body.faculty) ? body.faculty : user.faculty || 'FEI';
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO subjects (id, code, title, faculty, term, period, created_by, is_sample, is_catalog, created_at)
           VALUES (?, '', ?, ?, ?, '', ?, 0, 0, ?)`
        ).run(sid, rawTitle, faculty, term, user.id, now);
        subject = db.prepare('SELECT * FROM subjects WHERE id = ?').get(sid);
      }

      db.prepare(
        `INSERT INTO user_subjects (user_id, subject_id, custom_term, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, subject_id) DO UPDATE SET custom_term = excluded.custom_term`
      ).run(user.id, subject.id, term, new Date().toISOString());

      const matchMentor = assignAutoMentor(db, subject);
      return sendJson(res, 200, { subjectId: subject.id, matchMentor });
    }

    if (method === 'POST' && pathname === '/api/my-subjects/bulk') {
      const user = requireAuth(db, req, res);
      if (!user) return;
      const body = await readJsonBody(req);
      const titles = Array.isArray(body.titles) ? body.titles.slice(0, 120) : [];
      let added = 0;
      let skipped = 0;
      const imported = new Set();
      const now = new Date().toISOString();

      const existingMine = db
        .prepare(
          `SELECT s.id, s.title FROM user_subjects us
           JOIN subjects s ON s.id = us.subject_id
           WHERE us.user_id = ?`
        )
        .all(user.id);
      const mineKeys = new Set(existingMine.map((x) => canonicalCourseTitle(x.title)));

      for (const raw of titles) {
        const title = String(raw || '').trim().slice(0, 130);
        const key = canonicalCourseTitle(title);
        if (!title || key.length < 4 || imported.has(key)) {
          skipped++;
          continue;
        }
        imported.add(key);

        let sub = findExistingSubject(db, title);
        if (!sub) {
          const sid = makeId('sub');
          db.prepare(
            `INSERT INTO subjects (id, code, title, faculty, term, period, created_by, is_sample, is_catalog, created_at)
             VALUES (?, '', ?, ?, 'Aktuálny semester', '', ?, 0, 0, ?)`
          ).run(sid, title, user.faculty || 'FEI', user.id, now);
          sub = db.prepare('SELECT * FROM subjects WHERE id = ?').get(sid);
        }

        if (mineKeys.has(key)) {
          skipped++;
          continue;
        }
        mineKeys.add(key);
        db.prepare(
          `INSERT OR IGNORE INTO user_subjects (user_id, subject_id, custom_term, created_at)
           VALUES (?, ?, 'Aktuálny semester', ?)`
        ).run(user.id, sub.id, now);
        assignAutoMentor(db, sub);
        added++;
      }

      return sendJson(res, 200, { added, skipped });
    }

    const toggleMatch = pathname.match(/^\/api\/my-subjects\/([^/]+)\/toggle$/);
    if (method === 'POST' && toggleMatch) {
      const user = requireAuth(db, req, res);
      if (!user) return;
      const sid = decodeURIComponent(toggleMatch[1]);
      const subject = db.prepare('SELECT * FROM subjects WHERE id = ?').get(sid);
      if (!subject) return sendJson(res, 404, { error: 'Predmet neexistuje.' });

      const existing = db
        .prepare('SELECT 1 FROM user_subjects WHERE user_id = ? AND subject_id = ?')
        .get(user.id, sid);
      if (existing) {
        db.prepare('DELETE FROM user_subjects WHERE user_id = ? AND subject_id = ?').run(user.id, sid);
        unlinkAutoMentorIfUnused(db, sid, user.id);
        return sendJson(res, 200, { added: false });
      }
      db.prepare(
        `INSERT INTO user_subjects (user_id, subject_id, custom_term, created_at) VALUES (?, ?, ?, ?)`
      ).run(user.id, sid, subject.term || 'Aktuálny semester', new Date().toISOString());
      assignAutoMentor(db, subject);
      return sendJson(res, 200, { added: true });
    }

    const delSubMatch = pathname.match(/^\/api\/my-subjects\/([^/]+)$/);
    if (method === 'DELETE' && delSubMatch) {
      const user = requireAuth(db, req, res);
      if (!user) return;
      const sid = decodeURIComponent(delSubMatch[1]);
      db.prepare('DELETE FROM user_subjects WHERE user_id = ? AND subject_id = ?').run(user.id, sid);
      unlinkAutoMentorIfUnused(db, sid, user.id);
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && pathname === '/api/questions') {
      const user = requireAuth(db, req, res);
      if (!user) return;
      const body = await readJsonBody(req);
      const subjectId = String(body.subjectId || '');
      const title = String(body.title || '').trim().slice(0, 160);
      const qBody = String(body.body || '').trim().slice(0, 4000);
      const subject = db.prepare('SELECT id FROM subjects WHERE id = ?').get(subjectId);
      if (!subject || !title || !qBody) {
        return sendJson(res, 400, { error: 'Vyplň všetky povinné polia.' });
      }
      const qid = makeId('q');
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO questions (id, subject_id, author_id, author_name, title, body, solved, is_sample, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?)`
      ).run(qid, subjectId, user.id, user.name, title, qBody, now);
      return sendJson(res, 201, { id: qid });
    }

    const ansMatch = pathname.match(/^\/api\/questions\/([^/]+)\/answers$/);
    if (method === 'POST' && ansMatch) {
      const user = requireAuth(db, req, res);
      if (!user) return;
      const qid = decodeURIComponent(ansMatch[1]);
      const q = db.prepare('SELECT id FROM questions WHERE id = ?').get(qid);
      if (!q) return sendJson(res, 404, { error: 'Otázka sa nenašla.' });
      const body = await readJsonBody(req);
      const text = String(body.body || '').trim().slice(0, 4000);
      if (!text) return sendJson(res, 400, { error: 'Napíš odpoveď.' });
      const aid = makeId('ans');
      db.prepare(
        `INSERT INTO answers (id, question_id, author_id, author_name, body, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(aid, qid, user.id, user.name, text, new Date().toISOString());
      return sendJson(res, 201, { id: aid });
    }

    const solveMatch = pathname.match(/^\/api\/questions\/([^/]+)\/status$/);
    if (method === 'PATCH' && solveMatch) {
      const user = requireAuth(db, req, res);
      if (!user) return;
      const qid = decodeURIComponent(solveMatch[1]);
      const q = db.prepare('SELECT author_id FROM questions WHERE id = ?').get(qid);
      if (!q) return sendJson(res, 404, { error: 'Otázka sa nenašla.' });
      if (q.author_id !== user.id) {
        return sendJson(res, 403, { error: 'Stav otázky môže meniť iba jej autor.' });
      }
      const body = await readJsonBody(req);
      db.prepare('UPDATE questions SET solved = ? WHERE id = ?').run(body.solved ? 1 : 0, qid);
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && pathname === '/api/requests') {
      const user = requireAuth(db, req, res);
      if (!user) return;
      const body = await readJsonBody(req);
      const mentorId = String(body.mentorId || '');
      const subjectId = String(body.subjectId || '');
      const description = String(body.description || '').trim().slice(0, 1500);

      const mentor = db.prepare('SELECT id, is_mentor FROM users WHERE id = ?').get(mentorId);
      const hasSubject = db
        .prepare('SELECT 1 FROM mentor_subjects WHERE user_id = ? AND subject_id = ?')
        .get(mentorId, subjectId);
      if (!mentor?.is_mentor || mentor.id === user.id || !hasSubject || !description) {
        return sendJson(res, 400, { error: 'Žiadosť nie je platná.' });
      }
      const rid = makeId('req');
      db.prepare(
        `INSERT INTO mentoring_requests (id, student_id, mentor_id, subject_id, description, status, created_at)
         VALUES (?, ?, ?, ?, ?, 'Čaká na prijatie', ?)`
      ).run(rid, user.id, mentorId, subjectId, description, new Date().toISOString());
      return sendJson(res, 201, { id: rid });
    }

    const decideMatch = pathname.match(/^\/api\/requests\/([^/]+)\/decision$/);
    if (method === 'PATCH' && decideMatch) {
      const user = requireAuth(db, req, res);
      if (!user) return;
      const rid = decodeURIComponent(decideMatch[1]);
      const r = db.prepare('SELECT * FROM mentoring_requests WHERE id = ?').get(rid);
      if (!r || r.mentor_id !== user.id || r.status !== 'Čaká na prijatie') {
        return sendJson(res, 403, { error: 'Žiadosť nie je možné zmeniť.' });
      }
      const body = await readJsonBody(req);
      const status = body.action === 'accept' ? 'Prijatá' : 'Odmietnutá';
      db.prepare('UPDATE mentoring_requests SET status = ? WHERE id = ?').run(status, rid);
      return sendJson(res, 200, { ok: true, status });
    }

    const seenMatch = pathname.match(/^\/api\/requests\/([^/]+)\/seen$/);
    if (method === 'POST' && seenMatch) {
      const user = requireAuth(db, req, res);
      if (!user) return;
      const rid = decodeURIComponent(seenMatch[1]);
      db.prepare(
        `INSERT INTO read_markers (user_id, kind, target_id, read_at)
         VALUES (?, 'request', ?, ?)
         ON CONFLICT(user_id, kind, target_id) DO UPDATE SET read_at = excluded.read_at`
      ).run(user.id, rid, new Date().toISOString());
      return sendJson(res, 200, { ok: true });
    }

    const readMatch = pathname.match(/^\/api\/requests\/([^/]+)\/read$/);
    if (method === 'POST' && readMatch) {
      const user = requireAuth(db, req, res);
      if (!user) return;
      const rid = decodeURIComponent(readMatch[1]);
      const r = db.prepare('SELECT * FROM mentoring_requests WHERE id = ?').get(rid);
      if (!r || (r.student_id !== user.id && r.mentor_id !== user.id)) {
        return sendJson(res, 403, { error: 'Prístup zamietnutý.' });
      }
      db.prepare(
        `INSERT INTO read_markers (user_id, kind, target_id, read_at)
         VALUES (?, 'chat', ?, ?)
         ON CONFLICT(user_id, kind, target_id) DO UPDATE SET read_at = excluded.read_at`
      ).run(user.id, rid, new Date().toISOString());
      return sendJson(res, 200, { ok: true });
    }

    const reqItemMatch = pathname.match(/^\/api\/requests\/([^/]+)$/);
    if (reqItemMatch && method === 'PATCH') {
      const user = requireAuth(db, req, res);
      if (!user) return;
      const rid = decodeURIComponent(reqItemMatch[1]);
      const r = db.prepare('SELECT * FROM mentoring_requests WHERE id = ?').get(rid);
      if (!r || r.student_id !== user.id || r.request_deleted) {
        return sendJson(res, 403, { error: 'Žiadosť nie je možné upraviť.' });
      }
      const body = await readJsonBody(req);
      const description = String(body.description || '').trim().slice(0, 1500);
      if (!description) return sendJson(res, 400, { error: 'Správa nemôže byť prázdna.' });
      db.prepare('UPDATE mentoring_requests SET description = ?, request_edited_at = ? WHERE id = ?').run(
        description,
        new Date().toISOString(),
        rid
      );
      return sendJson(res, 200, { ok: true });
    }

    if (reqItemMatch && method === 'DELETE') {
      const user = requireAuth(db, req, res);
      if (!user) return;
      const rid = decodeURIComponent(reqItemMatch[1]);
      const r = db.prepare('SELECT * FROM mentoring_requests WHERE id = ?').get(rid);
      if (!r || r.student_id !== user.id || r.request_deleted) {
        return sendJson(res, 403, { error: 'Žiadosť nie je možné odstrániť.' });
      }
      db.prepare('UPDATE mentoring_requests SET request_deleted = 1, description = ? WHERE id = ?').run('', rid);
      return sendJson(res, 200, { ok: true });
    }

    const msgPostMatch = pathname.match(/^\/api\/requests\/([^/]+)\/messages$/);
    if (method === 'POST' && msgPostMatch) {
      const user = requireAuth(db, req, res);
      if (!user) return;
      const rid = decodeURIComponent(msgPostMatch[1]);
      const r = db.prepare('SELECT * FROM mentoring_requests WHERE id = ?').get(rid);
      if (!r || r.status !== 'Prijatá' || (r.student_id !== user.id && r.mentor_id !== user.id)) {
        return sendJson(res, 403, { error: 'Chat je dostupný len účastníkom prijatej žiadosti.' });
      }
      const body = await readJsonBody(req);
      const text = String(body.body || '').trim().slice(0, 4000);
      const att = body.attachment;
      let attName = null;
      let attData = null;

      if (att && typeof att === 'object' && typeof att.data === 'string') {
        if (
          att.data.length > 1_450_000 ||
          !/^data:(image\/(png|jpeg|webp)|application\/pdf);base64,[A-Za-z0-9+/=]+$/.test(att.data)
        ) {
          return sendJson(res, 400, { error: 'Povolené: PNG, JPEG, WEBP, PDF do 1 MB.' });
        }
        attName = String(att.name || 'priloha').slice(0, 100);
        attData = att.data;
      }

      if (!text && !attData) {
        return sendJson(res, 400, { error: 'Napíš správu alebo pridaj prílohu.' });
      }
      const mid = makeId('msg');
      db.prepare(
        `INSERT INTO messages (id, request_id, sender_id, body, attachment_name, attachment_data, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(mid, rid, user.id, text, attName, attData, new Date().toISOString());
      return sendJson(res, 201, { id: mid });
    }

    const msgItemMatch = pathname.match(/^\/api\/messages\/([^/]+)$/);
    if (msgItemMatch && method === 'PATCH') {
      const user = requireAuth(db, req, res);
      if (!user) return;
      const mid = decodeURIComponent(msgItemMatch[1]);
      const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(mid);
      if (!msg || msg.sender_id !== user.id || msg.deleted) {
        return sendJson(res, 403, { error: 'Správu nie je možné upraviť.' });
      }
      const body = await readJsonBody(req);
      const text = String(body.body || '').trim().slice(0, 4000);
      if (!text && !msg.attachment_data) {
        return sendJson(res, 400, { error: 'Správa nemôže byť prázdna.' });
      }
      db.prepare('UPDATE messages SET body = ?, edited_at = ? WHERE id = ?').run(
        text,
        new Date().toISOString(),
        mid
      );
      return sendJson(res, 200, { ok: true });
    }

    if (msgItemMatch && method === 'DELETE') {
      const user = requireAuth(db, req, res);
      if (!user) return;
      const mid = decodeURIComponent(msgItemMatch[1]);
      const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(mid);
      if (!msg || msg.sender_id !== user.id || msg.deleted) {
        return sendJson(res, 403, { error: 'Správu nie je možné odstrániť.' });
      }
      db.prepare(
        'UPDATE messages SET deleted = 1, body = ?, attachment_name = NULL, attachment_data = NULL WHERE id = ?'
      ).run('', mid);
      return sendJson(res, 200, { ok: true });
    }

    const meetPostMatch = pathname.match(/^\/api\/requests\/([^/]+)\/meetings$/);
    if (method === 'POST' && meetPostMatch) {
      const user = requireAuth(db, req, res);
      if (!user) return;
      const rid = decodeURIComponent(meetPostMatch[1]);
      const r = db.prepare('SELECT * FROM mentoring_requests WHERE id = ?').get(rid);
      if (!r || r.status !== 'Prijatá' || (r.student_id !== user.id && r.mentor_id !== user.id)) {
        return sendJson(res, 403, { error: 'Prístup zamietnutý.' });
      }
      const body = await readJsonBody(req);
      const place = String(body.place || '').trim().slice(0, 140);
      const startsAt = String(body.startsAt || '').trim();
      if (!place || !startsAt || Number.isNaN(Date.parse(startsAt)) || new Date(startsAt) <= new Date()) {
        return sendJson(res, 400, { error: 'Vyber budúci dátum a miesto stretnutia.' });
      }
      const mtId = makeId('meet');
      db.prepare(
        `INSERT INTO meetings (id, request_id, proposer_id, place, starts_at, status, created_at)
         VALUES (?, ?, ?, ?, ?, 'Navrhnuté', ?)`
      ).run(mtId, rid, user.id, place, startsAt, new Date().toISOString());
      return sendJson(res, 201, { id: mtId });
    }

    const meetPatchMatch = pathname.match(/^\/api\/meetings\/([^/]+)$/);
    if (method === 'PATCH' && meetPatchMatch) {
      const user = requireAuth(db, req, res);
      if (!user) return;
      const mtId = decodeURIComponent(meetPatchMatch[1]);
      const mt = db.prepare('SELECT * FROM meetings WHERE id = ?').get(mtId);
      const r = mt && db.prepare('SELECT * FROM mentoring_requests WHERE id = ?').get(mt.request_id);
      if (
        !mt ||
        !r ||
        r.status !== 'Prijatá' ||
        (r.student_id !== user.id && r.mentor_id !== user.id) ||
        mt.proposer_id === user.id ||
        mt.status !== 'Navrhnuté'
      ) {
        return sendJson(res, 403, { error: 'Stretnutie nie je možné zmeniť.' });
      }
      const body = await readJsonBody(req);
      const status = body.action === 'accept' ? 'Prijaté' : 'Odmietnuté';
      db.prepare('UPDATE meetings SET status = ? WHERE id = ?').run(status, mtId);
      return sendJson(res, 200, { ok: true, status });
    }

    return sendJson(res, 404, { error: 'Endpoint sa nenašiel.' });
  } catch (err) {
    if (err.status === 400 || err.status === 413 || err.status === 503) {
      return sendJson(res, err.status, { error: err.message });
    }
    console.error('API Error:', err);
    return sendJson(res, 500, { error: 'Interná chyba servera.' });
  }
}

module.exports = { handleApi };
