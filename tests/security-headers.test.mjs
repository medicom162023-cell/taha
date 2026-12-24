import assert from 'node:assert/strict';
import { test } from 'node:test';
import { securityHeaders } from '../lib/security-headers.ts';

const map = (dev=false) => new Map(securityHeaders(dev).map(({key,value})=>[key.toLowerCase(), value]));
const directives = value => new Map(value.split('; ').map(d=>{const [key,...vals]=d.split(' ');return [key,vals]}));

test('production CSP denies framing, objects, foreign form actions, eval and script attributes', () => {
  const h=map(), p=directives(h.get('content-security-policy'));
  assert.deepEqual(p.get('frame-ancestors'),["'none'"]);
  assert.deepEqual(p.get('object-src'),["'none'"]);
  assert.deepEqual(p.get('base-uri'),["'self'"]);
  assert.deepEqual(p.get('form-action'),["'self'"]);
  assert.deepEqual(p.get('script-src-attr'),["'none'"]);
  assert.ok(!p.get('script-src').includes("'unsafe-eval'"));
  assert.ok(!p.get('script-src').includes('*'));
  assert.equal(h.get('x-frame-options'),'DENY');
  assert.equal(h.get('x-content-type-options'),'nosniff');
  assert.equal(h.get('referrer-policy'),'strict-origin-when-cross-origin');
  assert.equal(h.get('strict-transport-security'),'max-age=31536000');
  assert.match(h.get('permissions-policy'),/camera=\(\)/);
});
test('production CSP permits the actual app dependencies, including Turnstile',()=>{
  const p=directives(map().get('content-security-policy'));
  assert.ok(p.get('script-src').includes('https://challenges.cloudflare.com'));
  assert.ok(p.get('frame-src').includes('https://challenges.cloudflare.com'));
  assert.ok(p.get('frame-src').includes('https://www.google.com'));
  assert.ok(p.get('connect-src').includes("'self'"));
  assert.ok(p.get('style-src').includes('https://fonts.googleapis.com'));
  assert.ok(p.get('font-src').includes('https://fonts.gstatic.com'));
  assert.ok(p.get('img-src').includes('https://aard.ps'));
});
test('local development CSP does not force HTTPS; development-only eval never reaches production',()=>{
  const dev=map(true), p=directives(dev.get('content-security-policy'));
  assert.equal(dev.has('strict-transport-security'),false);
  assert.equal(p.has('upgrade-insecure-requests'),false);
  assert.ok(p.get('script-src').includes("'unsafe-eval'"));
});
