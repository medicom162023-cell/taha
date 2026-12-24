import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

const root = new URL('../', import.meta.url);
const hooks = registerHooks({resolve(specifier, context, nextResolve) {
  if(specifier === '@opennextjs/cloudflare') return {url:'data:text/javascript,export const getCloudflareContext=()=>globalThis.__adminSecurityTestContext;',shortCircuit:true};
  if(specifier.startsWith('@/')) return {url:new URL(specifier.slice(2)+'.ts',root).href,shortCircuit:true};
  if(specifier.endsWith('/admin-totp') || specifier.endsWith('/request-json') || specifier.endsWith('/safe-csv')) return nextResolve(specifier+'.ts',context);
  return nextResolve(specifier,context);
}});
let login, auth, list, exportRoute;
try {
  login=await import('../app/api/admin/login/route.ts');
  auth=await import('../lib/assistance-admin.ts');
  list=await import('../app/api/admin/assistance/route.ts');
  exportRoute=await import('../app/api/admin/assistance/export/route.ts');
} finally { hooks.deregister(); }

function req(path, opts={}) {
  return new Request('https://aard.invalid'+path,opts);
}
function loginRequest(ip, password, otp, origin='https://aard.invalid') {
  return req('/api/admin/login',{method:'POST',headers:{'content-type':'application/json',origin,'cf-connecting-ip':ip},body:JSON.stringify({password,otp})});
}

test('real SQLite limiter + mandatory MFA + replay prevention + v3 revocable sessions', async t=>{
  const sqlite=new DatabaseSync(':memory:');
  t.after(()=>{sqlite.close();delete globalThis.__adminSecurityTestContext;});
  sqlite.exec(readFileSync(new URL('migrations/0003_admin_security.sql',root),'utf8'));
  sqlite.exec(readFileSync(new URL('migrations/0004_admin_sessions.sql',root),'utf8'));
  const db={prepare(query){
    const stmt=sqlite.prepare(query);
    const exec=(...values)=>({run:async()=>stmt.run(...values),first:async()=>stmt.get(...values)??null,all:async()=>({results:stmt.all(...values)})});
    return {...exec(),bind:exec};
  }};
  const env={ASSISTANCE_DB:db,ADMIN_PASSWORD:'only-a-test-password',ADMIN_SESSION_SECRET:'synthetic-testing-session-secret',ADMIN_TOTP_SECRET:'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'};
  globalThis.__adminSecurityTestContext={env};
  let now=59_000;
  t.mock.method(Date,'now',()=>now);
  assert.equal((await list.GET(req('/api/admin/assistance'))).status,401);
  assert.equal((await exportRoute.GET(req('/api/admin/assistance/export'))).status,401);
  assert.equal((await login.POST(loginRequest('192.0.2.1',env.ADMIN_PASSWORD,'287082','https://external.invalid'))).status,403);
  assert.equal((await login.POST(loginRequest('192.0.2.1',env.ADMIN_PASSWORD,'000000'))).status,401);
  assert.equal((await login.POST(loginRequest('192.0.2.1','wrong','287082'))).status,401);
  const good=await login.POST(loginRequest('192.0.2.1',env.ADMIN_PASSWORD,'287082'));
  assert.equal(good.status,200);
  const cookie=good.headers.get('set-cookie');
  assert.match(cookie,/aard_admin_session=v3\./);
  assert.match(cookie,/HttpOnly; Secure; SameSite=Strict/);
  assert.equal(await auth.isAdminRequest(req('/api/admin/assistance',{headers:{cookie:cookie.split(';')[0]}})),true);
  const activeCookie = cookie.split(';')[0];
  const stored = sqlite.prepare('SELECT session_key,expires_at FROM assistance_admin_sessions').get();
  assert.match(stored.session_key,/^[A-Za-z0-9_-]{43}$/);
  assert.ok(!activeCookie.includes(stored.session_key));
  assert.equal(stored.expires_at,now + 8*60*60*1000);
  const otherToken = await auth.createAdminSession();
  const otherCookie = 'aard_admin_session='+otherToken;
  const logoutRequest = req('/api/admin/login',{method:'DELETE',headers:{origin:'https://aard.invalid',cookie:activeCookie}});
  const wrongOriginLogout = req('/api/admin/login',{method:'DELETE',headers:{origin:'https://external.invalid',cookie:activeCookie}});
  assert.equal((await login.DELETE(wrongOriginLogout)).status,403);
  assert.equal(await auth.isAdminRequest(req('/api/admin/assistance',{headers:{cookie:activeCookie}})),true);
  // A storage outage must not claim successful logout, nor allow reads.
  env.ASSISTANCE_DB={prepare(){throw Error('synthetic outage')}};
  assert.equal(await auth.isAdminRequest(req('/api/admin/assistance',{headers:{cookie:activeCookie}})),false);
  const outageLogout=await login.DELETE(logoutRequest);
  assert.equal(outageLogout.status,503);
  assert.equal(outageLogout.headers.get('set-cookie'),null);
  env.ASSISTANCE_DB=db;
  const loggedOut=await login.DELETE(logoutRequest);
  assert.equal(loggedOut.status,200);
  assert.match(loggedOut.headers.get('set-cookie'),/Max-Age=0/);
  assert.equal(await auth.isAdminRequest(req('/api/admin/assistance',{headers:{cookie:activeCookie}})),false);
  assert.equal((await list.GET(req('/api/admin/assistance',{headers:{cookie:activeCookie}}))).status,401);
  assert.equal((await exportRoute.GET(req('/api/admin/assistance/export',{headers:{cookie:activeCookie}}))).status,401);
  assert.equal((await login.DELETE(logoutRequest)).status,200);
  assert.equal(await auth.isAdminRequest(req('/api/admin/assistance',{headers:{cookie:otherCookie}})),true);
  // Pre-migration validly formatted v2 cookies cannot be revived.
  assert.equal(await auth.isAdminRequest(req('/api/admin/assistance',{headers:{cookie:otherCookie.replace('v3.','v2.')}})),false);
  const priorNow=now;
  now=stored.expires_at;
  assert.equal(await auth.isAdminRequest(req('/api/admin/assistance',{headers:{cookie:otherCookie}})),false);
  await auth.createAdminSession();
  assert.equal(sqlite.prepare('SELECT count(*) n FROM assistance_admin_sessions').get().n,1);
  now=priorNow;

  assert.equal(await auth.isAdminRequest(req('/api/admin/assistance',{headers:{cookie:'aard_admin_session=28800000.fake.signature'}})),false);
  assert.equal((await login.POST(loginRequest('192.0.2.2',env.ADMIN_PASSWORD,'287082'))).status,401);
  for(let i=0;i<5;i++) assert.equal((await login.POST(loginRequest('192.0.2.3','wrong','000000'))).status,401);
  const throttled=await login.POST(loginRequest('192.0.2.3','wrong','000000'));
  assert.equal(throttled.status,429);
  assert.ok(Number(throttled.headers.get('retry-after'))>0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM assistance_admin_login_limits WHERE bucket_key LIKE '192.%'").get().n,0);
  now=301_000;
  assert.equal((await login.POST(loginRequest('192.0.2.3','wrong','000000'))).status,401);
  delete env.ADMIN_TOTP_SECRET;
  assert.equal((await login.POST(loginRequest('192.0.2.4',env.ADMIN_PASSWORD,'287082'))).status,503);
});
