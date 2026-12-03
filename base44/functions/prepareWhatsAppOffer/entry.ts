import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

/**
 * Prepares a WhatsApp offer campaign in GoHighLevel (no messages are sent here).
 *
 *  { action: "setup" }
 *    → makes sure the contact custom fields "Bean Offer Code" and "Bean First Name"
 *      exist in GHL; returns their ids / merge keys for the WhatsApp template.
 *
 *  { action: "assign", campaign, pct, valid_from, expires_at, tag, contacts: [{ contactId, phone, name }] }
 *    → for each contact: issues ONE single-use DiscountVoucher (reused if this
 *      campaign already gave that phone a code), writes the code + a clean first
 *      name onto the GHL contact, and adds the campaign tag (the send audience).
 *
 * Admin-only. Sending happens later from GHL, only after the owner approves.
 */

const GHL = 'https://services.leadconnectorhq.com';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const block = (n) => { const b = new Uint8Array(n); crypto.getRandomValues(b); return [...b].map(x => ALPHABET[x % 32]).join(''); };
const headers = (key) => ({ Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Version: '2021-07-28', Accept: 'application/json' });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const normPhone = (p) => {
  const d = String(p || '').replace(/\D/g, '');
  if (d.startsWith('92') && d.length === 12) return '0' + d.slice(2);
  if (d.length === 10 && d.startsWith('3')) return '0' + d;
  return d;
};

// "muhammad noman" → "Noman", "MALIK ABDULLAH" → "Abdullah", "Dr.Shazia" → "Dr. Shazia", "" → "there"
const firstName = (raw) => {
  const parts = String(raw || '').replace(/\./g, '. ').split(/\s+/).filter(Boolean);
  let f = parts[0] || '';
  if (/^(dr|mr|mrs|ms|miss|engr|prof|sir)\.?$/i.test(f)) f = parts[1] ? `${f.replace(/\.?$/, '.')} ${parts[1]}` : '';
  else if (/^(muhammad|muhammed|mohammad|mohammed|mohd|m|syed|syeda|sardar|malik|rana|raja|chaudhry|ch|hafiz|mian)\.?$/i.test(f) && parts[1]) f = parts[1];
  else if (/^(abdul|abd|abu|abdur|abdus)$/i.test(f) && parts[1]) f = `${f} ${parts[1]}`;
  if (f.replace(/[^a-z]/gi, '').length < 2 || /^\d/.test(f) || /\d{4,}/.test(f)) return 'there';
  return f.split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
};

