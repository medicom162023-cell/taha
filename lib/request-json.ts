// Enforce the actual byte limit even when Content-Length is absent.
type JsonResult = { ok: true; data: Record<string, unknown> } | { ok: false; status: 400 | 413 | 415 };

export async function readJsonObject(request: Request, maxBytes: number): Promise<JsonResult> {
  const mediaType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') return { ok: false, status: 415 };
  const declared = request.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || !Number.isSafeInteger(Number(declared)))) return { ok: false, status: 400 };
  if (declared !== null && Number(declared) > maxBytes) return { ok: false, status: 413 };
  if (!request.body) return { ok: false, status: 400 };
  const reader = request.body.getReader();
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0;
    let json = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        // Do not wait for the sender to complete an oversized stream.
        void reader.cancel().catch(() => {});
        return { ok: false, status: 413 };
      }
      json += decoder.decode(value, { stream: true });
    }
    json += decoder.decode();
    const value: unknown = JSON.parse(json);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, status: 400 };
    return { ok: true, data: value as Record<string, unknown> };
  } catch {
    return { ok: false, status: 400 };
  } finally {
    reader.releaseLock();
  }
}
