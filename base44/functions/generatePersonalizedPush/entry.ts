import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

/**
 * Personalized Push Engine v2 — rewards-driven (Starbucks Stars / Luckin style).
 *
 * Only targets customers we can actually reach: signed-in app users with an
 * active device token, excluding staff, riders and test accounts.
 *
 * Every offer is real and verifiable at the counter:
 *   - reward_ready / points_gap use the customer's actual points balance and the
 *     live Reward catalog (redeemed through the normal Rewards flow);
 *   - winback_voucher gets a genuine single-use DiscountVoucher, issued only at
 *     send time (the {VOUCHER_CODE} placeholder is filled in by the admin page);
 *   - first_scan and habit_reminder carry no discount at all.
 *
 * Tactic priority (one push per customer):
 *   1. reward_ready     — balance covers a reward → "your free X is waiting"
 *   2. points_gap       — 70–99 points → "N points to a free X"
 *   3. winback_voucher  — no visit for 15+ days → 15% voucher, 7 days
 *   4. first_scan       — never scanned a bill → "you already have N points"
 *   5. habit_reminder   — active customer → "your usual X?" at their usual daypart
 *
 * Guardrails: skips anyone sent a personalized push in the last FREQUENCY_DAYS,
 * anyone who scanned a bill in the last 12 hours, and expires stale approvals.
 *
 * Admin-only. Rule-based (no LLM cost).
 * NOTE: this runtime's SDK uses positional args — filter(query, sort, limit)
 * and list(sort, limit) — and returns plain arrays.
 */

const PKT = "Asia/Karachi";
const WINBACK_PCT = 15;          // voucher discount for lapsed customers
const WINBACK_VALID_DAYS = 7;
const WINBACK_AFTER_DAYS = 14;   // no visit for more than this many days
const FREQUENCY_DAYS = 4;        // min gap between personalized pushes per customer
const STALE_APPROVED_DAYS = 7;   // approved-but-unsent older than this are retired
const PKR_PER_POINT_DEFAULT = 100;
const STAFF_ROLES = ["admin", "super_admin", "manager", "cashier", "rider", "kitchen", "barista", "staff"];

const pktHour = (iso) => {
  if (!iso) return -1;
  try {
    return Number(new Intl.DateTimeFormat("en-GB", { timeZone: PKT, hour: "2-digit", hour12: false }).format(new Date(iso)));
  } catch { return -1; }
};

const daypartFromHour = (h) => {
  if (h >= 5 && h < 12) return "morning";
  if (h >= 12 && h < 17) return "afternoon";
  return "evening"; // 17:00–05:00 incl. late night (open till 2am)
};

const norm = (s) => (s || "").toLowerCase().replace(/\(.*?\)/g, "").replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();

// Match a sold product name to a reward in the catalog (e.g. "Spanish Latte Hot" → "Spanish Latte (Hot)")
const matchReward = (productName, rewards) => {
  if (!productName) return null;
  const p = norm(productName);
  const full = (productName || "").toLowerCase();
  const productTemp = /\bcold\b|iced/.test(full) ? "cold" : /\bhot\b/.test(full) ? "hot" : null;
  let best = null;
  for (const r of rewards) {
    const rn = norm(r.name);
    if (!rn) continue;
    // the product must BE the reward ("Spanish Latte Hot" ⊇ "spanish latte"), never a
    // shorter name inside a longer reward ("Latte" must not match "Spanish Latte")
    if (p === rn || p.startsWith(rn + " ") || p.endsWith(" " + rn)) {
      const variant = (r.name.match(/\((.*?)\)/) || [])[1]?.toLowerCase();
      // never swap hot for cold (or vice versa)
      if (productTemp && (variant === "hot" || variant === "cold") && variant !== productTemp) continue;
      const score = (variant && full.includes(variant) ? 2 : 1) + rn.length / 100;
      if (!best || score > best.score) best = { r, score };
    }
  }
  return best?.r || null;
};

// "Spanish Latte (Hot)" → "hot Spanish Latte"; other names unchanged
const pretty = (name) => {
  const m = (name || "").match(/^(.*?)\s*\((hot|cold)\)\s*$/i);
  return m ? `${m[2].toLowerCase()} ${m[1].trim()}` : (name || "");
};

