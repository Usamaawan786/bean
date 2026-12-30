import { createClientFromRequest } from 'npm:@base44/sdk@0.8.74';

// Drafts push notification variations for admins. The AI call happens server-side.
export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user.role !== 'admin') return Response.json({ error: 'Forbidden' }, { status: 403 });

    const body = await req.json().catch(() => ({}));
    const idea = String(body.idea || '').trim().slice(0, 600);
    const tone = String(body.tone || 'warm').slice(0, 60);
    const context = String(body.context || 'general').slice(0, 60);
    if (!idea) return Response.json({ error: 'idea is required' }, { status: 400 });

    const result = await base44.asServiceRole.integrations.Core.InvokeLLM({
      prompt: `You are a push notification copywriter for "Bean" — a premium specialty coffee shop in Lahore, Pakistan that's building a loyal community app before launch.

Generate 3 different push notification variations for the following idea:
Idea: "${idea.replace(/"/g, "'")}"
Tone: ${tone}
Context category: ${context}

Rules:
- Title: max 60 characters, catchy, use 1 relevant emoji
- Body: max 180 characters, conversational, no salesy clichés, no "Buy now" or "Limited time offer" language
- Keep it authentic and brand-consistent with a premium coffee community vibe
- The app has: Points/Rewards, Flash Drops, Community posts, Leaderboard

Output a JSON object with a "variations" array of 3 items, each with: title (string), body (string), deep_link (string — one of: /Home, /Rewards, /FlashDrops, /Community, /Leaderboard).`,
      response_json_schema: {
        type: 'object',
        properties: {
          variations: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                body: { type: 'string' },
                deep_link: { type: 'string' },
              },
            },
          },
        },
      },
    });

    return Response.json({ variations: result?.variations || [] });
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