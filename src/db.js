'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { TUKE_CATALOG, DEFAULT_SUBJECTS, DEMO_USERS, SAMPLE_QUESTIONS } = require('./seed-data');

function hashPasswordSync(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function initDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE,
      password_hash TEXT,
      google_sub TEXT UNIQUE,
      name TEXT NOT NULL,
      faculty TEXT NOT NULL DEFAULT 'FEI',
      year INTEGER NOT NULL DEFAULT 1,
      languages TEXT NOT NULL DEFAULT 'SK, EN',
      bio TEXT NOT NULL DEFAULT '',
      is_mentor INTEGER NOT NULL DEFAULT 0,
      email_verified INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS email_verifications (
      email TEXT PRIMARY KEY,
      code_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      faculty TEXT NOT NULL DEFAULT 'FEI',
      year INTEGER NOT NULL DEFAULT 1,
      attempts INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT NOT NULL,
      last_sent_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subjects (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      faculty TEXT NOT NULL DEFAULT '',
      term TEXT NOT NULL DEFAULT 'Neurčené',
      period TEXT NOT NULL DEFAULT '',
      created_by TEXT,
      is_sample INTEGER NOT NULL DEFAULT 0,
      is_catalog INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_subjects (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      custom_term TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, subject_id)
    );

    CREATE TABLE IF NOT EXISTS mentor_subjects (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      is_auto INTEGER NOT NULL DEFAULT 0,
      created_by TEXT,
      PRIMARY KEY (user_id, subject_id)
    );

    CREATE TABLE IF NOT EXISTS questions (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL,
      author_name TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      solved INTEGER NOT NULL DEFAULT 0,
      is_sample INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS answers (
      id TEXT PRIMARY KEY,
      question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL,
      author_name TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mentoring_requests (
      id TEXT PRIMARY KEY,
      student_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      mentor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      description TEXT NOT NULL DEFAULT '',
      request_edited_at TEXT,
      request_deleted INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Čaká na prijatie',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      request_id TEXT NOT NULL REFERENCES mentoring_requests(id) ON DELETE CASCADE,
      sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL DEFAULT '',
      attachment_name TEXT,
      attachment_data TEXT,
      edited_at TEXT,
      deleted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS meetings (
      id TEXT PRIMARY KEY,
      request_id TEXT NOT NULL REFERENCES mentoring_requests(id) ON DELETE CASCADE,
      proposer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      place TEXT NOT NULL,
      starts_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Navrhnuté',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS read_markers (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      target_id TEXT NOT NULL,
      read_at TEXT NOT NULL,
      PRIMARY KEY (user_id, kind, target_id)
    );
  `);

  const userCols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!userCols.includes('email_verified')) {
    db.exec('ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0;');
  }

  seedDatabase(db);
  return db;
}

function seedDatabase(db) {
  const now = new Date().toISOString();
  const insertSubject = db.prepare(`
    INSERT OR IGNORE INTO subjects (id, code, title, faculty, term, period, created_by, is_sample, is_catalog, created_at)
    VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
  `);

  for (const s of DEFAULT_SUBJECTS) {
    insertSubject.run(s.id, s.code || '', s.title, s.faculty || 'FEI', s.term || 'Neurčené', s.period || '', s.isSample ? 1 : 0, s.isCatalog ? 1 : 0, now);
  }
  for (const c of TUKE_CATALOG) {
    const id = `tuke-${c.faculty}-${c.code}`;
    insertSubject.run(id, c.code || '', c.title, c.faculty || '', c.term || 'Neurčené', c.period || '', 0, 1, now);
  }

  const userCount = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
  if (userCount === 0) {
    const demoPassHash = hashPasswordSync('scanin-demo-2026');
    const insertUser = db.prepare(`
      INSERT OR IGNORE INTO users (id, email, password_hash, google_sub, name, faculty, year, languages, bio, is_mentor, created_at)
      VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertMentorSubject = db.prepare('INSERT OR IGNORE INTO mentor_subjects (user_id, subject_id, is_auto, created_by) VALUES (?, ?, 0, NULL)');
    const insertUserSubject = db.prepare('INSERT OR IGNORE INTO user_subjects (user_id, subject_id, custom_term, created_at) VALUES (?, ?, NULL, ?)');

    for (const u of DEMO_USERS) {
      insertUser.run(u.id, u.email, demoPassHash, u.name, u.faculty, u.year, u.languages, u.bio, u.isMentor ? 1 : 0, now);
      for (const sid of u.subjectIds) {
        insertMentorSubject.run(u.id, sid);
      }
      for (const sid of u.subjectIds.slice(0, 3)) {
        insertUserSubject.run(u.id, sid, now);
      }
    }
  }

  const qCount = db.prepare('SELECT COUNT(*) AS cnt FROM questions').get().cnt;
  if (qCount === 0) {
    const insertQuestion = db.prepare(`
      INSERT OR IGNORE INTO questions (id, subject_id, author_id, author_name, title, body, solved, is_sample, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
    `);
    const insertAnswer = db.prepare(`
      INSERT OR IGNORE INTO answers (id, question_id, author_id, author_name, body, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const q of SAMPLE_QUESTIONS) {
      insertQuestion.run(q.id, q.subjectId, q.authorId, q.authorName, q.title, q.body, q.solved ? 1 : 0, q.createdAt);
      for (const a of q.answers) {
        insertAnswer.run(a.id, q.id, a.authorId, a.authorName, a.body, a.createdAt);
      }
    }
  }
}

module.exports = { initDatabase, initDb: initDatabase };
