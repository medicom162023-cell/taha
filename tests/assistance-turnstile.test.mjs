// Run with Node.js 24+: node --test tests/assistance-turnstile.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const production = 'aard.ps';
const www = 'www.aard.ps';
const preview = 'aard-figma-test.aard-preview.workers.dev';

// Stub only the OpenNext runtime binding. The actual route is imported unchanged.
// Neither Siteverify nor D1 is ever contacted by this test.
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@opennextjs/cloudflare') {
      return {
        url: 'data:text/javascript,export const getCloudflareContext = () => globalThis.__assistanceTestContext;',
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});
let POST;
try {
  ({ POST } = await import('../app/api/assistance-applications/route.ts'));
} finally {
  hooks.deregister();
}

const child = { name: 'Synthetic child', nationalId: '000000001', birthDate: '2010-01-01' };
const childrenCases = [
  { name: 'accept zero children', children: [], status: 200, writes: 1 },
  { name: 'accept one child', children: [child], status: 200, writes: 1 },
  { name: 'accept two children', children: [child, { ...child, nationalId: '000000002' }], status: 200, writes: 1 },
  { name: 'reject added child with empty name', children: [{ ...child, name: '   ' }], status: 422, writes: 0, calls: 0 },
  { name: 'reject added child with missing identity', children: [{ ...child, nationalId: '' }], status: 422, writes: 0, calls: 0 },
  { name: 'reject added child with missing birth date', children: [{ ...child, birthDate: '' }], status: 422, writes: 0, calls: 0 },
  { name: 'accept maximum of 20 children', children: Array.from({ length: 20 }, (_, i) => ({ ...child, nationalId: String(i + 1).padStart(9, '0') })), status: 200, writes: 1 },
  { name: 'reject more than 20 children', children: Array.from({ length: 21 }, (_, i) => ({ ...child, nationalId: String(i + 1).padStart(9, '0') })), status: 422, writes: 0, calls: 0 },
].map(scenario => ({ ...scenario, host: production, result: { success: true, hostname: production } }));

const cases = [
  ...childrenCases,
  { name: 'accept valid www token', host: www, result: { success: true, hostname: www }, status: 200, writes: 1 },
  { name: 'reject apex token on www', host: www, result: { success: true, hostname: production }, status: 403, writes: 0 },
  { name: 'reject www token on apex', host: production, result: { success: true, hostname: www }, status: 403, writes: 0 },
  { name: 'reject preview token on www', host: www, result: { success: true, hostname: preview }, status: 403, writes: 0 },
  { name: 'reject www token on preview', host: preview, result: { success: true, hostname: www }, status: 403, writes: 0 },
  { name: 'reject deceptive www suffix', host: 'www.aard.ps.example.invalid', result: { success: true, hostname: 'www.aard.ps.example.invalid' }, status: 403, writes: 0 },
  { name: 'accept valid production token', host: production, result: { success: true, hostname: production }, status: 200, writes: 1 },
  { name: 'accept valid preview token', host: preview, result: { success: true, hostname: preview }, status: 200, writes: 1 },
  { name: 'reject preview token on production', host: production, result: { success: true, hostname: preview }, status: 403, writes: 0 },
  { name: 'reject production token on preview', host: preview, result: { success: true, hostname: production }, status: 403, writes: 0 },
  { name: 'reject unrelated domain even when request matches', host: 'example.invalid', result: { success: true, hostname: 'example.invalid' }, status: 403, writes: 0 },
  { name: 'reject deceptive domain suffix', host: 'aard.ps.example.invalid', result: { success: true, hostname: 'aard.ps.example.invalid' }, status: 403, writes: 0 },
  { name: 'reject unsuccessful token', host: production, result: { success: false, hostname: production }, status: 403, writes: 0 },
  { name: 'reject expired or duplicate token', host: production, result: { success: false, 'error-codes': ['timeout-or-duplicate'] }, status: 403, writes: 0 },
  { name: 'reject missing hostname', host: production, result: { success: true }, status: 403, writes: 0 },
  { name: 'reject nonboolean success', host: preview, result: { success: 'true', hostname: preview }, status: 403, writes: 0 },
  { name: 'reject non-2xx Siteverify response', host: preview, result: { success: true, hostname: preview }, httpStatus: 503, status: 403, writes: 0 },
  { name: 'reject null Siteverify response', host: production, result: null, status: 403, writes: 0 },
  { name: 'reject missing token before Siteverify', host: production, token: '', status: 422, writes: 0, calls: 0 },
  { name: 'reject cross-origin request before Siteverify', host: production, origin: 'https://example.invalid', status: 403, writes: 0, calls: 0 },
  { name: 'reject absent secret before Siteverify', host: production, secret: '', status: 503, writes: 0, calls: 0 },
];

for (const scenario of cases) {
  test(scenario.name, async (t) => {
    let writes = 0;
    globalThis.__assistanceTestContext = { env: {
      TURNSTILE_SECRET_KEY: scenario.secret ?? 'fake-test-secret',
      ASSISTANCE_DB: {
        prepare(query) {
          if (query.trim().startsWith('SELECT')) return { all: async () => ({ results: [] }) };
          assert.match(query, /INSERT INTO assistance_applications/);
          return { bind: (...values) => ({ run: async () => {
            writes += 1;
            const payload = JSON.parse(values.at(-1));
            assert.equal(payload.children.length, (scenario.children ?? []).length);
            for (const [index, person] of payload.children.entries()) {
              assert.equal(person.name, scenario.children[index].name);
              assert.equal(person.nationalId, scenario.children[index].nationalId);
              assert.equal(person.birthDate, scenario.children[index].birthDate);
            }
          } }) };
        },
      },
    } };
    t.after(() => { delete globalThis.__assistanceTestContext; });
    const verify = t.mock.method(globalThis, 'fetch', async (url, options) => {
      assert.equal(url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
      assert.equal(options.method, 'POST');
      assert.equal(options.body.get('secret'), 'fake-test-secret');
      assert.equal(options.body.get('response'), 'fake-test-token');
      return Response.json(scenario.result, { status: scenario.httpStatus ?? 200 });
    });
    const response = await POST(new Request(`https://${scenario.host}/api/assistance-applications`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: scenario.origin ?? `https://${scenario.host}` },
      body: JSON.stringify({
        fullName: 'Test Only', nationalId: '000000000', primaryPhone: '00000000',
        birthDate: '1990-01-01', maritalStatus: 'مطلق', governorate: 'غزة',
        originalAddress: 'Test Only', currentGovernorate: 'غزة', currentAddress: 'Test Only',
        housingStatus: 'لا يوجد ضرر صالح للسكن', housingType: 'ملك',
        consent: 'yes', startedAt: Date.now() - 5000,
        turnstileToken: scenario.token ?? 'fake-test-token',
        children: scenario.children ?? [], chronicPatients: [], peopleWithDisabilities: [], warInjured: [],
      }),
    }));
    assert.equal(response.status, scenario.status);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(writes, scenario.writes);
    assert.equal(verify.mock.callCount(), scenario.calls ?? 1);
  });
}