// Line items that say nothing about taste — never used as a "favourite"
const NOT_A_FAVOURITE = /water|extra|add[ -]?on|shot|syrup|sauce|takeaway|packing|delivery|service|bag/i;

// Copy must make sense whenever the push is actually sent (drafts can sit in
// the queue for hours), so no "this afternoon" / "tonight" wording anywhere.
const HABIT_LINE = "We're open till 2am. Come say hi ☕";

// Emoji that fits the reward: drinks get a cup, food gets a gift
const rewardEmoji = (r) => /drink/i.test(r?.category || "") ? "☕" : "🎁";

// "fatii" → "Fatii", "MUHIB" → "Muhib"; leaves "KB", "SJ", "Dr. Haider" alone
const tidyName = (n) => {
  if (!n) return "";
  if (n.length > 2 && (n === n.toUpperCase() || n === n.toLowerCase())) {
    return n.toLowerCase().replace(/(^|[\s.])([a-z])/g, (_m, a, b) => a + b.toUpperCase());
  }
  return n.charAt(0).toUpperCase() + n.slice(1);
};

const normPhone = (p) => {
  const d = String(p || "").replace(/\D/g, "");
  if (d.startsWith("92") && d.length === 12) return "0" + d.slice(2);
  if (d.length === 10 && d.startsWith("3")) return "0" + d;
  return d;
};

const TACTIC_RANK = { reward_ready: 1, points_gap: 2, winback_voucher: 3, habit_reminder: 4, first_scan: 5 };

