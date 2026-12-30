import { createClientFromRequest } from 'npm:@base44/sdk@0.8.74';

// Generates a menu photo for admins. The image call happens server-side so the
// integration cannot be driven from a browser.
export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user.role !== 'admin') return Response.json({ error: 'Forbidden' }, { status: 403 });

    const body = await req.json().catch(() => ({}));
    const prompt = String(body.prompt || '').trim().slice(0, 4000);
    if (!prompt) return Response.json({ error: 'prompt is required' }, { status: 400 });

    const urls = Array.isArray(body.existing_image_urls) ? body.existing_image_urls : [];
    const existing = urls
      .filter((u) => typeof u === 'string' && /^https:\/\//.test(u) && u.length < 2000)
      .slice(0, 3);

    const res = await base44.asServiceRole.integrations.Core.GenerateImage({
      prompt,
      existing_image_urls: existing.length ? existing : undefined,
    });

    if (!res?.url) return Response.json({ error: 'No image returned' }, { status: 502 });
    return Response.json({ url: res.url });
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