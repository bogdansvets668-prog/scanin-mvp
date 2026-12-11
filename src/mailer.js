'use strict';

const net = require('node:net');
const tls = require('node:tls');

function parseFromHeader(fromStr) {
  const m = String(fromStr || '').match(/^(.*)<([^>]+)>$/);
  if (m) {
    return { name: m[1].trim().replace(/^"|"$/g, '') || 'ScanIn TUKE', email: m[2].trim() };
  }
  return { name: 'ScanIn TUKE', email: String(fromStr || 'noreply@scanin.local').trim() };
}

async function sendViaBrevo(config, { to, subject, text, html }) {
  const sender = parseFromHeader(config.mailFrom);
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': config.brevoApiKey,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({
      sender,
      to: [{ email: to }],
      subject,
      textContent: text,
      htmlContent: html,
    }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Brevo API chyba (${res.status}): ${errText.slice(0, 200)}`);
  }
}

async function sendViaResend(config, { to, subject, text, html }) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${config.resendApiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      from: config.mailFrom,
      to: [to],
      subject,
      text,
      html,
    }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Resend API chyba (${res.status}): ${errText.slice(0, 200)}`);
  }
}

function createSmtpReader(socket) {
  let buffer = '';
  const queue = [];
  let waiter = null;

  const flushLines = () => {
    while (true) {
      const idx = buffer.indexOf('\n');
      if (idx < 0) break;
      const line = buffer.slice(0, idx).replace(/\r$/, '');
      buffer = buffer.slice(idx + 1);
      if (waiter) {
        const w = waiter;
        waiter = null;
        w(line);
      } else {
        queue.push(line);
      }
    }
  };

  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    flushLines();
  });

  const nextLine = () =>
    new Promise((resolve, reject) => {
      if (queue.length) return resolve(queue.shift());
      waiter = resolve;
      socket.once('error', reject);
      socket.once('close', () => reject(new Error('SMTP spojenie bolo zatvorené.')));
    });

  return async function readResponse() {
    const lines = [];
    while (true) {
      const line = await nextLine();
      lines.push(line);
      if (/^\d{3} /.test(line)) {
        return { code: Number(line.slice(0, 3)), text: lines.join('\n') };
      }
    }
  };
}

async function sendViaSmtp(config, { to, subject, text, html }) {
  const port = config.smtpPort || 465;
  const host = config.smtpHost;
  const useDirectTls = port === 465;

  let socket = useDirectTls
    ? tls.connect({ host, port, servername: host })
    : net.connect({ host, port });

  await new Promise((resolve, reject) => {
    socket.once(useDirectTls ? 'secureConnect' : 'connect', resolve);
    socket.once('error', reject);
  });

  let readResp = createSmtpReader(socket);

  const cmd = async (line, expectedCodes) => {
    if (line !== null) socket.write(`${line}\r\n`);
    const resp = await readResp();
    if (!expectedCodes.includes(resp.code)) {
      throw new Error(`SMTP chyba (${resp.code}): ${resp.text}`);
    }
    return resp;
  };

  try {
    await cmd(null, [220]);
    await cmd('EHLO scanin.local', [250]);

    if (!useDirectTls) {
      await cmd('STARTTLS', [220]);
      socket = tls.connect({ socket, servername: host });
      await new Promise((resolve, reject) => {
        socket.once('secureConnect', resolve);
        socket.once('error', reject);
      });
      readResp = createSmtpReader(socket);
      await cmd('EHLO scanin.local', [250]);
    }

    if (config.smtpUser && config.smtpPass) {
      await cmd('AUTH LOGIN', [334]);
      await cmd(Buffer.from(config.smtpUser, 'utf8').toString('base64'), [334]);
      await cmd(Buffer.from(config.smtpPass, 'utf8').toString('base64'), [235]);
    }

    const sender = parseFromHeader(config.mailFrom);
    const envelopeFrom = config.smtpUser && config.smtpUser.includes('@') ? config.smtpUser : sender.email;
    await cmd(`MAIL FROM:<${envelopeFrom}>`, [250]);
    await cmd(`RCPT TO:<${to}>`, [250, 251]);
    await cmd('DATA', [354]);

    const boundary = `scanin_${Date.now().toString(36)}`;
    const safeSubject = `=?UTF-8?B?${Buffer.from(subject, 'utf8').toString('base64')}?=`;
    const body = [
      `From: ${config.mailFrom}`,
      `To: <${to}>`,
      `Subject: ${safeSubject}`,
      'MIME-Version: 1.0',
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      text,
      '',
      `--${boundary}`,
      'Content-Type: text/html; charset=UTF-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      html,
      '',
      `--${boundary}--`,
      '.',
    ]
      .join('\r\n')
      .replace(/^\.(?!\r?$)/gm, '..');

    socket.write(`${body}\r\n`);
    const dataResp = await readResp();
    if (dataResp.code !== 250) {
      throw new Error(`SMTP DATA chyba (${dataResp.code}): ${dataResp.text}`);
    }
    await cmd('QUIT', [221]).catch(() => {});
  } finally {
    socket.destroy();
  }
}

async function sendVerificationEmail(config, { to, name, code }) {
  const subject = 'ScanIn TUKE · Overovací kód pre registráciu';
  const text = [
    `Ahoj ${name},`,
    '',
    `tvoj overovací kód do aplikácie ScanIn je: ${code}`,
    'Kód je platný 15 minút.',
    '',
    'Ak si sa neregistroval/a v ScanIn, tento e-mail ignoruj.',
  ].join('\n');

  const html = `
    <div style="font-family:system-ui,-apple-system,sans-serif;max-width:480px;margin:auto;padding:24px;border:1px solid #d8e8df;border-radius:16px;background:#f3faf5;color:#17342e">
      <h2 style="margin:0 0 12px;color:#188164">ScanIn · Overenie študenta TUKE</h2>
      <p>Ahoj <strong>${String(name).replace(/[<>&]/g, '')}</strong>,</p>
      <p>pre dokončenie registrácie zadaj tento 6-miestny overovací kód:</p>
      <div style="font-size:32px;font-weight:800;letter-spacing:6px;text-align:center;padding:16px;background:#fff;border:1px solid #d8e8df;border-radius:12px;margin:18px 0;color:#0d5f48">${code}</div>
      <p style="font-size:13px;color:#57756b">Kód platí 15 minút. Ak si o registráciu nežiadal/a, tento e-mail ignoruj.</p>
    </div>
  `;

  if (config.brevoApiKey) {
    await sendViaBrevo(config, { to, subject, text, html });
    return { delivered: true, provider: 'brevo' };
  }
  if (config.resendApiKey) {
    await sendViaResend(config, { to, subject, text, html });
    return { delivered: true, provider: 'resend' };
  }
  if (config.smtpHost) {
    await sendViaSmtp(config, { to, subject, text, html });
    return { delivered: true, provider: 'smtp' };
  }

  if (config.allowDevOtpPreview) {
    console.log(`[ScanIn OTP Preview] ${to} -> ${code}`);
    return { delivered: false, previewCode: code };
  }

  const err = new Error(
    'Odosielanie e-mailov nie je na serveri nastavené (BREVO_API_KEY / RESEND_API_KEY / SMTP_HOST).'
  );
  err.status = 503;
  throw err;
}

module.exports = { sendVerificationEmail };
