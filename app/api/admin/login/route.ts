import { createAdminSession, passwordMatches, sameOrigin, adminJson, adminSecurityConfigured, allowAdminLoginAttempt, consumeAdminTotp, revokeAdminSession } from '@/lib/assistance-admin';
import { readJsonObject } from '../../../../lib/request-json';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  if (!sameOrigin(request)) return adminJson({ message: 'مصدر الطلب غير مسموح.' }, 403);
  try {
    if (!adminSecurityConfigured()) return adminJson({ message: 'تسجيل الدخول غير متاح مؤقتًا.' }, 503);
    const limit = await allowAdminLoginAttempt(request);
    if (!limit.allowed) {
      const response = adminJson({ message: 'محاولات كثيرة. يرجى المحاولة لاحقًا.' }, 429);
      response.headers.set('Retry-After', String(limit.retryAfter));
      return response;
    }
    const parsed = await readJsonObject(request, 4096);
    if (!parsed.ok) return adminJson({ message: 'الطلب غير صالح.' }, parsed.status);
    const { password, otp } = parsed.data;
    if (typeof password !== 'string' || !password || password.length > 256 ||
        typeof otp !== 'string' || !/^\d{6}$/.test(otp) ||
        !(await passwordMatches(password)) || !(await consumeAdminTotp(otp))) {
      return adminJson({ message: 'بيانات تسجيل الدخول غير صحيحة.' }, 401);
    }
    const token = await createAdminSession();
    const response = adminJson({ message: 'تم تسجيل الدخول.' });
    response.headers.append('Set-Cookie', `aard_admin_session=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=28800`);
    return response;
  } catch {
    // Fail closed if the limiter, migration, or security bindings are unavailable.
    return adminJson({ message: 'تسجيل الدخول غير متاح مؤقتًا.' }, 503);
  }
}

export async function DELETE(request: Request) {
  if (!sameOrigin(request)) return adminJson({ message: 'مصدر الطلب غير مسموح.' }, 403);
  try {
    await revokeAdminSession(request);
    const response = adminJson({ message: 'تم تسجيل الخروج.' });
    response.headers.append('Set-Cookie', 'aard_admin_session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0');
    return response;
  } catch {
    // Do not tell the client logout succeeded if the server could not revoke the session.
    return adminJson({ message: 'تعذر تسجيل الخروج مؤقتًا. يرجى المحاولة مجددًا.' }, 503);
  }
}
