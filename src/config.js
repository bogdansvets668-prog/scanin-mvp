'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Loads key=value pairs from a local .env file without overriding
 * existing environment variables.
 */
function loadDotEnv(envPath = path.join(__dirname, '..', '.env')) {
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadDotEnv();

function parseBool(val, fallback) {
  if (val === undefined || val === null || val === '') return fallback;
  const norm = String(val).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(norm)) return true;
  if (['false', '0', 'no', 'off'].includes(norm)) return false;
  return fallback;
}

function parseList(val, fallback) {
  if (val === undefined || val === null) return fallback;
  const trimmed = String(val).trim();
  if (trimmed === '') return [];
  return trimmed
    .split(',')
    .map((s) => s.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean);
}

function getConfig() {
  const brevoApiKey = (process.env.BREVO_API_KEY || '').trim();
  const resendApiKey = (process.env.RESEND_API_KEY || '').trim();
  const smtpHost = (process.env.SMTP_HOST || '').trim();
  const hasRealMailer = Boolean(brevoApiKey || resendApiKey || smtpHost);

  return {
    port: Number(process.env.PORT) || 3000,
    host: process.env.HOST || '0.0.0.0',
    dbPath: process.env.DB_PATH || path.join(__dirname, '..', 'data', 'scanin.db'),
    allowGuestMode: parseBool(process.env.ALLOW_GUEST_MODE, true),
    googleClientId: (process.env.GOOGLE_CLIENT_ID || '').trim(),
    allowDemoGoogle: parseBool(process.env.ALLOW_DEMO_GOOGLE, false),
    allowedEmailDomains: parseList(process.env.ALLOWED_EMAIL_DOMAINS, ['student.tuke.sk']),
    requireEmailVerification: parseBool(process.env.REQUIRE_EMAIL_VERIFICATION, true),
    allowDevOtpPreview: parseBool(process.env.ALLOW_DEV_OTP_PREVIEW, !hasRealMailer),
    mailFrom: (process.env.MAIL_FROM || process.env.SMTP_USER || 'ScanIn TUKE <noreply@scanin.local>').trim(),
    brevoApiKey,
    resendApiKey,
    smtpHost,
    smtpPort: Number(process.env.SMTP_PORT) || 465,
    smtpUser: (process.env.SMTP_USER || '').trim(),
    smtpPass: (process.env.SMTP_PASS || '').trim(),
  };
}

module.exports = { getConfig, loadDotEnv };
