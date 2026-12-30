import { createClientFromRequest } from 'npm:@base44/sdk@0.8.74';
import { internalSignature, isEmail, cleanText } from '../../shared/webhookAuth.ts';

// Public waitlist signup. Everything the visitor sends is validated and
// sanitized before it reaches the CRM, and repeat/flood signups are refused.
export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json().catch(() => ({}));

    const fullName = cleanText(body.full_name, 80);
    const email = String(body.email || '').trim().toLowerCase();
    const rawPhone = cleanText(body.phone, 20);
    const referredBy = cleanText(body.referred_by, 40);

    if (fullName.length < 2) {
      return Response.json({ error: 'Please enter your name' }, { status: 400 });
    }
    if (!isEmail(email)) {
      return Response.json({ error: 'Please enter a valid email address' }, { status: 400 });
    }

    const clientIP =
      req.headers.get('x-forwarded-for')?.split(',')[0].trim() ||
      req.headers.get('x-real-ip') ||
      'unknown';

    const svc = base44.asServiceRole.entities;

    // One signup per address.
    const existing = await svc.WaitlistSignup.filter({ email });
    if (existing && existing.length > 0) {
      return Response.json({
        success: true,
        alreadyJoined: true,
        position: existing[0].position || null,
        referralCode: existing[0].referral_code || null,
      });
    }

    // Flood guard: at most 3 signups from one address in 10 minutes.
    if (clientIP !== 'unknown') {
      const recent = await svc.WaitlistSignup.filter({ ip_address: clientIP });
      const cutoff = Date.now() - 10 * 60 * 1000;
      const recentCount = (recent || []).filter(
        (r) => r.created_date && new Date(r.created_date).getTime() > cutoff
      ).length;
      if (recentCount >= 3) {
        return Response.json({ error: 'Too many signups. Please try again later.' }, {
          status: 429,
          headers: { 'Retry-After': '600' },
        });
      }
    }

    // A referral only counts when it matches a real signup.
    let validReferral = null;
    if (referredBy) {
      const referrer = await svc.WaitlistSignup.filter({ referral_code: referredBy });
      if (referrer && referrer.length > 0) validReferral = referredBy;
    }

    const refCode =
      fullName.split(' ')[0].replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8) +
      Math.random().toString(36).substring(2, 6).toUpperCase();
    const refLink = `https://beancoffee.co/waitlist?ref=${refCode}`;

    let totalCount = 0;
    const batchSize = 100;
    while (true) {
      const batch = await svc.WaitlistSignup.list('created_date', batchSize, totalCount);
      const batchArr = Array.isArray(batch) ? batch : [];
      totalCount += batchArr.length;
      if (batchArr.length < batchSize) break;
    }
    const newPosition = totalCount + 1;

    const phone = rawPhone ? rawPhone.replace(/[^0-9+]/g, '').slice(0, 16) : null;

    await svc.WaitlistSignup.create({
      full_name: fullName,
      email,
      phone,
      referral_code: refCode,
      referral_link: refLink,
      referred_by: validReferral,
      position: newPosition,
      ip_address: clientIP,
      eba_status: 'None',
    });

    const nameParts = fullName.split(' ');
    const firstName = nameParts[0];
    const lastName = nameParts.slice(1).join(' ') || '';

    let normalizedPhone = phone || '';
    if (normalizedPhone.startsWith('0')) {
      normalizedPhone = '+92' + normalizedPhone.slice(1);
    } else if (normalizedPhone.startsWith('92') && !normalizedPhone.startsWith('+')) {
      normalizedPhone = '+' + normalizedPhone;
    }

    const ghlWebhookUrl =
      'https://services.leadconnectorhq.com/hooks/******/webhook-trigger/fe044896-846d-465d-8078-0f9eeb44bcb7';
    const welcomeSignature = await internalSignature(email);

    // Fire and forget — don't block the response
    Promise.all([
      validReferral
        ? svc.functions
            .invoke('checkAndPromoteEBA', { referral_code: validReferral })
            .catch((e) => console.error('EBA check failed:', e.message))
        : Promise.resolve(),
      svc.functions
        .invoke('sendWaitlistWelcomeEmail', {
          full_name: fullName,
          email,
          referral_code: refCode,
          signature: welcomeSignature,
        })
        .catch((e) => console.error('Welcome email failed:', e.message)),
      fetch(ghlWebhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          firstName,
          lastName,
          email,
          phone: normalizedPhone,
          position: newPosition,
          referralCode: refCode,
          referralLink: refLink,
        }),
      }).catch((e) => console.error('GHL webhook failed:', e.message)),
    ]);

    return Response.json({ success: true, position: newPosition, referralCode: refCode });
  } catch (error) {
    console.error('Waitlist signup error:', error.message);
    return Response.json({ error: 'Failed to join waitlist' }, { status: 500 });
  }
}