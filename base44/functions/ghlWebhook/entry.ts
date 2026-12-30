import { createClientFromRequest } from 'npm:@base44/sdk@0.8.74';
import { constantTimeEqual, isEmail } from '../../shared/webhookAuth.ts';

// GHL delivery/open/click webhook. Must be called with the shared token so only
// GHL can drive EmailLog / EmailCampaign writes:
//   <app url>/functions/ghlWebhook?token=<GHL_WEBHOOK_TOKEN or GHL_API_KEY>
export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);

    const expected = Deno.env.get('GHL_WEBHOOK_TOKEN') || Deno.env.get('GHL_API_KEY') || '';
    if (!expected) {
      return Response.json({ error: 'Webhook token is not configured' }, { status: 500 });
    }

    const url = new URL(req.url);
    const token = url.searchParams.get('token') || req.headers.get('x-webhook-token') || '';
    if (!constantTimeEqual(token, expected)) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const payload = await req.json().catch(() => ({}));
    const { type, email, messageId, timestamp } = payload || {};

    const allowedTypes = ['delivered', 'opened', 'clicked', 'bounced', 'complained', 'spam'];
    if (!isEmail(email)) {
      return Response.json({ message: 'No valid email in payload' }, { status: 200 });
    }
    if (!allowedTypes.includes(type)) {
      return Response.json({ message: 'Ignored event type' }, { status: 200 });
    }

    const logs = await base44.asServiceRole.entities.EmailLog.filter({ recipient_email: email });
    if (!logs || logs.length === 0) {
      return Response.json({ message: 'Email log not found' }, { status: 200 });
    }

    const log = logs[logs.length - 1];
    const when = typeof timestamp === 'string' ? timestamp : new Date().toISOString();

    const bumpCampaign = async (field) => {
      if (!log.campaign_id) return;
      const campaigns = await base44.asServiceRole.entities.EmailCampaign.filter({ id: log.campaign_id });
      if (!campaigns || campaigns.length === 0) return;
      const campaign = campaigns[0];
      await base44.asServiceRole.entities.EmailCampaign.update(campaign.id, {
        [field]: (campaign[field] || 0) + 1,
      });
    };

    switch (type) {
      case 'delivered':
        await base44.asServiceRole.entities.EmailLog.update(log.id, { status: 'delivered' });
        break;
      case 'opened':
        await base44.asServiceRole.entities.EmailLog.update(log.id, { status: 'opened', opened_at: when });
        await bumpCampaign('opened_count');
        break;
      case 'clicked':
        await base44.asServiceRole.entities.EmailLog.update(log.id, { status: 'clicked', clicked_at: when });
        await bumpCampaign('clicked_count');
        break;
      case 'bounced':
        await base44.asServiceRole.entities.EmailLog.update(log.id, {
          status: 'bounced',
          error_message: String(payload.reason || 'Email bounced').slice(0, 200),
        });
        await bumpCampaign('bounced_count');
        break;
      case 'complained':
      case 'spam':
        await base44.asServiceRole.entities.EmailLog.update(log.id, {
          status: 'bounced',
          error_message: 'Marked as spam',
        });
        break;
      default:
        break;
    }

    return Response.json({ message: 'Webhook processed' }, { status: 200 });
  } catch (error) {
    console.error('GHL webhook error:', error.message);
    return Response.json({ error: 'Webhook failed' }, { status: 500 });
  }
}