// Shared helpers for verifying requests that arrive without a logged-in user.

// Length-safe, constant-time string comparison (no early exit on mismatch).
export function constantTimeEqual(a, b) {
  const x = String(a ?? '');
  const y = String(b ?? '');
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

export async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Server-only value shared by our own functions; never sent to a browser.
export function internalSecret() {
  return Deno.env.get('BASE44_APP_ID') || '';
}

export async function internalSignature(message) {
  const secret = internalSecret();
  if (!secret) return '';
  return hmacHex(secret, String(message));
}

export function isEmail(value) {
  return typeof value === 'string' && value.length <= 254 && /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-zA-Z]{2,}$/.test(value.trim());
}

// Strip anything that could inject markup or control characters into a name field.
export function cleanText(value, maxLength = 80) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}