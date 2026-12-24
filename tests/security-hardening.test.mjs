import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readJsonObject } from '../lib/request-json.ts';
import { csvCell } from '../lib/safe-csv.ts';
import { matchingTotpCounter, validTotpSecret } from '../lib/admin-totp.ts';

function request(body, headers = {}) {
  return new Request('https://aard.invalid/api/test', { method:'POST', headers:{'Content-Type':'application/json', ...headers}, body });
}
test('bounded parser accepts a JSON object', async () => {
  assert.deepEqual(await readJsonObject(request('{"a":1}'), 100), {ok:true, data:{a:1}});
});
for (const body of ['null','[]','false','123','"string"','{']) {
  test('reject non-object or invalid JSON: ' + body, async () => {
    assert.deepEqual(await readJsonObject(request(body), 100), {ok:false,status:400});
  });
}
test('reject oversized body without content length, including multibyte data', async () => {
  assert.deepEqual(await readJsonObject(request(JSON.stringify({x:'ع'.repeat(100)})), 120), {ok:false,status:413});
});
test('reject oversized declared content length', async () => {
  assert.deepEqual(await readJsonObject(request('{}', {'content-length':'200'}), 100), {ok:false,status:413});
});
test('reject unexpected content type', async () => {
  assert.deepEqual(await readJsonObject(request('{}', {'content-type':'text/plain'}), 100), {ok:false,status:415});
});
test('CSV neutralizes formulas, whitespace, full-width triggers, and initial line breaks', () => {
  for (const text of ['=1+1','+1','-1','@name','   =1+1','\t=1+1','\nhello','＝1+1','\uFEFF=1+1']) {
    assert.equal(csvCell(text), '"' + "'" + text + '"');
  }
  assert.equal(csvCell('plain "quoted", text'), '"plain ""quoted"", text"');
  assert.equal(csvCell('000000001'), '"000000001"');
  assert.equal(csvCell(null), '""');
});
test('authenticator matches RFC 6238 SHA1 fixture (six-digit truncation)', async () => {
  const fixture='GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(validTotpSecret(fixture),true);
  assert.equal(await matchingTotpCounter(fixture,'287082',59_000),1);
  assert.equal(await matchingTotpCounter(fixture,'287082',120_000),null);
  assert.equal(await matchingTotpCounter(fixture,'000000',59_000),null);
  assert.equal(await matchingTotpCounter('invalid','287082',59_000),null);
});
