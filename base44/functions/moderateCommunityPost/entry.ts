import { createClientFromRequest } from 'npm:@base44/sdk@0.8.74';

// Content moderation for a community post. Runs server-side so the AI call is
// made with app credentials, never from a browser.
export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await req.json().catch(() => ({}));
    const content = String(body.content || '').trim().slice(0, 4000);
    if (!content) return Response.json({ error: 'content is required' }, { status: 400 });

    const result = await base44.asServiceRole.integrations.Core.InvokeLLM({
      prompt: `Analyze this community post for inappropriate content including hate speech, spam, profanity, threats, or harassment.

Post content: "${content.replace(/"/g, "'")}"

Respond with JSON indicating if the content is safe or should be flagged.`,
      response_json_schema: {
        type: 'object',
        properties: {
          is_safe: { type: 'boolean' },
          confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
          reason: { type: 'string' },
        },
      },
    });

    return Response.json({
      is_safe: result?.is_safe !== false,
      reason: result?.reason || null,
    });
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