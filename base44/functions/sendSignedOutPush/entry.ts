import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

/**
 * Sends targeted push notifications to specific users based on their email(s).
 * Uses the FCM HTTP v1 API with a Firebase service account OAuth token.
 *
 * Payload:
 *   - user_email: string | string[]  — one or more target emails
 *   - title: string                  — notification title
 *   - body: string                   — notification body
 *   - data: object (optional)        — extra key-value data for deep linking etc.
 *   - image_url: string (optional)   — image to show in notification
 */

// Get OAuth2 access token from service account
async function getAccessToken(serviceAccount) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const payload = {
    iss: serviceAccount.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  };

  const encode = (obj) => btoa(JSON.stringify(obj)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const headerB64 = encode(header);
  const payloadB64 = encode(payload);
  const signingInput = `${headerB64}.${payloadB64}`;

  const privateKey = serviceAccount.private_key.replace(/\\n/g, '\n');
  const pemContents = privateKey
    .replace("-----BEGIN PRIVATE KEY-----", "")
    .replace("-----END PRIVATE KEY-----", "")
    .replace(/\n/g, "");
  const binaryKey = Uint8Array.from(atob(pemContents), c => c.charCodeAt(0));
  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8", binaryKey.buffer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false, ["sign"]
  );

  const signatureBytes = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5", cryptoKey,
    new TextEncoder().encode(signingInput)
  );
  const signatureB64 = btoa(String.fromCharCode(...new Uint8Array(signatureBytes)))
    .replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");

  const jwt = `${signingInput}.${signatureB64}`;

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
  });
  const tokenData = await tokenRes.json();
  return tokenData.access_token;
}

async function sendBatch(tokens, notification, data, accessToken, projectId) {
  let successCount = 0;
  let failureCount = 0;
  const invalidTokens = [];

  const batchSize = 100;
  for (let i = 0; i < tokens.length; i += batchSize) {
    const batch = tokens.slice(i, i + batchSize);
    const results = await Promise.all(batch.map(async (token) => {
      const message = {
        message: {
          token,
          notification: {
            title: notification.title,
            body: notification.body,
            ...(notification.image_url ? { image: notification.image_url } : {})
          },
          data: data || {},
          apns: {
            headers: {
              "apns-push-type": "alert",
              "apns-priority": "10",
              "apns-topic": "co.beancoffee.app"
            },
            payload: {
              aps: {
                alert: { title: notification.title, body: notification.body },
                sound: "default",
                badge: 1
              }
            }
          },
          android: {
            priority: "high",
            notification: {
              sound: "default",
              channel_id: "default",
              default_sound: true,
              default_vibrate_timings: true,
              default_light_settings: true,
              notification_priority: "PRIORITY_HIGH",
              visibility: "PUBLIC"
            }
          }
        }
      };

      const res = await fetch(
        `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`,
        {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${accessToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify(message)
        }
      );
      const result = await res.json();
      if (res.ok) {
        return { success: true };
      } else {
        const errorCode = result?.error?.details?.[0]?.errorCode || result?.error?.status;
        if (errorCode === "UNREGISTERED" || errorCode === "INVALID_ARGUMENT") {
          return { success: false, invalidToken: token };
        }
        return { success: false };
      }
    }));

    results.forEach(r => {
      if (r.success) successCount++;
      else {
        failureCount++;
        if (r.invalidToken) invalidTokens.push(r.invalidToken);
      }
    });
  }

  return { successCount, failureCount, invalidTokens };

/**
 * Push to phones that have the Bean app but NO signed-in account.
 * These devices can't be personalised, so they get one general message.
 * Never reaches a signed-in customer (they get personalised pushes instead).
 *
 * Payload: { title, body, deep_link?, dry_run? }
 *   dry_run: true → returns how many devices would receive it, sends nothing.
 * Admin-only. Blocked during quiet hours (00:00–09:00 PKT).
 */
Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user || (user.role !== 'admin' && user.role !== 'super_admin')) {
      return Response.json({ error: 'Forbidden: admin access required' }, { status: 403 });
    }
    const { title, body, deep_link, dry_run } = await req.json().catch(() => ({}));

    const all = (await base44.asServiceRole.entities.DeviceToken.filter({ is_active: true }, '-updated_date', 20000)) || [];
    const isRealEmail = (s) => typeof s === 'string' && s.includes('@') && !s.includes('service+');
    const signedOut = all.filter(t => !isRealEmail(t.user_email) && !isRealEmail(t.created_by));
    const tokens = [...new Set(signedOut.map(t => t.token).filter(Boolean))];
    const byPlatform = signedOut.reduce((a, t) => (a[t.platform || 'unknown'] = (a[t.platform || 'unknown'] || 0) + 1, a), {});

    if (dry_run) {
      return Response.json({ success: true, dry_run: true, devices: tokens.length, byPlatform });
    }
    if (!title || !body) return Response.json({ error: 'title and body are required' }, { status: 400 });

    const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', hour: '2-digit', hour12: false }).format(new Date()));
    if (h < 9) return Response.json({ error: 'Quiet hours — pushes can only go out between 9am and midnight (PKT).' }, { status: 400 });
    if (tokens.length === 0) return Response.json({ success: true, sent_count: 0, message: 'No signed-out devices' });

    const serviceAccount = JSON.parse(Deno.env.get('FIREBASE_SERVICE_ACCOUNT') || '{}');
    const accessToken = await getAccessToken(serviceAccount);
    if (!accessToken) return Response.json({ error: 'Failed to obtain Firebase access token' }, { status: 500 });

    const { successCount, failureCount, invalidTokens } = await sendBatch(
      tokens, { title, body }, deep_link ? { deep_link } : {}, accessToken, serviceAccount.project_id
    );
    for (const token of invalidTokens) {
      for (const r of signedOut.filter(t => t.token === token && t.id)) {
        await base44.asServiceRole.entities.DeviceToken.update(r.id, { is_active: false });
      }
    }
    return Response.json({ success: true, devices: tokens.length, sent_count: successCount, failure_count: failureCount, deactivated_tokens: invalidTokens.length });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
