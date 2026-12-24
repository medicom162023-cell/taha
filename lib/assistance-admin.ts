import { getCloudflareContext } from '@opennextjs/cloudflare';
import { matchingTotpCounter, validTotpSecret } from './admin-totp';

export type D1Statement = {
  bind(...values: unknown[]): D1Statement;
  run(): Promise<unknown>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
};

export type AssistanceDatabase = { prepare(query: string): D1Statement };

type AssistanceEnv = {
  ASSISTANCE_DB?: AssistanceDatabase;
  ADMIN_PASSWORD?: string;
  ADMIN_SESSION_SECRET?: string;
  ADMIN_TOTP_SECRET?: string;
};

export function getAssistanceEnv() {
  const { env } = getCloudflareContext();
  return env as unknown as AssistanceEnv;
}

function bytes(value: string) {
  return new TextEncoder().encode(value);
}

function base64Url(value: ArrayBuffer) {
  const binary = String.fromCharCode(...new Uint8Array(value));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function hmac(value: string, secret: string) {
  const key = await crypto.subtle.importKey('raw', bytes(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return base64Url(await crypto.subtle.sign('HMAC', key, bytes(value)));
}

async function safeEqual(left: string, right: string) {
  const leftHash = await crypto.subtle.digest('SHA-256', bytes(left));
  const rightHash = await crypto.subtle.digest('SHA-256', bytes(right));
  const a = new Uint8Array(leftHash);
  const b = new Uint8Array(rightHash);
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a[index] ^ b[index];
  return difference === 0;
}

export async function passwordMatches(candidate: string) {
  const password = getAssistanceEnv().ADMIN_PASSWORD;
  return Boolean(password && await safeEqual(candidate, password));
}

const sessionDurationMs = 8 * 60 * 60 * 1000;

type VerifiedSession = { key: string; expires: number };

// A v3 cookie is signed, but it must also have an active server-side record.
// Only an HMAC-derived key (never the bearer credential) is stored in D1.
async function verifiedSession(request: Request): Promise<VerifiedSession | null> {
  const { ADMIN_SESSION_SECRET: secret } = getAssistanceEnv();
  if (!secret) return null;
  const cookie = request.headers.get('cookie')?.split(';').map((item) => item.trim()).find((item) => item.startsWith('aard_admin_session='));
  const token = cookie?.slice('aard_admin_session='.length);
  if (!token || token.length > 160) return null;
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== 'v3') return null;
  const [, expiresText, nonce, signature] = parts;
  if (!/^\d{1,16}$/.test(expiresText) ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(nonce) ||
      !/^[A-Za-z0-9_-]{43}$/.test(signature)) return null;
  const expires = Number(expiresText);
  const now = Date.now();
  if (!Number.isSafeInteger(expires) || expires <= now || expires > now + sessionDurationMs) return null;
  if (!(await safeEqual(signature, await hmac(`v3.${expiresText}.${nonce}`, secret)))) return null;
  return { key: await hmac(`admin-session:${token}`, secret), expires };
}

export async function createAdminSession() {
  const { ASSISTANCE_DB: db, ADMIN_SESSION_SECRET: secret } = getAssistanceEnv();
  if (!db || !secret) throw new Error('Admin session storage unavailable');
  const now = Date.now();
  const expires = now + sessionDurationMs;
  const payload = `v3.${expires}.${crypto.randomUUID()}`;
  const token = `${payload}.${await hmac(payload, secret)}`;
  const key = await hmac(`admin-session:${token}`, secret);
  await db.prepare('DELETE FROM assistance_admin_sessions WHERE expires_at <= ?').bind(now).run();
  await db.prepare('INSERT INTO assistance_admin_sessions (session_key, expires_at) VALUES (?, ?)').bind(key, expires).run();
  return token;
}

export async function isAdminRequest(request: Request) {
  try {
    const { ASSISTANCE_DB: db, ADMIN_TOTP_SECRET: totpSecret } = getAssistanceEnv();
    if (!db || !totpSecret || !validTotpSecret(totpSecret)) return false;
    const session = await verifiedSession(request);
    if (!session) return false;
    const row = await db.prepare('SELECT 1 AS active FROM assistance_admin_sessions WHERE session_key = ? AND expires_at = ? AND expires_at > ?')
      .bind(session.key, session.expires, Date.now()).first<{ active: number }>();
    return row?.active === 1;
  } catch {
    // Fail closed when the session store is unavailable or not migrated.
    return false;
  }
}

export async function revokeAdminSession(request: Request) {
  const { ASSISTANCE_DB: db, ADMIN_SESSION_SECRET: secret } = getAssistanceEnv();
  if (!db || !secret) throw new Error('Admin session storage unavailable');
  const session = await verifiedSession(request);
  if (!session) return;
  await db.prepare('DELETE FROM assistance_admin_sessions WHERE session_key = ?').bind(session.key).run();
}

export function adminJson(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}

export function sameOrigin(request: Request) {
  const origin = request.headers.get('origin');
  return origin === new URL(request.url).origin;
}


export function adminSecurityConfigured() {
  const env = getAssistanceEnv();
  return Boolean(env.ASSISTANCE_DB && env.ADMIN_PASSWORD && env.ADMIN_SESSION_SECRET && env.ADMIN_TOTP_SECRET && validTotpSecret(env.ADMIN_TOTP_SECRET));
}

// Shared, atomic D1 window; no raw IP addresses are stored. Missing IPs share a bucket.
export async function allowAdminLoginAttempt(request: Request, now = Date.now()) {
  const { ASSISTANCE_DB: db, ADMIN_SESSION_SECRET: secret } = getAssistanceEnv();
  if (!db || !secret) throw new Error('Admin security not configured');
  const windowMs = 5 * 60_000;
  const window = Math.floor(now / windowMs) * windowMs;
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const bucket = await hmac(`login:${ip}`, secret);
  await db.prepare('DELETE FROM assistance_admin_login_limits WHERE window_start < ?').bind(window - windowMs).run();
  const result = await db.prepare(`
    INSERT INTO assistance_admin_login_limits (bucket_key, window_start, attempts) VALUES (?, ?, 1)
    ON CONFLICT(bucket_key) DO UPDATE SET
      attempts = CASE WHEN window_start < excluded.window_start THEN 1 ELSE MIN(attempts + 1, 6) END,
      window_start = MAX(window_start, excluded.window_start)
    RETURNING attempts
  `).bind(bucket, window).first<{ attempts: number }>();
  if (!result) throw new Error('Login limiter unavailable');
  return { allowed: result.attempts <= 5, retryAfter: Math.max(1, Math.ceil((window + windowMs - now) / 1000)) };
}

export async function consumeAdminTotp(code: string, now = Date.now()) {
  const { ASSISTANCE_DB: db, ADMIN_SESSION_SECRET: secret, ADMIN_TOTP_SECRET: totpSecret } = getAssistanceEnv();
  if (!db || !secret || !totpSecret) throw new Error('Admin security not configured');
  const counter = await matchingTotpCounter(totpSecret, code, now);
  if (counter === null) return false;
  const key = await hmac(`totp:${totpSecret.trim().toUpperCase()}`, secret);
  const result = await db.prepare(`
    INSERT INTO assistance_admin_totp_replay (credential_key, last_counter) VALUES (?, ?)
    ON CONFLICT(credential_key) DO UPDATE SET last_counter = excluded.last_counter
      WHERE excluded.last_counter > last_counter
    RETURNING last_counter
  `).bind(key, counter).first<{ last_counter: number }>();
  return Boolean(result);
}
