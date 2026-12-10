'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { createAppServer } = require('../server');
const { initDb } = require('../src/db');
const { renderQrSvg, generateMatrix } = require('../public/qr');

function startTestServer(overrides = {}) {
  const db = initDb(':memory:');
  const { server, config } = createAppServer({
    db,
    port: 3000,
    host: '127.0.0.1',
    allowGuestMode: true,
    googleClientId: '',
    allowDemoGoogle: false,
    ...overrides,
  });

  function req(urlPath, opts = {}) {
    return new Promise((resolve, reject) => {
      const mockReq = new PassThrough();
      mockReq.url = urlPath;
      mockReq.method = (opts.method || 'GET').toUpperCase();
      mockReq.headers = {
        host: '127.0.0.1:3000',
        'content-type': 'application/json',
        ...(opts.cookie ? { cookie: opts.cookie } : {}),
        ...(opts.headers || {}),
      };
      mockReq.socket = { encrypted: false };

      const chunks = [];
      let statusCode = 200;
      const resHeaders = {};

      const mockRes = new PassThrough();
      mockRes.writeHead = (code, headers = {}) => {
        statusCode = code;
        for (const [k, v] of Object.entries(headers)) {
          resHeaders[k.toLowerCase()] = v;
        }
        return mockRes;
      };
      mockRes.setHeader = (k, v) => {
        resHeaders[k.toLowerCase()] = v;
      };
      mockRes.getHeader = (k) => resHeaders[k.toLowerCase()];

      mockRes.on('data', (c) => chunks.push(Buffer.from(c)));
      mockRes.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {}
        const setCookie = resHeaders['set-cookie'];
        const cookieStr = Array.isArray(setCookie) ? setCookie[0] : setCookie || '';
        const cookie = cookieStr ? cookieStr.split(';')[0] : opts.cookie || '';
        resolve({ status: statusCode, json, text, cookie, headers: resHeaders });
      });
      mockRes.on('error', reject);

      server.emit('request', mockReq, mockRes);

      if (opts.body !== undefined) {
        mockReq.end(typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body));
      } else {
        mockReq.end();
      }
    });
  }

  return {
    db,
    config,
    req,
    close: async () => {
      db.close();
    },
  };
}

test('Database seeds TUKE catalog, demo mentors, and demo Q&A', async () => {
  const app = startTestServer();
  try {
    const boot = await app.req('/api/bootstrap');
    assert.equal(boot.status, 200);
    assert.equal(boot.json.isGuest, true);
    assert.equal(boot.json.subjects.length, 148);
    assert.equal(boot.json.questions.length, 8);
    assert.equal(boot.json.profiles.filter((p) => p.isMentor).length, 6);
  } finally {
    await app.close();
  }
});

test('Registration, session auto-login (QR), logout, and login flow', async () => {
  const app = startTestServer();
  try {
    const me0 = await app.req('/api/auth/me');
    assert.equal(me0.status, 200);
    assert.equal(me0.json.authenticated, false);

    const reg = await app.req('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Jana Kováčová',
        email: 'jana@tuke.sk',
        password: 'secret123',
        faculty: 'FEI',
        year: 2,
      }),
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.json.user.name, 'Jana Kováčová');
    assert.ok(reg.cookie.includes('scanin_session='));

    const dup = await app.req('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Jana 2',
        email: 'jana@tuke.sk',
        password: 'secret123',
      }),
    });
    assert.equal(dup.status, 409);

    const me1 = await app.req('/api/auth/me', { cookie: reg.cookie });
    assert.equal(me1.json.authenticated, true);
    assert.equal(me1.json.user.email, 'jana@tuke.sk');

    const out = await app.req('/api/auth/logout', { method: 'POST', cookie: reg.cookie });
    assert.equal(out.status, 200);
    const me2 = await app.req('/api/auth/me', { cookie: reg.cookie });
    assert.equal(me2.json.authenticated, false);

    const badLogin = await app.req('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'jana@tuke.sk', password: 'wrong' }),
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await app.req('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'jana@tuke.sk', password: 'secret123' }),
    });
    assert.equal(goodLogin.status, 200);
    assert.equal(goodLogin.json.user.email, 'jana@tuke.sk');
  } finally {
    await app.close();
  }
});

test('Guest mode ON vs OFF enforcement on read and write endpoints', async () => {
  const appOn = startTestServer({ allowGuestMode: true });
  try {
    const bootGuest = await appOn.req('/api/bootstrap');
    assert.equal(bootGuest.status, 200);
    assert.equal(bootGuest.json.isGuest, true);

    const askGuest = await appOn.req('/api/questions', {
      method: 'POST',
      body: JSON.stringify({ subjectId: 's1', title: 'Test', body: 'Test body' }),
    });
    assert.equal(askGuest.status, 401);

    const bulkGuest = await appOn.req('/api/my-subjects/bulk', {
      method: 'POST',
      body: JSON.stringify({ titles: ['Matematika I'] }),
    });
    assert.equal(bulkGuest.status, 401);
  } finally {
    await appOn.close();
  }

  const appOff = startTestServer({ allowGuestMode: false });
  try {
    const bootDenied = await appOff.req('/api/bootstrap');
    assert.equal(bootDenied.status, 401);
  } finally {
    await appOff.close();
  }
});