// Lock-screen friendly: titles ≤ 40 chars, otherwise fall back to the
// shorter version (no name). Bodies are written to stay under ~60 chars.
const TITLE_MAX = 40;

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user || (user.role !== "admin" && user.role !== "super_admin")) {
      return Response.json({ error: "Forbidden: admin access required" }, { status: 403 });
    }
    const sr = base44.asServiceRole.entities;
    const now = Date.now();

    // ── 1. Reachable audience: active device tokens with a known email ──────
    const tokenRecs = (await sr.DeviceToken.filter({ is_active: true }, "-updated_date", 20000)) || [];
    const reachable = new Set();
    for (const t of tokenRecs) {
      let em = (t.user_email || "").trim().toLowerCase();
      if (!em && t.created_by && t.created_by.includes("@") && !t.created_by.includes("service+")) {
        em = t.created_by.trim().toLowerCase();
      }
      if (em) reachable.add(em);
    }

    // Exclude staff, riders and internal/test accounts
    const staffUsers = (await sr.User.filter(
      { $or: [{ role: { $in: STAFF_ROLES } }, { is_rider: true }] }, "-created_date", 1000
    )) || [];
    const excluded = new Set(staffUsers.map(u => (u.email || "").toLowerCase()).filter(Boolean));
    for (const em of [...reachable]) {
      if (excluded.has(em) || em.endsWith("@base44.com") || em.includes("funnellancers")) reachable.delete(em);
    }

    // ── 2. Reward catalog + settings ────────────────────────────────────────
    // Never pitch a reward the kitchen can't make right now: drop any reward
    // whose menu item is marked unavailable.
    let unavailable = new Set();
    try {
      const menu = (await sr.MenuItem.list("-created_date", 2000)) || [];
      unavailable = new Set(menu.filter(m => m.is_available === false).map(m => norm(m.name) + "|" + (m.name || "").toLowerCase()));
    } catch (e) { console.log("MenuItem load error:", e.message); }
    const isUnavailable = (r) => [...unavailable].some(k => k.endsWith("|" + r.name.toLowerCase()));
    const rewards = ((await sr.Reward.filter({ is_active: true }, "points_required", 200)) || [])
      .filter(r => r.name && Number(r.points_required) > 0 && !isUnavailable(r))
      .sort((a, b) => a.points_required - b.points_required);
    if (rewards.length === 0) {
      return Response.json({ success: false, error: "No active rewards in the catalog" }, { status: 400 });
    }
    const cheapest = rewards[0];
    const defaultReward = rewards.find(r => /spanish latte \(hot\)/i.test(r.name)) || cheapest;
    let pkrPerPoint = PKR_PER_POINT_DEFAULT;
    try {
      const st = (await sr.RewardSettings.list("-updated_date", 1)) || [];
      if (st[0]?.pkr_per_point) pkrPerPoint = Number(st[0].pkr_per_point);
    } catch { /* default */ }

    // ── 3. Visit history from the Activity log (every bill scan) ────────────
    const acts = (await sr.Activity.filter(
      { action_type: { $in: ["points_earned", "reward_redeemed"] } }, "-created_date", 20000
    )) || [];
    const prof = {};
    const billToEmail = {};
    for (const a of acts) {
      const em = (a.user_email || "").toLowerCase();
      if (!em) continue;
      const p = prof[em] || (prof[em] = { visits: 0, spend: 0, last: 0, hours: [], items: {} });
      const ts = a.created_date ? new Date(a.created_date).getTime() : 0;
      if (ts > p.last) p.last = ts;
      if (a.action_type === "points_earned") {
        p.visits++;
        p.spend += Number(a.metadata?.amount_spent) || 0;
        const h = pktHour(a.created_date);
        if (h >= 0) p.hours.push(h);
        if (a.metadata?.bill_number) billToEmail[a.metadata.bill_number] = em;
      }
    }

    // Favourite item from the scanned bills' line items
    const bills = Object.keys(billToEmail);
    for (let i = 0; i < bills.length; i += 400) {
      const batch = bills.slice(i, i + 400);
      try {
        const sales = (await sr.StoreSale.filter({ bill_number: { $in: batch } }, "-created_date", 2000)) || [];
        for (const s of sales) {
          const em = billToEmail[s.bill_number];
          if (!em || !Array.isArray(s.items)) continue;
          for (const it of s.items) {
            if (!it?.product_name) continue;
            prof[em].items[it.product_name] = (prof[em].items[it.product_name] || 0) + (Number(it.quantity) || 1);
          }
        }
      } catch (e) { console.log("StoreSale batch error:", e.message); }
    }

    // ── 4. Customers (names, balances) ──────────────────────────────────────
    const customers = (await sr.Customer.list("-created_date", 20000)) || [];
    const custMap = {};
    for (const c of customers) if (c.user_email) custMap[c.user_email.toLowerCase()] = c;

    // ── 5. Frequency cap + stale approvals ──────────────────────────────────
    const existing = (await sr.PersonalizedPush.list("-created_date", 5000)) || [];
    const recentlySent = new Set(
      existing.filter(r => r.status === "sent" && r.sent_at && now - new Date(r.sent_at).getTime() < FREQUENCY_DAYS * 86400000)
        .map(r => (r.customer_email || "").toLowerCase())
    );
    const staleApproved = existing.filter(r =>
      r.status === "approved" &&
      now - new Date(r.generated_at || r.updated_date || r.created_date).getTime() > STALE_APPROVED_DAYS * 86400000
    );
    for (let i = 0; i < staleApproved.length; i += 100) {
      await sr.PersonalizedPush.bulkUpdate(staleApproved.slice(i, i + 100).map(r => ({ id: r.id, status: "skipped" })));
    }
    const staleIds = new Set(staleApproved.map(r => r.id));
    const approvedEmails = new Set(
      existing.filter(r => r.status === "approved" && !staleIds.has(r.id)).map(r => (r.customer_email || "").toLowerCase())
    );

    // ── 6. Audience: push for app users, WhatsApp for everyone else ────────
    // WhatsApp only for customers who can't get a push, have a valid Pakistani
    // mobile, and don't share that number with a push recipient.
    // Fake numbers (03333333333, 03141111111) and throwaway-email sign-ups are skipped.
    const isPkMobile = (ph) => /^03\d{9}$/.test(ph) && !/(\d)\1{6}/.test(ph);
    const DISPOSABLE = /@(sacieblo|fusioninbox|necub|lnovic|hacknapp|deltajohnsons|mailinator|tempmail|10minutemail|guerrillamail|yopmail|sharklasers)\./i;
    const pushPhones = new Set([...reachable].map(e => normPhone(custMap[e]?.phone)).filter(isPkMobile));
    const waCandidates = [];
    const waSeenPhones = new Set();
    let waNoPhone = 0;
    for (const c of customers) {
      const em = (c.user_email || "").toLowerCase();
      if (!em || reachable.has(em) || excluded.has(em) || em.endsWith("@base44.com") || em.includes("funnellancers") || DISPOSABLE.test(em)) continue;
      const ph = normPhone(c.phone);
      if (!isPkMobile(ph)) { waNoPhone++; continue; }
      if (pushPhones.has(ph)) continue;
      waCandidates.push(em);
    }
    const audience = [...[...reachable].map(e => ({ email: e, channel: "push" })), ...waCandidates.map(e => ({ email: e, channel: "whatsapp" }))];

    const out = [];
    const skippedReasons = { recently_sent: 0, already_approved: 0, visited_last_12h: 0, no_customer_record: 0, whatsapp_no_valid_phone: waNoPhone };
    for (const { email, channel } of audience) {
      if (recentlySent.has(email)) { skippedReasons.recently_sent++; continue; }
      if (approvedEmails.has(email)) { skippedReasons.already_approved++; continue; }
      const c = custMap[email];
      if (!c) { skippedReasons.no_customer_record++; continue; }
      const p = prof[email] || { visits: 0, spend: 0, last: 0, hours: [], items: {} };
      if (p.last && now - p.last < 12 * 3600000) { skippedReasons.visited_last_12h++; continue; }

      const displayName = (c.display_name && !/^\d+$/.test(c.display_name.trim())) ? c.display_name.trim() : "";
      // First name for the greeting: keep honorifics with the name ("Dr. Haider",
      // not "Dr."), and drop initials-only names ("Z") rather than greet them oddly.
      const parts = displayName.replace(/\./g, ". ").split(/\s+/).filter(Boolean);
      let first = parts[0] || "";
      if (/^(dr|mr|mrs|ms|miss|engr|prof|sir)\.?$/i.test(first)) first = parts[1] ? `${first.replace(/\.?$/, ".")} ${parts[1]}` : "";
      // Pakistani naming: "Muhammad Faateh" → Faateh, "Malik Abdullah" → Abdullah,
      // "Sardar Umer" → Umer; "Abdul Haseeb" / "Abu Bakar" stay whole.
      else if (/^(muhammad|muhammed|mohammad|mohammed|mohd|syed|syeda|sardar|malik|rana|raja|chaudhry|ch|hafiz|mian)\.?$/i.test(first) && parts[1]) first = parts[1];
      else if (/^(abdul|abd|abu|abdur|abdus)$/i.test(first) && parts[1]) first = `${first} ${parts[1]}`;
      if (first.replace(/[^a-z]/gi, "").length < 2 || /^\d/.test(first)) first = "";
      first = tidyName(first);
      const fit = (withName: string, withoutName: string) =>
        (first && withName.length <= TITLE_MAX) ? withName : withoutName;
      const hi = first || "there";
      let wa = "";                       // WhatsApp message text (channel = whatsapp)
      let template_params: string[] = []; // values for the approved WhatsApp template
      const bal = Math.max(0, Math.floor(Number(c.points_balance) || 0));
      const daysSince = p.last ? Math.floor((now - p.last) / 86400000) : null;

      // favourite item (any product) + favourite redeemable reward
      const ranked = Object.entries(p.items)
        .filter(([name]) => !NOT_A_FAVOURITE.test(name))
        .sort((a, b) => b[1] - a[1]);
      const favItem = ranked[0]?.[0] || "";
      // Only real menu highlights (items in the rewards catalog) are ever named
      // in a push — never water, sides or add-ons.
      let favReward = null, favRewardCount = 0;
      for (const [name, count] of ranked) {
        favReward = matchReward(name, rewards);
        if (favReward) { favRewardCount = count; break; }
      }

      // daypart
      let window = "any";
      if (p.hours.length) {
        const b = { morning: 0, afternoon: 0, evening: 0 };
        for (const h of p.hours) b[daypartFromHour(h)]++;
        window = Object.entries(b).sort((x, y) => y[1] - x[1])[0][0];
      }

      let segment: string;
      if (p.visits === 0) segment = "new";
      else if (daysSince !== null && daysSince > WINBACK_AFTER_DAYS) segment = "lapsed";
      else if (p.spend >= 15000 || p.visits >= 6) segment = "high_value";
      else segment = "regular";

      let tactic: string, title: string, body: string, offer_hook = "", urgency = "", deep_link = "/Rewards";
      let target_reward = "", voucher_pct: number | null = null;

      if (bal >= cheapest.points_required) {
        // 1. reward_ready
        tactic = "reward_ready";
        const affordable = rewards.filter(r => r.points_required <= bal);
        const pick = (favReward && favReward.points_required <= bal) ? favReward
          : (affordable.find(r => r.id === defaultReward.id) || affordable[affordable.length - 1]);
        target_reward = pick.name;
        const coffees = Math.floor(bal / cheapest.points_required);
        const em = rewardEmoji(pick);
        title = fit(`${first}, your free ${pretty(pick.name)} ${em}`, `Your free ${pretty(pick.name)} ${em}`);
        body = (coffees >= 2 && em === "☕")
          ? `${bal} points = ${coffees} free coffees. Redeem in the app 🎁`
          : coffees >= 2
            ? `${bal} points banked. Redeem in the app 🎁`
            : `It's waiting. Redeem your ${bal} points in the app 🎁`;
        offer_hook = `Free ${pick.name} (${pick.points_required} pts)`;
        template_params = [hi, String(bal), pretty(pick.name)];
        wa = `Hi ${hi}! You have ${bal} Bean points, enough for a free ${pretty(pick.name)} ${em}\nOpen the Bean app → Rewards → Redeem, and show the code at the counter.`;
      } else if (bal >= 70) {
        // 2. points_gap
        tactic = "points_gap";
        // Always the NEAREST reward, so "one visit does it" is true (avg bill ≈ 30 pts).
        // Their favourite is used only if it costs the same as the nearest one.
        const nearestCost = rewards.find(r => r.points_required > bal)?.points_required ?? cheapest.points_required;
        const pick = (favReward && favReward.points_required === nearestCost) ? favReward
          : (rewards.find(r => r.id === defaultReward.id && r.points_required === nearestCost)
             || rewards.find(r => r.points_required === nearestCost));
        const need = Math.max(1, pick.points_required - bal);
        target_reward = pick.name;
        const pts = `${need} ${need === 1 ? "point" : "points"}`;
        const ptsShort = `${need} ${need === 1 ? "pt" : "pts"}`;
        title = fit(`${first}, ${pts} to a free ${pretty(pick.name)}`, `${ptsShort} to a free ${pretty(pick.name)}`);
        body = `One visit does it. Scan your bill to collect ☕`;
        offer_hook = `${need} pts to free ${pick.name}`;
        template_params = [hi, String(need), pretty(pick.name)];
        wa = `Hi ${hi}! You're ${pts} away from a free ${pretty(pick.name)} ${rewardEmoji(pick)}\nOne visit does it: just scan the QR on your Bean bill within 3 hours.`;
        deep_link = "/Home";
      } else if (daysSince !== null && daysSince > WINBACK_AFTER_DAYS) {
        // 3. winback_voucher (real voucher issued at send time)
        tactic = "winback_voucher";
        voucher_pct = WINBACK_PCT;
        title = fit(`We miss you, ${first} 👀`, `We miss you 👀`);
        body = `${WINBACK_PCT}% off your next visit. Code {VOUCHER_CODE} (${WINBACK_VALID_DAYS} days)`;
        offer_hook = `${WINBACK_PCT}% voucher (issued on send)`;
        urgency = `Valid ${WINBACK_VALID_DAYS} days`;
        template_params = [hi, "{VOUCHER_CODE}"];
        wa = `Hi ${hi}, we miss you at Bean! 👀\nHere's ${WINBACK_PCT}% off your next visit with code {VOUCHER_CODE}, valid for ${WINBACK_VALID_DAYS} days. Just show it at the counter.`;
        deep_link = "/Home";
      } else if (p.visits === 0) {
        // 4. first_scan
        tactic = "first_scan";
        target_reward = defaultReward.name;
        title = bal > 0
          ? fit(`${first}, you have ${bal} free points 🎁`, `You have ${bal} free points 🎁`)
          : fit(`Start earning at Bean, ${first} 🎁`, `Start earning at Bean 🎁`);
        body = `Scan your next bill. ${defaultReward.points_required} points = a free coffee ☕`;
        template_params = [hi, String(bal)];
        wa = `Hi ${hi}! You have ${bal} free Bean points 🎁\nScan the QR on your next Bean bill to add more. ${defaultReward.points_required} points = a free coffee ☕`;
        deep_link = "/Home";
      } else {
        // 5. habit_reminder
        tactic = "habit_reminder";
        const item = favReward ? pretty(favReward.name) : "coffee";
        // "usual" only when they've actually ordered it more than once
        title = favRewardCount >= 2
          ? fit(`Your usual ${item}, ${first}?`, `Your usual ${item}?`)
          : fit(`Craving a ${item}, ${first}?`, `Craving a ${item}?`);
        body = HABIT_LINE;
        deep_link = "/Home";
        template_params = [hi, item];
        wa = `Hi ${hi}! Craving a ${item}? ☕\nWe're open till 2am at Bahria Phase 7. Come say hi!`;
      }
      if (channel === "whatsapp") body = wa;

      out.push({
        _phone: normPhone(c.phone),
        channel,
        phone: normPhone(c.phone) || null,
        template_params,
        customer_email: email,
        customer_name: displayName || email,
        segment, tactic,
        best_send_window: window,
        offer_hook, urgency,
        tier: c.tier || "Bronze",
        favorite_item: favItem,
        target_reward,
        points_balance: bal,
        voucher_pct,
        voucher_code: null,
        order_count: p.visits,
        total_spend: Math.round(p.spend),
        days_since_last: daysSince,
        streak_days: null,
        title, body, deep_link,
        status: "draft",
        generated_at: new Date(now).toISOString(),
      });
    }

    // One push per person: when two accounts share a phone number, keep only
    // the more valuable message (reward > gap > win-back > habit > first scan).
    let duplicatesSkipped = 0;
    const bestByPhone = new Map();
    for (const r of out) {
      if (!r._phone || r._phone.length < 10) continue;
      const cur = bestByPhone.get(r._phone);
      // a push always beats a WhatsApp for the same person
      const better = !cur || (r.channel === "push" && cur.channel !== "push") ||
        (r.channel === cur.channel && TACTIC_RANK[r.tactic] < TACTIC_RANK[cur.tactic]) ||
        (r.channel === cur.channel && TACTIC_RANK[r.tactic] === TACTIC_RANK[cur.tactic] && (r.points_balance || 0) > (cur.points_balance || 0));
      if (better) bestByPhone.set(r._phone, r);
    }
    const finalOut = out.filter(r => {
      if (!r._phone || r._phone.length < 10) return true;
      const keep = bestByPhone.get(r._phone) === r;
      if (!keep) duplicatesSkipped++;
      return keep;
    }).map(({ _phone, ...rest }) => rest);
    skippedReasons["same_phone_duplicate"] = duplicatesSkipped;
    out.length = 0;
    out.push(...finalOut);

    // ── 7. Replace the draft queue (drafts/skipped are regenerated) ─────────
    // Old drafts are retired as "skipped" in batches of 100 (per-record deletes
    // hit the 140/30s rate limit). Skipped records never show in the queue.
    const oldDrafts = existing.filter(r => r.status === "draft");
    for (let i = 0; i < oldDrafts.length; i += 100) {
      await sr.PersonalizedPush.bulkUpdate(oldDrafts.slice(i, i + 100).map(r => ({ id: r.id, status: "skipped" })));
    }
    for (let i = 0; i < out.length; i += 100) {
      await sr.PersonalizedPush.bulkCreate(out.slice(i, i + 100));
    }

    const byTactic = out.reduce((a, r) => (a[r.tactic] = (a[r.tactic] || 0) + 1, a), {});
    const bySegment = out.reduce((a, r) => (a[r.segment] = (a[r.segment] || 0) + 1, a), {});
    const byChannel = out.reduce((a, r) => {
      const k = r.channel; a[k] = a[k] || { total: 0 };
      a[k].total++; a[k][r.tactic] = (a[k][r.tactic] || 0) + 1; return a;
    }, {});
    return Response.json({
      success: true,
      generated: out.length,
      byChannel,
      reachable: reachable.size,
      staleApprovedRetired: staleApproved.length,
      skipped: skippedReasons,
      byTactic, bySegment,
    });
  } catch (error) {
    console.error("generatePersonalizedPush error:", error.message);
    return Response.json({ error: error.message, success: false }, { status: 500 });
  }
});
