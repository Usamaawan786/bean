import { createClientFromRequest } from 'npm:@base44/sdk@0.8.74';
import { constantTimeEqual, internalSignature, isEmail, cleanText } from '../../shared/webhookAuth.ts';

// Only joinWaitlist may trigger a welcome email: it signs the address with a
// server-only secret, so an outsider cannot make the brand mail arbitrary people.
export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json().catch(() => ({}));

    const email = String(body.email || '').trim().toLowerCase();
    const signature = String(body.signature || req.headers.get('x-internal-signature') || '');

    if (!isEmail(email)) {
      return Response.json({ error: 'Invalid email' }, { status: 400 });
    }

    const expected = await internalSignature(email);
    if (!expected || !constantTimeEqual(signature, expected)) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // The address must be a real waitlist signup.
    const signups = await base44.asServiceRole.entities.WaitlistSignup.filter({ email });
    if (!signups || signups.length === 0) {
      return Response.json({ error: 'Not on the waitlist' }, { status: 404 });
    }

    const fullName = cleanText(body.full_name || signups[0].full_name, 80) || 'Friend';
    const nameParts = fullName.split(' ');
    const firstName = nameParts[0];
    const lastName = nameParts.slice(1).join(' ') || '';

    const ghlWebhookUrl =
      'https://services.leadconnectorhq.com/hooks/******/webhook-trigger/fe044896-846d-465d-8078-0f9eeb44bcb7';

    const response = await fetch(ghlWebhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({
        firstName,
        lastName,
        email,
        referralCode: cleanText(body.referral_code, 40) || '',
        triggerWelcomeEmail: true,
      }),
    });

    if (!response.ok) {
      console.error('GHL webhook rejected the welcome email');
      return Response.json({ error: 'Failed to trigger welcome email' }, { status: 502 });
    }

    return Response.json({ success: true });
  } catch (error) {
    console.error('Email send error:', error.message);
    return Response.json({ error: 'Failed to trigger welcome email' }, { status: 500 });
  }
}