test('Subjects, timetable bulk import, Q&A, mentoring, chat, and meetings flow', async () => {
  const app = startTestServer();
  try {
    const student = await app.req('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Študent Marek',
        email: 'student@tuke.sk',
        password: 'password1',
        faculty: 'FEI',
      }),
    });
    const mentor = await app.req('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Mentor Lucia',
        email: 'mentor@tuke.sk',
        password: 'password1',
        faculty: 'FEI',
      }),
    });

    const mp = await app.req('/api/mentor-profile', {
      method: 'PUT',
      cookie: mentor.cookie,
      body: JSON.stringify({
        year: 4,
        languages: 'SK, EN',
        bio: 'Pomáham s matematikou.',
        faculty: 'FEI',
        isMentor: true,
        subjectIds: ['s1'],
      }),
    });
    assert.equal(mp.status, 200);

    const bulk = await app.req('/api/my-subjects/bulk', {
      method: 'POST',
      cookie: student.cookie,
      body: JSON.stringify({
        titles: ['Matematika I', 'matematika i', 'Nový Predmet TUKE'],
      }),
    });
    assert.equal(bulk.status, 200);
    assert.equal(bulk.json.added, 2);
    assert.equal(bulk.json.skipped, 1);

    const qRes = await app.req('/api/questions', {
      method: 'POST',
      cookie: student.cookie,
      body: JSON.stringify({
        subjectId: 's1',
        title: 'Pomoc s deriváciou',
        body: 'Ako derivovať sin(x^2)?',
      }),
    });
    assert.equal(qRes.status, 201);

    const aRes = await app.req(`/api/questions/${qRes.json.id}/answers`, {
      method: 'POST',
      cookie: mentor.cookie,
      body: JSON.stringify({ body: 'Použi reťazové pravidlo: 2x*cos(x^2).' }),
    });
    assert.equal(aRes.status, 201);

    const solveForbidden = await app.req(`/api/questions/${qRes.json.id}/status`, {
      method: 'PATCH',
      cookie: mentor.cookie,
      body: JSON.stringify({ solved: true }),
    });
    assert.equal(solveForbidden.status, 403);

    const solveOk = await app.req(`/api/questions/${qRes.json.id}/status`, {
      method: 'PATCH',
      cookie: student.cookie,
      body: JSON.stringify({ solved: true }),
    });
    assert.equal(solveOk.status, 200);

    const reqRes = await app.req('/api/requests', {
      method: 'POST',
      cookie: student.cookie,
      body: JSON.stringify({
        mentorId: mentor.json.user.id,
        subjectId: 's1',
        description: 'Potrebujem vysvetliť integrály.',
      }),
    });
    assert.equal(reqRes.status, 201);
    const rid = reqRes.json.id;

    const msgEarly = await app.req(`/api/requests/${rid}/messages`, {
      method: 'POST',
      cookie: student.cookie,
      body: JSON.stringify({ body: 'Ahoj' }),
    });
    assert.equal(msgEarly.status, 403);

    const dec = await app.req(`/api/requests/${rid}/decision`, {
      method: 'PATCH',
      cookie: mentor.cookie,
      body: JSON.stringify({ action: 'accept' }),
    });
    assert.equal(dec.status, 200);

    const msgOk = await app.req(`/api/requests/${rid}/messages`, {
      method: 'POST',
      cookie: student.cookie,
      body: JSON.stringify({ body: 'Ďakujem za prijatie!' }),
    });
    assert.equal(msgOk.status, 201);

    const futureDate = new Date(Date.now() + 86400000).toISOString().slice(0, 16);
    const meetRes = await app.req(`/api/requests/${rid}/meetings`, {
      method: 'POST',
      cookie: student.cookie,
      body: JSON.stringify({ place: 'Knižnica TUKE', startsAt: futureDate }),
    });
    assert.equal(meetRes.status, 201);

    const meetAccept = await app.req(`/api/meetings/${meetRes.json.id}`, {
      method: 'PATCH',
      cookie: mentor.cookie,
      body: JSON.stringify({ action: 'accept' }),
    });
    assert.equal(meetAccept.status, 200);
    assert.equal(meetAccept.json.status, 'Prijaté');
  } finally {
    await app.close();
  }
});

test('Static assets and QR SVG generator work offline without leaking backup files', async () => {
  const app = startTestServer();
  try {
    const html = await app.req('/');
    assert.equal(html.status, 200);
    assert.ok(html.text.includes('ScanIn'));

    const qrJs = await app.req('/qr.js');
    assert.equal(qrJs.status, 200);

    const traversal = await app.req('/../backup_original_v11/index.html');
    assert.ok(!traversal.text.includes("KEY='scanin_v11_clean_start_data'"));

    for (const sampleUrl of [
      'http://localhost:3000/?entry=qr',
      'http://192.168.1.42:3000/?entry=qr',
      'https://scanin.student-project.tuke.sk/app?entry=qr&ref=poster',
    ]) {
      const m = generateMatrix(sampleUrl);
      assert.ok(m.size >= 21);
      assert.equal(m.grid[m.size - 8][8], 1);
      assert.equal(m.grid[0][0], 1);
      const svg = renderQrSvg(sampleUrl, 240);
      assert.ok(svg.startsWith('<svg ') && svg.endsWith('</svg>'));
    }
  } finally {
    await app.close();
  }
});
