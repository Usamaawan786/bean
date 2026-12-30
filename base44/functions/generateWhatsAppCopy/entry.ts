import { createClientFromRequest } from 'npm:@base44/sdk@0.8.74';

// Drafts WhatsApp campaign copy for admins. The AI call happens server-side.
export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user.role !== 'admin') return Response.json({ error: 'Forbidden' }, { status: 403 });

    const body = await req.json().catch(() => ({}));
    const goal = String(body.goal || '').trim().slice(0, 500);
    const audienceLabel = String(body.audienceLabel || '').slice(0, 120);
    const audienceDesc = String(body.audienceDesc || '').slice(0, 240);
    const offerType = String(body.offerType || '').slice(0, 60);
    if (!goal) return Response.json({ error: 'goal is required' }, { status: 400 });

    const message = await base44.asServiceRole.integrations.Core.InvokeLLM({
      prompt: `You are a WhatsApp marketing copywriter for "Bean" — a premium Pakistani coffee loyalty app.

Write a short, friendly, high-converting WhatsApp message for the following campaign:
- Campaign goal: ${goal}
- Target audience: ${audienceLabel} — ${audienceDesc}
- Offer type: ${offerType}

Rules:
- Use casual, warm tone (like a friend texting)
- Use emojis naturally
- Keep it under 200 words
- Use {{name}} for personalisation
- Use {{points}} if referencing their points balance
- Use {{tier}} if referencing their tier
- End with a clear call to action
- Use bold via *asterisks* for key info
- Do NOT include any markdown headers`,
    });

    return Response.json({ message: String(message || '') });
  } catch (error) {
    if (error.status === 429) {
      const headers = error.originalError?.response?.headers ?? error.response?.headers;
      return Response.json({ error: error.message }, {
        status: 429,
        headers: { 'Retry-After': headers?.get?.('retry-after') ?? '60' },
      });
    }
    return Response.json({ error: error.message }, { status: 500 });
  }
}