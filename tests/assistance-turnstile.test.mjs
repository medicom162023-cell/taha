// Run with Node.js 24+: node --test tests/assistance-turnstile.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';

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
    if (specifier.endsWith('/request-json')) return nextResolve(specifier + '.ts', context);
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
  { name: 'reject staging hostname even when verification matches', host: 'aard-staging.aard-preview.workers.dev', result: { success: true, hostname: 'aard-staging.aard-preview.workers.dev' }, status: 403, writes: 0 },
  { name: 'legacy honeypot never reports a saved application', host: production, website: 'autofilled', status: 422, writes: 0, calls: 0 },
  { name: 'new honeypot never reports a saved application', host: production, submissionCheck: 'autofilled', status: 422, writes: 0, calls: 0 },
  { name: 'failed database write cannot report a saved application', host: production, result: { success: true, hostname: production }, writeSuccess: false, status: 500, writes: 1 },
  { name: 'successful write response but missing record cannot report success', host: production, result: { success: true, hostname: production }, persisted: false, status: 500, writes: 1 },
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
          if (query.includes('SELECT id FROM assistance_applications')) return { bind: () => ({ first: async () => scenario.persisted === false ? null : {id: 1} }) };
          if (query.trim().startsWith('SELECT')) return { all: async () => ({ results: [] }) };
          assert.match(query, /INSERT INTO assistance_applications/);
          assert.match(query, /ON CONFLICT\(national_id\) DO NOTHING/);
          assert.doesNotMatch(query, /DO UPDATE/i);
          return { bind: (...values) => ({ run: async () => {
            writes += 1;
            const payload = JSON.parse(values.at(-1));
            assert.equal(payload.children.length, (scenario.children ?? []).length);
            for (const [index, person] of payload.children.entries()) {
              assert.equal(person.name, scenario.children[index].name);
              assert.equal(person.nationalId, scenario.children[index].nationalId);
              assert.equal(person.birthDate, scenario.children[index].birthDate);
            }
            return {success: scenario.writeSuccess !== false};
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
        website: scenario.website, submissionCheck: scenario.submissionCheck,
        children: scenario.children ?? [], chronicPatients: [], peopleWithDisabilities: [], warInjured: [],
      }),
    }));
    assert.equal(response.status, scenario.status);
    assert.equal((await response.json()).confirmed === true, scenario.status === 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(writes, scenario.writes);
    assert.equal(verify.mock.callCount(), scenario.calls ?? 1);
  });
}


test('duplicate national ID cannot overwrite existing record (real SQLite)', async t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => { sqlite.close(); delete globalThis.__assistanceTestContext; });
  sqlite.exec(`CREATE TABLE assistance_applications (
    id INTEGER PRIMARY KEY AUTOINCREMENT, national_id TEXT UNIQUE NOT NULL, submitted_at TEXT NOT NULL, full_name TEXT NOT NULL,
    primary_phone TEXT NOT NULL, alternate_phone TEXT, birth_date TEXT NOT NULL, email TEXT,
    marital_status TEXT NOT NULL, governorate TEXT NOT NULL, original_address TEXT NOT NULL,
    current_governorate TEXT NOT NULL, current_address TEXT NOT NULL, housing_status TEXT NOT NULL,
    housing_type TEXT, consent INTEGER NOT NULL, source TEXT NOT NULL, raw_payload TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ); CREATE TABLE assistance_form_fields(field_key TEXT, field_type TEXT, options_json TEXT, is_required INTEGER, is_active INTEGER, is_core INTEGER, sort_order INTEGER, id INTEGER);`);
  globalThis.__assistanceTestContext = { env: {
    TURNSTILE_SECRET_KEY: 'fake-test-secret',
    ASSISTANCE_DB: { prepare(query) {
      const stmt = sqlite.prepare(query);
      return { all: async () => ({ results: stmt.all() }), bind: (...values) => ({ run: async () => { stmt.run(...values); return {success:true}; }, first: async () => stmt.get(...values) ?? null }) };
    } },
  } };
  t.mock.method(globalThis,'fetch',async()=>Response.json({success:true,hostname:production}));
  const submit = (fullName, primaryPhone) => POST(new Request(`https://${production}/api/assistance-applications`, {
    method:'POST',headers:{'content-type':'application/json',origin:`https://${production}`},
    body:JSON.stringify({
      fullName,nationalId:'000000000',primaryPhone,birthDate:'1990-01-01',maritalStatus:'مطلق',
      governorate:'غزة',originalAddress:'Synthetic',currentGovernorate:'غزة',currentAddress:'Synthetic',
      housingStatus:'لا يوجد ضرر صالح للسكن',consent:'yes',startedAt:Date.now()-5000,
      turnstileToken:'fake-test-token',children:[],chronicPatients:[],peopleWithDisabilities:[],warInjured:[],
    }),
  }));
  const first=await submit('Original synthetic','00000000');
  assert.equal(first.status,200);
  const duplicate=await submit('Different synthetic','11111111');
  assert.equal(duplicate.status,200);
  const firstPayload=await first.json();
  assert.equal(firstPayload.confirmed,true);
  assert.deepEqual(await duplicate.json(),firstPayload);
  const records=sqlite.prepare('SELECT full_name, primary_phone FROM assistance_applications').all();
  assert.equal(records.length,1);
  assert.equal(records[0].full_name,'Original synthetic');
  assert.equal(records[0].primary_phone,'00000000');
});
