import { getCloudflareContext } from '@opennextjs/cloudflare';
import { readJsonObject } from '../../../lib/request-json';

export const runtime = 'nodejs';

type Person = { name?: unknown; nationalId?: unknown; birthDate?: unknown; detail?: unknown };
type AssistanceDatabase = {
  prepare(query: string): {
    bind(...values: unknown[]): { run(): Promise<{ success: boolean }>; first<T = Record<string, unknown>>(): Promise<T | null> };
    all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  };
};
type Submission = Record<string, unknown> & {
  fullName?: unknown;
  nationalId?: unknown;
  primaryPhone?: unknown;
  alternatePhone?: unknown;
  birthDate?: unknown;
  email?: unknown;
  maritalStatus?: unknown;
  governorate?: unknown;
  originalAddress?: unknown;
  currentGovernorate?: unknown;
  currentAddress?: unknown;
  housingStatus?: unknown;
  housingType?: unknown;
  consent?: unknown;
  website?: unknown;
  submissionCheck?: unknown;
  startedAt?: unknown;
  turnstileToken?: unknown;
  wives?: unknown;
  children?: unknown;
  chronicPatients?: unknown;
  peopleWithDisabilities?: unknown;
  warInjured?: unknown;
  customFields?: unknown;
};

const allowedTurnstileHostnames = new Set(['aard.ps', 'www.aard.ps', 'aard-figma-test.aard-preview.workers.dev']);
const allowedGovernorates = new Set(['شمال غزة', 'غزة', 'الوسطى', 'خانيونس', 'رفح']);
const allowedMaritalStatuses = new Set(['متزوج', 'مطلق', 'أرمل']);
const allowedHousingStatuses = new Set(['لا يوجد ضرر صالح للسكن', 'ضرر جزئي صالح للسكن', 'ضرر كلي غير صالح للسكن']);
const allowedHousingTypes = new Set(['ملك', 'إيجار', 'مركز إيواء', 'استضافة عند الأقارب', 'خيمة', '']);

function text(value: unknown, max: number, required = false) {
  if (typeof value !== 'string') return required ? null : '';
  const normalized = value.trim();
  if ((required && !normalized) || normalized.length > max) return null;
  return normalized;
}

function phone(value: unknown, required = false) {
  const valueText = text(value, 16, required);
  if (valueText === null) return null;
  if (!valueText && !required) return '';
  if (!/^\+?[0-9 -]+$/.test(valueText)) return null;
  const digits = valueText.replace(/\D/g, '');
  return digits.length >= 8 && digits.length <= 15 ? valueText : null;
}

function isDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const timestamp = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value && timestamp <= Date.now();
}

function people(value: unknown, max: number, requirements: { identity?: boolean; birthDate?: boolean; detail?: boolean }) {
  if (!Array.isArray(value) || value.length > max) return null;
  const result = [];
  for (const person of value as Person[]) {
    if (!person || typeof person !== 'object' || Array.isArray(person)) return null;
    const name = text(person.name, 120, true);
    const nationalId = requirements.identity ? text(person.nationalId, 9, true) : text(person.nationalId, 9);
    const birthDate = requirements.birthDate ? text(person.birthDate, 10, true) : text(person.birthDate, 10);
    const detail = requirements.detail ? text(person.detail, 160, true) : text(person.detail, 160);
    if (!name || nationalId === null || birthDate === null || detail === null) return null;
    if (requirements.identity && !/^\d{9}$/.test(nationalId)) return null;
    if (requirements.birthDate && !isDate(birthDate)) return null;
    result.push({ name, nationalId, birthDate, detail });
  }
  return result;
}

