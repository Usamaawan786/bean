import { constantTimeEqual } from './webhookAuth.ts';

// The Manager PIN that unlocks inventory edits (re-posting a locked EOD sheet).
// More than one manager can hold a PIN: MANAGER_PIN and MANAGER_PIN_2 may each
// hold a single PIN or a comma-separated list, so another manager can be added
// without removing anyone's existing PIN.
export function managerPins() {
  const raw = [Deno.env.get('MANAGER_PIN'), Deno.env.get('MANAGER_PIN_2')]
    .filter((v) => typeof v === 'string' && v.trim().length > 0)
    .join(',');
  return raw
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

export function isManagerPinConfigured() {
  return managerPins().length > 0;
}

// Constant-time comparison against every configured PIN, with no early exit.
export function isManagerPin(supplied) {
  const pin = String(supplied ?? '');
  if (!pin) return false;
  let ok = false;
  for (const expected of managerPins()) {
    if (constantTimeEqual(pin, expected)) ok = true;
  }
  return ok;
}