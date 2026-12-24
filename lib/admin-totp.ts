// RFC 6238, six digits, SHA-1 and a 30-second time step (authenticator apps).
function decodeBase32(secret: string): Uint8Array | null {
  const normalized = secret.trim().toUpperCase();
  if (!/^[A-Z2-7]{32,128}$/.test(normalized)) return null;
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bytes: number[] = [];
  let buffer = 0, bits = 0;
  for (const char of normalized) {
    buffer = (buffer << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((buffer >>> bits) & 255); }
  }
  if (bits && (buffer & ((1 << bits) - 1))) return null;
  return Uint8Array.from(bytes);
}

export function validTotpSecret(secret: string) {
  return decodeBase32(secret) !== null;
}

export async function matchingTotpCounter(secret: string, code: string, now = Date.now()): Promise<number | null> {
  const keyBytes = decodeBase32(secret);
  if (!keyBytes || !/^\d{6}$/.test(code)) return null;
  const key = await crypto.subtle.importKey('raw', new Uint8Array(keyBytes).buffer, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const current = Math.floor(now / 30_000);
  let matched: number | null = null;
  for (const counter of [current - 1, current, current + 1]) {
    if (counter < 0) continue;
    const data = new ArrayBuffer(8);
    new DataView(data).setBigUint64(0, BigInt(counter));
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, data));
    const offset = mac[mac.length - 1] & 15;
    const value = ((mac[offset] & 127) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
    const expected = String(value % 1_000_000).padStart(6, '0');
    let difference = 0;
    for (let i = 0; i < 6; i++) difference |= expected.charCodeAt(i) ^ code.charCodeAt(i);
    if (difference === 0) matched = counter;
  }
  return matched;
}
