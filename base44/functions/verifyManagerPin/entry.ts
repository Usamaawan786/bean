import { createClientFromRequest } from 'npm:@base44/sdk@0.8.74';
import { constantTimeEqual } from '../../shared/webhookAuth.ts';

// Verifies the Manager PIN used to override (re-open) a locked EOD
// reconciliation sheet. Constant-time comparison plus per-user attempt
// throttling so the PIN cannot be brute-forced from a staff session.

const MAX_ATTEMPTS = 5;
const LOCK_MS = 5 * 60 * 1000;
const attempts = new Map(); // userId -> { failures, lockedUntil }

export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user || !['admin', 'manager', 'super_admin'].includes(user.role)) {
      return Response.json({ error: 'Forbidden' }, { status: 403 });
    }

    const expected = Deno.env.get('MANAGER_PIN');
    if (!expected) {
      return Response.json({ error: 'MANAGER_PIN not configured' }, { status: 500 });
    }

    const now = Date.now();
    const record = attempts.get(user.id) || { failures: 0, lockedUntil: 0 };
    if (record.lockedUntil > now) {
      const retryAfter = Math.ceil((record.lockedUntil - now) / 1000);
      return Response.json({ error: 'Too many attempts. Try again shortly.' }, {
        status: 429,
        headers: { 'Retry-After': String(retryAfter) },
      });
    }

    const body = await req.json().catch(() => ({}));
    const supplied = String(body.pin ?? '');
    const ok = supplied.length > 0 && constantTimeEqual(supplied, expected);

    if (ok) {
      attempts.delete(user.id);
      return Response.json({ ok: true });
    }

    record.failures += 1;
    if (record.failures >= MAX_ATTEMPTS) {
      record.failures = 0;
      record.lockedUntil = now + LOCK_MS;
    }
    attempts.set(user.id, record);
    console.warn(`Manager PIN rejected for ${user.id} (attempt ${record.failures})`);

    return Response.json({ ok: false });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}