async function ghl(key, method, path, body) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await fetch(`${GHL}${path}`, { method, headers: headers(key), body: body ? JSON.stringify(body) : undefined });
    if (r.status === 429) { await sleep(1500 * (attempt + 1)); continue; }
    const t = await r.text();
    let j; try { j = JSON.parse(t); } catch { j = { raw: t }; }
    if (!r.ok) throw new Error(`GHL ${method} ${path} ${r.status}: ${t.slice(0, 200)}`);
    return j;
  }
  throw new Error(`GHL ${method} ${path}: rate limited`);
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    // Server-side batch runs (no browser session) authenticate with a one-off
    // secret key instead of an admin login. Remove CAMPAIGN_RUN_KEY when done.
    const runKey = Deno.env.get('CAMPAIGN_RUN_KEY');
    const keyOk = !!runKey && req.headers.get('x-run-key') === runKey;
    const user = keyOk ? { email: 'campaign-runner@bean', role: 'admin' } : await base44.auth.me().catch(() => null);
    if (!user || (user.role !== 'admin' && user.role !== 'super_admin')) {
      return Response.json({ error: 'Forbidden: admin access required' }, { status: 403 });
    }
    const key = Deno.env.get('GHL_API_KEY');
    const loc = Deno.env.get('GHL_LOCATION_ID');
    if (!key || !loc) return Response.json({ error: 'GHL_API_KEY / GHL_LOCATION_ID not set' }, { status: 500 });

    const body = await req.json().catch(() => ({}));

    // ── setup: custom fields ────────────────────────────────────────────────
    const ensureFields = async () => {
      const list = await ghl(key, 'GET', `/locations/${loc}/customFields?model=contact`);
      const fields = list.customFields || [];
      const want = [{ name: 'Bean Offer Code' }, { name: 'Bean First Name' }];
      const out = {};
      for (const w of want) {
        let f = fields.find(x => (x.name || '').toLowerCase() === w.name.toLowerCase());
        if (!f) {
          const created = await ghl(key, 'POST', `/locations/${loc}/customFields`, { name: w.name, dataType: 'TEXT', model: 'contact' });
          f = created.customField || created;
        }
        out[w.name] = { id: f.id, key: f.fieldKey };
      }
      return out;
    };

    if (body.action === 'setup') {
      return Response.json({ success: true, locationId: loc, fields: await ensureFields() });
    }

    if (body.action === 'assign' || body.action === 'assign_page') {
      const { campaign, pct, valid_from, expires_at, tag } = body;
      let contacts = Array.isArray(body.contacts) ? body.contacts : [];
      let nextStartAfter = null;
      // assign_page: pull the next page of WhatsApp conversations straight from GHL
      if (body.action === 'assign_page') {
        const lim = Math.min(Number(body.limit) || 40, 60);
        const qs = new URLSearchParams({ locationId: loc, lastMessageType: 'TYPE_WHATSAPP', status: 'all', limit: String(lim) });
        if (body.startAfterDate) qs.set('startAfterDate', String(body.startAfterDate));
        const page = await ghl(key, 'GET', `/conversations/search?${qs}`);
        const convs = page.conversations || [];
        nextStartAfter = convs.length ? (convs[convs.length - 1].sort?.[0] ?? convs[convs.length - 1].lastMessageDate) : null;
        contacts = convs
          .map(cv => ({ contactId: cv.contactId, phone: cv.phone, name: cv.fullName || cv.contactName || '' }))
          .filter(cv => /^03\d{9}$/.test(normPhone(cv.phone)) && !/(\d)\1{6}/.test(normPhone(cv.phone)));
        if (!convs.length) return Response.json({ success: true, done: 0, failed: [], nextStartAfter: null, finished: true });
      }
      if (!campaign || !pct || !expires_at || !tag) return Response.json({ error: 'campaign, pct, expires_at, tag required' }, { status: 400 });
      if (contacts.length > 60) return Response.json({ error: 'max 60 contacts per call' }, { status: 400 });
      const fields = await ensureFields();
      const codeField = fields['Bean Offer Code'].id;
      const nameField = fields['Bean First Name'].id;

      const results = [];
      for (const c of contacts) {
        try {
          const phone = normPhone(c.phone);
          const name = firstName(c.name);
          // one code per phone per campaign (safe to re-run)
          const existing = await base44.asServiceRole.entities.DiscountVoucher.filter({ campaign, customer_phone: phone });
          let code = existing[0]?.code;
          if (!code) {
            for (let i = 0; i < 6 && !code; i++) {
              const cand = `BEAN-${block(4)}-${block(4)}`;
              const clash = await base44.asServiceRole.entities.DiscountVoucher.filter({ code: cand });
              if (!clash.length) code = cand;
            }
            await base44.asServiceRole.entities.DiscountVoucher.create({
              code, discount_pct: Number(pct), status: 'issued',
              customer_name: name === 'there' ? (c.name || null) : name,
              customer_phone: phone,
              issued_at: new Date().toISOString(),
              valid_from: valid_from || null,
              expires_at,
              campaign,
              issued_by: user.email,
              issued_by_name: `WhatsApp campaign (${campaign})`,
            });
          }
          await ghl(key, 'PUT', `/contacts/${c.contactId}`, {
            customFields: [{ id: codeField, field_value: code }, { id: nameField, field_value: name }],
          });
          await ghl(key, 'POST', `/contacts/${c.contactId}/tags`, { tags: [tag] });
          results.push({ contactId: c.contactId, phone, name, code, ok: true });
        } catch (e) {
          results.push({ contactId: c.contactId, ok: false, error: e.message });
        }
        await sleep(120);
      }
      return Response.json({ success: true, done: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok), sample: results.slice(0, 2), nextStartAfter, finished: body.action === 'assign_page' ? !nextStartAfter : undefined });
    }

    return Response.json({ error: 'action must be setup or assign' }, { status: 400 });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