function json(message: string, status: number) {
  return Response.json({ message }, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request) {
  const requestUrl = new URL(request.url);
  const origin = request.headers.get('origin');
  if (origin && origin !== requestUrl.origin) return json('مصدر الطلب غير مسموح.', 403);

  const parsed = await readJsonObject(request, 100_000);
  if (!parsed.ok) return json('الطلب غير صالح أو يتجاوز الحجم المسموح.', parsed.status);
  const body: Submission = parsed.data;

  // A caught spam trap must not look like a saved application to a human.
  if (body.website || body.submissionCheck) return json('تعذر إكمال التحقق من الطلب. يرجى مراجعة البيانات والمحاولة مرة أخرى.', 422);
  if (typeof body.startedAt !== 'number' || !Number.isFinite(body.startedAt) || Date.now() - body.startedAt < 2_000 || Date.now() - body.startedAt > 86_400_000) {
    return json('انتهت جلسة النموذج. أعد تحميل الصفحة وحاول مجددًا.', 400);
  }

  const turnstileToken = text(body.turnstileToken, 2048, true);
  if (!turnstileToken) return json('يرجى إكمال التحقق الأمني.', 422);

  const fullName = text(body.fullName, 120, true);
  const nationalId = text(body.nationalId, 9, true);
  const primaryPhone = phone(body.primaryPhone, true);
  const alternatePhone = phone(body.alternatePhone);
  const birthDate = text(body.birthDate, 10, true);
  const email = text(body.email, 160);
  const maritalStatus = text(body.maritalStatus, 20, true);
  const governorate = text(body.governorate, 30, true);
  const originalAddress = text(body.originalAddress, 240, true);
  const currentGovernorate = text(body.currentGovernorate, 30, true);
  const currentAddress = text(body.currentAddress, 240, true);
  const housingStatus = text(body.housingStatus, 80, true);
  const housingType = text(body.housingType, 80);

  if (!fullName || !nationalId || !/^\d{9}$/.test(nationalId) || !primaryPhone || !birthDate || !isDate(birthDate)) return json('تحقق من البيانات الأساسية ورقم الهوية.', 422);
  if (alternatePhone === null || email === null || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return json('تحقق من بيانات التواصل.', 422);
  if (!maritalStatus || !allowedMaritalStatuses.has(maritalStatus) || !governorate || !allowedGovernorates.has(governorate) || !currentGovernorate || !allowedGovernorates.has(currentGovernorate)) return json('تحقق من الحالة الاجتماعية والمحافظة.', 422);
  if (!originalAddress || !currentAddress || !housingStatus || !allowedHousingStatuses.has(housingStatus) || housingType === null || !allowedHousingTypes.has(housingType)) return json('تحقق من بيانات السكن.', 422);
  if (body.consent !== 'yes') return json('يجب الموافقة على التعهد قبل الإرسال.', 422);

  const wives = maritalStatus === 'متزوج' ? people(body.wives, 4, { identity: true, birthDate: true }) : [];
  const children = people(body.children, 20, { identity: true, birthDate: true });
  const chronicPatients = people(body.chronicPatients, 10, { detail: true });
  const peopleWithDisabilities = people(body.peopleWithDisabilities, 10, { detail: true });
  const warInjured = people(body.warInjured, 10, { detail: true });
  if (!wives || !children || !chronicPatients || !peopleWithDisabilities || !warInjured) return json('تحقق من بيانات أفراد الأسرة.', 422);

  const submittedAt = new Date().toISOString();
  const rawPayload = JSON.stringify({
    version: 1,
    wives,
    children,
    chronicPatients,
    peopleWithDisabilities,
    warInjured,
  });
  if (rawPayload.length > 64_000) return json('حجم البيانات المدخلة كبير جدًا.', 413);

  try {
    const { env } = getCloudflareContext();
    const bindings = env as unknown as { ASSISTANCE_DB?: AssistanceDatabase; TURNSTILE_SECRET_KEY?: string };
    const database = bindings.ASSISTANCE_DB;
    if (!database) return json('خدمة التسجيل غير متاحة مؤقتًا.', 503);
    if (!bindings.TURNSTILE_SECRET_KEY) return json('التحقق الأمني غير متاح مؤقتًا.', 503);

    const validatedCustomFields: Record<string, string> = Object.create(null);
    try {
      const configured = await database.prepare(`SELECT field_key AS fieldKey, field_type AS fieldType, options_json AS optionsJson, is_required AS isRequired FROM assistance_form_fields WHERE is_active = 1 AND is_core = 0 ORDER BY sort_order, id`).all<{
        fieldKey:string; fieldType:string; optionsJson:string; isRequired:number;
      }>();
      const submitted = body.customFields && typeof body.customFields === 'object' && !Array.isArray(body.customFields) ? body.customFields as Record<string, unknown> : {};
      for (const field of configured.results || []) {
        const value = text(submitted[field.fieldKey], field.fieldType === 'textarea' ? 1000 : 500, Boolean(field.isRequired));
        if (value === null) return json('تحقق من الحقول الإضافية المطلوبة.', 422);
        const options = JSON.parse(field.optionsJson || '[]') as string[];
        if ((field.fieldType === 'select' || field.fieldType === 'radio') && value && !options.includes(value)) return json('قيمة أحد الحقول الإضافية غير صحيحة.', 422);
        validatedCustomFields[field.fieldKey] = value || '';
      }
    } catch {
      console.error('Custom fields validation unavailable');
      return json('إعدادات الاستمارة غير متاحة مؤقتًا.', 503);
    }

    const verificationBody = new FormData();
    verificationBody.set('secret', bindings.TURNSTILE_SECRET_KEY);
    verificationBody.set('response', turnstileToken);
    const connectingIp = request.headers.get('cf-connecting-ip');
    if (connectingIp) verificationBody.set('remoteip', connectingIp);
    const verificationResponse = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: verificationBody,
    });
    const verification = await verificationResponse.json() as { success?: boolean; hostname?: string } | null;
    // Accept only a successful Siteverify result for the exact approved request host.
    if (!verificationResponse.ok || verification?.success !== true ||
        !allowedTurnstileHostnames.has(requestUrl.hostname) ||
        verification.hostname !== requestUrl.hostname) {
      return json('فشل التحقق الأمني. يرجى المحاولة مجددًا.', 403);
    }

    const payloadWithCustomFields = JSON.stringify({ ...JSON.parse(rawPayload), customFields: validatedCustomFields });
    const write = await database.prepare(`
      INSERT INTO assistance_applications (
        national_id, submitted_at, full_name, primary_phone, alternate_phone,
        birth_date, email, marital_status, governorate, original_address,
        current_governorate, current_address, housing_status, housing_type,
        consent, source, raw_payload, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'native-web-form', ?, CURRENT_TIMESTAMP)
      ON CONFLICT(national_id) DO NOTHING
    `).bind(
      nationalId, submittedAt, fullName, primaryPhone, alternatePhone || null,
      birthDate, email || null, maritalStatus, governorate, originalAddress,
      currentGovernorate, currentAddress, housingStatus, housingType || null, payloadWithCustomFields,
    ).run();
    // Confirm persistence, including a previously saved duplicate, without disclosing which case occurred.
    if (write?.success !== true) return json('تعذر تأكيد حفظ الطلب. يرجى المحاولة لاحقًا.', 500);
    const confirmed = await database.prepare('SELECT id FROM assistance_applications WHERE national_id = ? LIMIT 1')
      .bind(nationalId).first<{ id: number }>();
    if (!confirmed || !Number.isSafeInteger(confirmed.id) || confirmed.id <= 0) {
      return json('تعذر تأكيد حفظ الطلب. يرجى المحاولة لاحقًا.', 500);
    }
    return Response.json({
      confirmed: true,
      message: 'تم تأكيد استلام الطلب وحفظه. إذا كان لديك طلب سابق، فلن يتم استبداله. يرجى التواصل مع الإدارة لتصحيح البيانات.',
    }, { status: 200, headers: { 'Cache-Control': 'no-store' } });
  } catch {
    console.error('Assistance application submission failed');
    return json('تعذر حفظ الطلب حاليًا. يرجى المحاولة لاحقًا.', 500);
  }
}
