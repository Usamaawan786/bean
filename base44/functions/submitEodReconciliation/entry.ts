import { createClientFromRequest } from 'npm:@base44/sdk@0.8.40';
import { roundQty } from "../../shared/stockLedger.ts";
import { isManagerPin, isManagerPinConfigured } from "../../shared/managerPin.ts";

// Locks & submits the nightly EOD reconciliation.
//  - Writes Manual_Audit_Adjustment ledger entries for every non-zero variance
//    (this also rolls today's actual closing into tomorrow's opening stock).
//    Corrections are idempotent per audit date and item: the amount already
//    booked for that day is read back first, so a retry only finishes what is
//    missing and a re-post only applies the difference.
//  - Persists an immutable EodReconciliation sheet (status = Locked).
//  - If a sheet for the day is already Locked, a Manager PIN override is required
//    to re-submit; otherwise editing is blocked.
//  - Stock is moved in two batched calls (ledger rows, then balances) instead of
//    one round trip per item, which used to exhaust the per-minute write limits
//    partway through the sheet and leave it half applied.

export default async function(req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user || !['admin', 'manager', 'super_admin'].includes(user.role)) {
      return Response.json({ error: 'Forbidden' }, { status: 403 });
    }
    const { date, lines, notes, manager_pin } = await req.json();
    if (!date || !Array.isArray(lines) || lines.length === 0) {
      return Response.json({ error: 'date and lines[] are required' }, { status: 400 });
    }

    // Manager PINs are stored as secrets so they never appear in source code.
    const sheets = await base44.asServiceRole.entities.EodReconciliation.list("-audit_date", 50);
    const existing = sheets.find(s => s.audit_date === date);
    if (existing && existing.status === 'Locked') {
      if (!isManagerPinConfigured()) {
        return Response.json({ error: 'MANAGER_PIN not configured' }, { status: 500 });
      }
      if (!isManagerPin(manager_pin)) {
        return Response.json({ error: 'Sheet is locked. Manager PIN override required to re-submit.' }, { status: 403 });
      }
    }

    const auditNote = `EOD reconciliation ${date} — variance adjustment`;

    // What this audit day has already corrected, in one read. Matching on the
    // note keeps older adjustments (written before this fix) counted too.
    const appliedRows = await base44.asServiceRole.entities.InventoryTransaction.filter({
      transaction_type: 'Manual_Audit_Adjustment',
      notes: { $regex: `EOD reconciliation ${date}` }
    });
    const appliedByItem = {};
    for (const r of appliedRows) {
      appliedByItem[r.inventory_item_id] = roundQty((appliedByItem[r.inventory_item_id] || 0) + (r.qty_change_base_unit || 0));
    }

    let totalLoss = 0;
    let surplusAmount = 0;
    let shortageAmount = 0;

    // Outstanding correction per item = this sheet's variance minus what is
    // already booked for the day. Zero means the retry has nothing left to do.
    const corrections = new Map();
    for (const l of lines) {
      totalLoss += l.financial_loss_value || 0;
      const amt = Math.abs(l.variance || 0) * (l.unit_cost || 0);
      if ((l.variance || 0) > 0) surplusAmount += amt;
      else if ((l.variance || 0) < 0) shortageAmount += amt;

      const itemId = l.inventory_item_id;
      if (!itemId) continue;
      const pending = corrections.get(itemId);
      const already = roundQty((appliedByItem[itemId] || 0) + (pending?.delta || 0));
      const delta = roundQty(roundQty(l.variance || 0) - already);
      if (Math.abs(delta) > 0.0001) {
        corrections.set(itemId, { delta: roundQty((pending?.delta || 0) + delta), unit_cost: l.unit_cost || 0 });
      }
    }
    totalLoss = Math.round(totalLoss * 100) / 100;

    if (corrections.size > 0) {
      const items = await base44.asServiceRole.entities.InventoryItem.list('-name', 3000);
      const itemById = new Map(items.map(i => [i.id, i]));
      const missing = [...corrections.keys()].filter(id => !itemById.has(id));
      if (missing.length > 0) {
        throw new Error('Inventory item no longer exists: ' + missing.join(', '));
      }

      const entries = [];
      const stockUpdates = [];
      for (const [itemId, c] of corrections) {
        const item = itemById.get(itemId);
        const after = roundQty((item.current_stock_base_qty || 0) + c.delta);
        entries.push({
          inventory_item_id: itemId,
          transaction_type: 'Manual_Audit_Adjustment',
          qty_change_base_unit: c.delta,
          unit_cost_at_time: item.moving_average_cost || item.cost_per_base_unit || 0,
          created_by: user.email,
          is_negative_flag: after < 0,
          notes: auditNote
        });
        stockUpdates.push({ id: itemId, current_stock_base_qty: after, is_negative_flag: after < 0 });
      }

      // Ledger rows first: they are what tells a retry the work is done. If the
      // balance write then fails, the rows are removed so the retry applies them
      // again rather than leaving stock uncorrected.
      const createdIds = [];
      for (let i = 0; i < entries.length; i += 500) {
        const batch = await base44.asServiceRole.entities.InventoryTransaction.bulkCreate(entries.slice(i, i + 500));
        for (const r of batch || []) if (r && r.id) createdIds.push(r.id);
      }
      try {
        for (let i = 0; i < stockUpdates.length; i += 500) {
          await base44.asServiceRole.entities.InventoryItem.bulkUpdate(stockUpdates.slice(i, i + 500));
        }
      } catch (e) {
        if (createdIds.length > 0) {
          await base44.asServiceRole.entities.InventoryTransaction.deleteMany({ id: { $in: createdIds } });
        }
        throw e;
      }
    }

    const payload = {
      audit_date: date,
      status: 'Locked',
      lines,
      surplus_amount: Math.round(surplusAmount * 100) / 100,
      shortage_amount: Math.round(shortageAmount * 100) / 100,
      total_financial_loss: totalLoss,
      locked_by: user.email,
      locked_at: new Date().toISOString(),
      notes: notes || ''
    };

    let sheetId;
    if (existing) {
      await base44.asServiceRole.entities.EodReconciliation.update(existing.id, payload);
      sheetId = existing.id;
    } else {
      const rec = await base44.asServiceRole.entities.EodReconciliation.create(payload);
      sheetId = rec.id;
    }

    return Response.json({ success: true, sheet_id: sheetId, total_financial_loss: totalLoss });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}