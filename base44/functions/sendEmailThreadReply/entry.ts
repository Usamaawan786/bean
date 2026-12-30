import { createClientFromRequest } from 'npm:@base44/sdk@0.8.74';

// Sends an admin's reply on an existing support email thread. The recipient is
// taken from the stored thread, never from the request.
export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user.role !== 'admin') return Response.json({ error: 'Forbidden' }, { status: 403 });

    const body = await req.json().catch(() => ({}));
    const threadId = String(body.threadId || '');
    const message = String(body.body || '').trim().slice(0, 5000);
    if (!threadId || !message) {
      return Response.json({ error: 'threadId and body are required' }, { status: 400 });
    }

    const thread = await base44.asServiceRole.entities.EmailThread.get(threadId)
      .catch((e) => (e.status === 404 ? null : Promise.reject(e)));
    if (!thread?.recipient_email) {
      return Response.json({ error: 'Thread not found' }, { status: 404 });
    }

    await base44.asServiceRole.integrations.Core.SendEmail({
      to: thread.recipient_email,
      subject: `Re: ${thread.subject || 'Your message to Bean'}`,
      body: message,
      from_name: 'BEAN Support',
    });

    return Response.json({ success: true });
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