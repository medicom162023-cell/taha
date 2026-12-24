// Keep the production policy compatible with Next.js static RSC hydration.
// Inline script ELEMENTS are permitted for Next's bootstrap only by necessity;
// script attributes and eval are blocked. A nonce/hash-only policy is a separate
// hardening step and would require changes to the static rendering strategy.
export function securityHeaders(isDevelopment = false) {
  const csp = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com" + (isDevelopment ? " 'unsafe-eval'" : ''),
    "script-src-attr 'none'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https://aard.ps https://www.aard.ps https://challenges.cloudflare.com",
    "connect-src 'self' https://challenges.cloudflare.com" + (isDevelopment ? " ws: wss:" : ''),
    "frame-src https://challenges.cloudflare.com https://www.google.com",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "worker-src 'self' blob:",
    ...(isDevelopment ? [] : ['upgrade-insecure-requests']),
  ].join('; ');
  return [
    { key: 'Content-Security-Policy', value: csp },
    { key: 'X-Frame-Options', value: 'DENY' },
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
    ...(isDevelopment ? [] : [{ key: 'Strict-Transport-Security', value: 'max-age=31536000' }]),
  ];
}
