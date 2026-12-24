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

export async function createAdminSession() {
  const secret = getAssistanceEnv().ADMIN_SESSION_SECRET;
  if (!secret) throw new Error('ADMIN_SESSION_SECRET is not configured');
  const expires = Date.now() + 8 * 60 * 60 * 1000;
  const nonce = crypto.randomUUID();
  const payload = `v2.${expires}.${nonce}`;
  return `${payload}.${await hmac(payload, secret)}`;
}

export async function isAdminRequest(request: Request) {
  const secret = getAssistanceEnv().ADMIN_SESSION_SECRET;
  const totpSecret = getAssistanceEnv().ADMIN_TOTP_SECRET;
  if (!secret || !totpSecret || !validTotpSecret(totpSecret)) return false;
  const cookie = request.headers.get('cookie')?.split(';').map((item) => item.trim()).find((item) => item.startsWith('aard_admin_session='));
  const token = cookie?.slice('aard_admin_session='.length);
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== 'v2') return false;
  const [, expiresText, nonce, signature] = parts;
  const expires = Number(expiresText);
  if (!Number.isFinite(expires) || expires < Date.now() || expires > Date.now() + 8 * 60 * 60 * 1000 || !nonce || !signature) return false;
  return safeEqual(signature, await hmac(`v2.${expiresText}.${nonce}`, secret));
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
