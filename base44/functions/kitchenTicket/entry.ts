import { createClientFromRequest } from 'npm:@base44/sdk@0.8.31';

// Server-side KDS ticket handling for open tickets. All time decisions use the
// server clock, because the POS and KDS devices' clocks have been ~13h off.
//
// A KitchenOrder is "live" on the KDS only while it has had activity in the last
// 6 hours (same window the KDS uses). An older order is no longer on any screen,
// so the kitchen treats it as finished — it must never come back.
//
// action "settle"  — the open ticket was paid. Link the bill. If the order is no
//                    longer live, close it as completed so the bill update can't
//                    wake it back up on the KDS.
// action "refresh" — new items are about to be appended to the ticket. If the
//                    order is no longer live, mark its old unfinished items done
//                    first, so only the newly added items show as pending.

const ACTIVE_WINDOW_MS = 6 * 60 * 60 * 1000;

// Server timestamps come without a timezone and are UTC.
function parseServerDate(d: unknown): number {
  if (!d) return NaN;
  let s = String(d);
  s = s.replace(/(\.\d{3})\d+/, '$1');
  const hasTz = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(s);
  return new Date(hasTz ? s : s + 'Z').getTime();
}

function lastServerActivity(o: any): number | null {
  const t = [o?.updated_date, o?.created_date].map(parseServerDate).filter((n) => !Number.isNaN(n));
  return t.length ? Math.max(...t) : null;
}

function isStale(o: any): boolean {
  const t = lastServerActivity(o);
  if (t === null) return false;
  return Date.now() - t > ACTIVE_WINDOW_MS;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (!['admin', 'super_admin', 'manager', 'cashier'].includes(user.role)) {
      return Response.json({ error: 'Forbidden' }, { status: 403 });
    }

    const { action, kitchen_order_id, bill_number, payment_method, customer_name } = await req.json();
    if (!kitchen_order_id || !['settle', 'refresh'].includes(action)) {
      return Response.json({ error: 'action (settle|refresh) and kitchen_order_id are required' }, { status: 400 });
    }

    const KO = base44.asServiceRole.entities.KitchenOrder;
    const found = await KO.filter({ id: kitchen_order_id });
    const order = found?.[0];
    if (!order) return Response.json({ error: 'Kitchen order not found' }, { status: 404 });

    const stale = isStale(order);
    const nowIso = new Date().toISOString();
    const items = Array.isArray(order.items) ? order.items : [];
    const hasKitchen = items.some((i: any) => i.station === 'kitchen');
    const hasBar = items.some((i: any) => i.station === 'bar');

    if (action === 'settle') {
      const patch: Record<string, unknown> = {};
      if (bill_number) patch.bill_number = bill_number;
      if (payment_method) patch.payment_method = payment_method;
      if (customer_name) patch.customer_name = customer_name;
      if (stale && !['completed', 'cancelled'].includes(order.overall_status)) {
        // Not on any KDS screen any more: close it so it can never resurface.
        patch.overall_status = 'completed';
        patch.completed_at = nowIso;
      }
      if (Object.keys(patch).length === 0) return Response.json({ success: true, stale, closed: false, order });
      await KO.update(order.id, patch);
      return Response.json({ success: true, stale, closed: patch.overall_status === 'completed', order: { ...order, ...patch } });
    }

    // action === 'refresh'
    const unfinished = items.filter((i: any) => i.status !== 'done').length;
    if (stale && unfinished > 0) {
      const doneItems = items.map((i: any) => (i.status === 'done' ? i : { ...i, status: 'done' }));
      const patch = {
        items: doneItems,
        kitchen_status: hasKitchen ? 'done' : 'not_applicable',
        bar_status: hasBar ? 'done' : 'not_applicable',
        overall_status: 'ready',
        ready_at: order.ready_at || nowIso,
      };
      await KO.update(order.id, patch);
      return Response.json({ success: true, stale, closed_items: unfinished, order: { ...order, ...patch } });
    }
    return Response.json({ success: true, stale, closed_items: 0, order });
  } catch (error) {
    return Response.json({ error: (error as Error)?.message || 'Unknown error' }, { status: 500 });
  }
});
