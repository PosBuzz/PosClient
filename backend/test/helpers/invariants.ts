import { PrismaClient } from '@prisma/client';

/**
 * The B3/B4 invariant net. Every check is plain SQL that never touches service code,
 * so a bug in a service cannot also hide itself here. Call `assertInvariants` in afterEach.
 */
export type Violation = { id: string; detail: string };

const q = <T>(db: PrismaClient, sql: string) => db.$queryRawUnsafe<T[]>(sql);
const cents = '0.011';

export async function findViolations(db: PrismaClient): Promise<Violation[]> {
  const out: Violation[] = [];
  const add = (id: string, rows: object[]) =>
    rows.forEach((row) => out.push({ id, detail: JSON.stringify(row) }));

  // INV-01 stock conservation: batch quantity equals the sum of its audit deltas
  add(
    'INV-01',
    await q(
      db,
      `SELECT b.id AS batch_id, b.quantity, COALESCE(SUM(a.quantity_delta),0)::int AS audited
       FROM inventory_batches b LEFT JOIN inventory_audit_logs a ON a.batch_id = b.id
       GROUP BY b.id HAVING b.quantity <> COALESCE(SUM(a.quantity_delta),0)`,
    ),
  );
  // INV-02 / INV-03 (INV-03 is PLAN's INV-17: 0 <= reserved_quantity <= quantity on every batch; the database CHECK
  // inventory_batches_reserved_within_quantity refuses new violations, this also proves nothing slipped through while it is NOT VALID)
  add(
    'INV-02',
    await q(
      db,
      `SELECT id AS batch_id, quantity FROM inventory_batches WHERE quantity < 0`,
    ),
  );
  add(
    'INV-03',
    await q(
      db,
      `SELECT id AS batch_id, quantity, reserved_quantity FROM inventory_batches
       WHERE reserved_quantity < 0 OR reserved_quantity > quantity`,
    ),
  );
  // INV-04 the latest audit row of each batch reports the current quantity
  add(
    'INV-04',
    await q(
      db,
      `SELECT b.id AS batch_id, b.quantity, l.quantity_after
       FROM inventory_batches b
       JOIN LATERAL (SELECT quantity_after FROM inventory_audit_logs
                     WHERE batch_id = b.id ORDER BY id DESC LIMIT 1) l ON true
       WHERE l.quantity_after <> b.quantity`,
    ),
  );
  // INV-05 sale arithmetic (quotations are not money movements but must still add up).
  // A return that cancels part of a due lowers the sale total by exactly that amount.
  add(
    'INV-05',
    await q(
      db,
      `SELECT s.id AS sale_id, s.total_amount, s.subtotal, s.discount_amount, s.tax_amount, s.shipping_cost FROM sales s
       WHERE ABS(s.total_amount + COALESCE((SELECT SUM(r.due_reduction) FROM returns r WHERE r.original_sale_id = s.id), 0)
                 - (s.subtotal - s.discount_amount + s.tax_amount + s.shipping_cost)) > ${cents}`,
    ),
  );
  // INV-06 sale discount equals its item discounts (sales that only carry a sale-level
  // promotion discount without per-item amounts are the legacy path and are exempt)
  add(
    'INV-06',
    await q(
      db,
      `SELECT s.id AS sale_id, s.discount_amount, i.items_discount
       FROM sales s JOIN (
         SELECT sale_id, SUM(average_discount_amount + special_discount_amount + promotion_discount_amount) AS items_discount,
                SUM(promotion_discount_amount) AS item_promo
         FROM sale_items GROUP BY sale_id) i ON i.sale_id = s.id
       WHERE ABS(s.discount_amount - i.items_discount) > ${cents}
         AND NOT (s.promotion_id IS NOT NULL AND i.item_promo = 0)`,
    ),
  );
  // INV-07 received amount equals recorded payments (sales, not quotations)
  add(
    'INV-07',
    await q(
      db,
      `SELECT s.id AS sale_id, s.received_amount, COALESCE(p.paid,0) AS payments
       FROM sales s LEFT JOIN (SELECT sale_id, SUM(amount) AS paid FROM sale_payments GROUP BY sale_id) p ON p.sale_id = s.id
       WHERE s.sale_type <> 'quotation' AND ABS(s.received_amount - COALESCE(p.paid,0)) > ${cents}`,
    ),
  );
  // INV-08 payment status agrees with the amounts
  add(
    'INV-08',
    await q(
      db,
      `SELECT id AS sale_id, payment_status, received_amount, total_amount FROM sales
       WHERE sale_type <> 'quotation' AND payment_status <> 'cancelled' AND NOT (
         (received_amount = 0 AND payment_status = 'due') OR
         (received_amount > 0 AND received_amount < total_amount - 0.005 AND payment_status = 'partial') OR
         (received_amount >= total_amount - 0.005 AND received_amount > 0 AND payment_status = 'paid'))`,
    ),
  );
  // INV-09 refunds never exceed what the sale was worth
  add(
    'INV-09',
    await q(
      db,
      `SELECT r.original_sale_id AS sale_id, SUM(r.total_refund) AS refunded, s.total_amount
       FROM returns r JOIN sales s ON s.id = r.original_sale_id
       GROUP BY r.original_sale_id, s.total_amount HAVING SUM(r.total_refund) > s.total_amount + ${cents}`,
    ),
  );
  // INV-10 returned quantity never exceeds sold quantity
  add(
    'INV-10',
    await q(
      db,
      `SELECT si.id AS sale_item_id, si.quantity, SUM(ri.quantity)::int AS returned
       FROM sale_items si JOIN return_items ri ON ri.sale_item_id = si.id
       GROUP BY si.id, si.quantity HAVING SUM(ri.quantity) > si.quantity`,
    ),
  );
  // INV-11 rewards ledger
  add(
    'INV-11',
    await q(
      db,
      `SELECT c.customer_id, c.total_points, l.balance_after
       FROM customer_rewards_points c
       JOIN LATERAL (SELECT balance_after FROM rewards_point_transactions
                     WHERE customer_id = c.customer_id ORDER BY id DESC LIMIT 1) l ON true
       WHERE l.balance_after <> c.total_points`,
    ),
  );
  add(
    'INV-11',
    await q(
      db,
      `SELECT id AS transaction_id, type, points, balance_before, balance_after
       FROM rewards_point_transactions WHERE balance_after <> balance_before + points`,
    ),
  );
  add(
    'INV-11',
    await q(
      db,
      `SELECT customer_id, total_points FROM customer_rewards_points WHERE total_points < 0`,
    ),
  );
  // INV-12 tenant consistency
  add(
    'INV-12',
    await q(
      db,
      `SELECT si.id AS sale_item_id FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       JOIN product_variants v ON v.id = si.variant_id JOIN products p ON p.id = v.product_id
       WHERE p.consumer_id <> s.consumer_id`,
    ),
  );
  add(
    'INV-12',
    await q(
      db,
      `SELECT a.id AS audit_id FROM inventory_audit_logs a
       JOIN inventory_batches b ON b.id = a.batch_id
       JOIN product_variants v ON v.id = b.variant_id JOIN products p ON p.id = v.product_id
       WHERE p.consumer_id <> a.consumer_id`,
    ),
  );
  add(
    'INV-12',
    await q(
      db,
      `SELECT ri.id AS return_item_id FROM return_items ri
       JOIN returns r ON r.id = ri.return_id
       JOIN inventory_batches b ON b.id = ri.batch_id
       JOIN product_variants v ON v.id = b.variant_id JOIN products p ON p.id = v.product_id
       WHERE p.consumer_id <> r.consumer_id`,
    ),
  );
  // INV-14 delivery-partner ledger: rows, orders and payouts agree on tenant and partner,
  // and the cash a partner collected is exactly what its order says
  add(
    'INV-14',
    await q(
      db,
      `SELECT t.id AS transaction_id FROM delivery_partner_transactions t
       JOIN delivery_partners p ON p.id = t.partner_id
       LEFT JOIN sales s ON s.id = t.sale_id
       LEFT JOIN delivery_partner_settlements st ON st.id = t.settlement_id
       WHERE p.consumer_id <> t.consumer_id
          OR (s.id IS NOT NULL AND s.consumer_id <> t.consumer_id)
          OR (st.id IS NOT NULL AND st.partner_id <> t.partner_id)`,
    ),
  );
  add(
    'INV-14',
    await q(
      db,
      `SELECT s.id AS sale_id FROM sales s
       JOIN delivery_partner_settlements st ON st.id = s.partner_settlement_id
       WHERE st.partner_id IS DISTINCT FROM s.delivery_partner_id OR st.voided_at IS NOT NULL`,
    ),
  );
  add(
    'INV-14',
    await q(
      db,
      `SELECT s.id AS sale_id, s.cod_amount, COALESCE(p.paid, 0) AS partner_paid FROM sales s
       LEFT JOIN (SELECT sale_id, SUM(amount) AS paid FROM sale_payments
                  WHERE payment_method = 'DELIVERY_PARTNER' GROUP BY sale_id) p ON p.sale_id = s.id
       WHERE (s.deleted_at IS NULL AND s.online_order_status = 'DELIVERED' AND s.delivery_partner_id IS NOT NULL
              AND ABS(s.cod_amount - COALESCE(p.paid, 0)) > ${cents})
          OR (NOT (s.deleted_at IS NULL AND s.online_order_status = 'DELIVERED' AND s.delivery_partner_id IS NOT NULL)
              AND COALESCE(p.paid, 0) <> 0)`,
    ),
  );
  // INV-20 an online order and a delivery-later sale each keep their own status and stock
  // hold, so no sale may be both (the database CHECK sales_not_online_and_delivery_later
  // refuses new ones; this also sees rows that predate it)
  add(
    'INV-20',
    await q(
      db,
      `SELECT id AS sale_id, consumer_id, online_order_status, delivery_status FROM sales
       WHERE is_online_order AND is_delivery_later`,
    ),
  );
  // INV-18 the units reserved on each batch are exactly those held by open orders: online orders whose stock_state is
  // HELD plus pending delivery-later sales (deleted sales hold nothing). A line without allocation rows falls back to its one batch.
  add(
    'INV-18',
    await q(
      db,
      `WITH holders AS (
         SELECT s.id FROM sales s
         WHERE s.deleted_at IS NULL AND s.sale_type <> 'quotation'
           AND (s.stock_state = 'HELD' OR (s.is_delivery_later AND s.delivery_status = 'PENDING'))
       ), legs AS (
         SELECT sib.batch_id, sib.quantity FROM holders h
           JOIN sale_items si ON si.sale_id = h.id JOIN sale_item_batches sib ON sib.sale_item_id = si.id
         UNION ALL
         SELECT si.batch_id, si.quantity FROM holders h JOIN sale_items si ON si.sale_id = h.id
         WHERE NOT EXISTS (SELECT 1 FROM sale_item_batches x WHERE x.sale_item_id = si.id)
       )
       SELECT b.id AS batch_id, b.reserved_quantity, COALESCE(SUM(l.quantity), 0)::int AS held_by_orders
       FROM inventory_batches b LEFT JOIN legs l ON l.batch_id = b.id
       GROUP BY b.id
       HAVING b.reserved_quantity <> COALESCE(SUM(l.quantity), 0)`,
    ),
  );
  // INV-18 (state) a hold-then-deduct order's stock sits where its status says: held through Ready, out from Out for
  // delivery, none when cancelled, returned, deleted or a Pending order whose hold expired
  add(
    'INV-18',
    await q(
      db,
      `SELECT id AS sale_id, online_order_status, stock_state, hold_expired_at IS NOT NULL AS hold_expired FROM sales
       WHERE stock_mode = 'HOLD_THEN_DEDUCT'
         AND stock_state::text <> CASE
           WHEN deleted_at IS NOT NULL THEN 'NONE'
           WHEN online_order_status IN ('OUT_FOR_DELIVERY', 'DELIVERED') THEN 'OUT'
           WHEN online_order_status IN ('CANCELLED', 'RETURNED') THEN 'NONE'
           WHEN hold_expired_at IS NOT NULL THEN 'NONE'
           ELSE 'HELD' END`,
    ),
  );
  // INV-21 an online order that still holds stock is on its shop's Online branch (orders that already went out may
  // stay on a branch the store has since been moved away from; orders from before D-089 are LEGACY_DEDUCTED)
  add(
    'INV-21',
    await q(
      db,
      `SELECT s.id AS sale_id, s.consumer_id, s.branch_id FROM sales s
       JOIN branches b ON b.id = s.branch_id
       WHERE s.stock_state = 'HELD' AND s.deleted_at IS NULL
         AND (NOT b.is_online OR b.consumer_id <> s.consumer_id)`,
    ),
  );
  // INV-22 an online order of the Online Store counts exactly while it is Confirmed or later: it then has
  // confirmed_at and one open spell starting there, and none otherwise (D-091). Nothing else has spells.
  add(
    'INV-22',
    await q(
      db,
      `SELECT s.id AS sale_id, s.online_order_status, s.confirmed_at, o.confirmed_at AS open_spell FROM sales s
       LEFT JOIN sale_revenue_periods o ON o.sale_id = s.id AND o.reversed_at IS NULL
       WHERE s.stock_mode = 'HOLD_THEN_DEDUCT' AND s.sale_type = 'sale'
         AND (s.confirmed_at IS DISTINCT FROM o.confirmed_at
           OR (o.id IS NOT NULL) IS DISTINCT FROM
              (s.online_order_status IN ('CONFIRMED', 'PROCESSING', 'READY', 'OUT_FOR_DELIVERY', 'DELIVERED')))`,
    ),
  );
  add(
    'INV-22',
    await q(
      db,
      `SELECT p.id AS period_id, p.sale_id FROM sale_revenue_periods p JOIN sales s ON s.id = p.sale_id
       WHERE s.stock_mode <> 'HOLD_THEN_DEDUCT' OR s.sale_type <> 'sale' OR s.consumer_id <> p.consumer_id
          OR EXISTS (SELECT 1 FROM sale_revenue_periods q WHERE q.sale_id = p.sale_id AND q.id < p.id
                     AND (q.reversed_at IS NULL OR q.reversed_at > p.confirmed_at))`,
    ),
  );
  // INV-24 the credit ledger explains every balance: balance = sum of ledger deltas, reserved = sum of reserved deltas,
  // and neither is negative (the database CHECKs refuse a negative one; this also proves the ledger agrees)
  add(
    'INV-24',
    await q(
      db,
      `SELECT b.consumer_id, b.channel, b.balance_poisha, b.reserved_poisha,
              COALESCE(SUM(l.delta_poisha), 0)::int AS ledger_balance,
              COALESCE(SUM(l.reserved_delta_poisha), 0)::int AS ledger_reserved
       FROM credit_balances b
       LEFT JOIN credit_ledger l ON l.consumer_id = b.consumer_id AND l.channel = b.channel
       GROUP BY b.id
       HAVING b.balance_poisha < 0 OR b.reserved_poisha < 0
          OR b.balance_poisha <> COALESCE(SUM(l.delta_poisha), 0)
          OR b.reserved_poisha <> COALESCE(SUM(l.reserved_delta_poisha), 0)`,
    ),
  );
  // INV-25 the credit held for unfinished messages (queued, sending, unknown) equals the shop's reserved amount
  add(
    'INV-25',
    await q(
      db,
      `SELECT b.consumer_id, b.reserved_poisha, COALESCE(m.held, 0)::int AS held_by_messages
       FROM credit_balances b
       LEFT JOIN (SELECT consumer_id, SUM(reserved_poisha) AS held FROM sms_messages
                  WHERE status IN ('QUEUED', 'SENDING', 'UNKNOWN') GROUP BY consumer_id) m
         ON m.consumer_id = b.consumer_id
       WHERE b.channel = 'SMS' AND b.reserved_poisha <> COALESCE(m.held, 0)`,
    ),
  );
  // INV-23 every permission held by a role is allowed by the shop's effective plan features: the permission is
  // in the plan (or comes from an add-on override), and the feature it needs (any one of them for an any-of permission) is on, where an unexpired override
  // beats the plan's own row (plan changes, feature changes and override expiry all strip roles)
  add(
    'INV-23',
    await q(
      db,
      `WITH eff AS (
         SELECT c.id AS consumer_id, f.feature_key
         FROM consumers c
         JOIN plan_features f ON f.plan_id = c.plan_id
         WHERE NOT EXISTS (
           SELECT 1 FROM consumer_feature_overrides o
           WHERE o.consumer_id = c.id AND o.feature_key = f.feature_key
             AND (o.expires_at IS NULL OR o.expires_at > now()))
         UNION
         SELECT o.consumer_id, o.feature_key FROM consumer_feature_overrides o
         WHERE o.enabled AND (o.expires_at IS NULL OR o.expires_at > now())
       )
       SELECT r.consumer_id, r.id AS role_id, p.action
       FROM role_permissions rp
       JOIN roles r ON r.id = rp.role_id
       JOIN consumers c ON c.id = r.consumer_id
       JOIN permissions p ON p.id = rp.permission_id
       WHERE NOT (
         (EXISTS (SELECT 1 FROM plan_permissions pp
                  WHERE pp.plan_id = c.plan_id AND pp.permission_id = p.id)
          OR (p.feature_key IS NOT NULL AND EXISTS (
                SELECT 1 FROM consumer_feature_overrides o
                WHERE o.consumer_id = c.id
                  AND o.feature_key = ANY (ARRAY[p.feature_key] || COALESCE(p.alt_feature_keys, ARRAY[]::text[]))
                  AND o.enabled AND (o.expires_at IS NULL OR o.expires_at > now()))))
         AND (p.feature_key IS NULL OR EXISTS (
                SELECT 1 FROM eff WHERE eff.consumer_id = c.id
                  AND eff.feature_key = ANY (ARRAY[p.feature_key] || COALESCE(p.alt_feature_keys, ARRAY[]::text[]))))
       )`,
    ),
  );
  // INV-30 online payments (D-096): the money recorded on an order through a gateway is exactly what its settled attempts
  // brought in. Attempts that were paid but could not be put on the order (failure_reason set) are not on the books.
  add(
    'INV-30',
    await q(
      db,
      `SELECT s.id AS sale_id, COALESCE(a.paid, 0) AS attempts, COALESCE(p.recorded, 0) AS recorded FROM sales s
       LEFT JOIN (SELECT sale_id, SUM(amount) AS paid FROM payment_attempts
                  WHERE status IN ('PAID', 'REFUNDED', 'PARTIAL_REFUNDED') AND failure_reason IS NULL GROUP BY sale_id) a ON a.sale_id = s.id
       LEFT JOIN (SELECT sale_id, SUM(amount) AS recorded FROM sale_payments
                  WHERE payment_method = 'ONLINE_GATEWAY' GROUP BY sale_id) p ON p.sale_id = s.id
       WHERE ABS(COALESCE(a.paid, 0) - COALESCE(p.recorded, 0)) > ${cents}`,
    ),
  );
  // INV-31 a payment attempt, its order and its refunds belong to one shop, no order is paid more than its total through
  // gateways, and refunds asked of a gateway (pending or done) never exceed the attempt
  add(
    'INV-31',
    await q(
      db,
      `SELECT a.id AS attempt_id FROM payment_attempts a JOIN sales s ON s.id = a.sale_id
       WHERE a.consumer_id <> s.consumer_id
       UNION ALL
       SELECT a.id FROM payment_attempts a JOIN payment_refunds r ON r.attempt_id = a.id
       WHERE r.consumer_id <> a.consumer_id
       UNION ALL
       SELECT a.id FROM payment_attempts a
       JOIN (SELECT attempt_id, SUM(amount) AS asked FROM payment_refunds WHERE status IN ('PENDING', 'DONE') GROUP BY attempt_id) r
         ON r.attempt_id = a.id WHERE r.asked > a.amount + ${cents}
       UNION ALL
       SELECT s.id::text FROM sales s JOIN sale_payments p ON p.sale_id = s.id AND p.payment_method = 'ONLINE_GATEWAY'
       GROUP BY s.id, s.total_amount HAVING SUM(p.amount) > s.total_amount + ${cents}`,
    ),
  );
  // INV-14W (PLAN 4.1 "INV-14"; the number is taken by the delivery-partner ledger above) no published product without a category
  add(
    'INV-14W',
    await q(
      db,
      `SELECT pw.consumer_id, pw.product_id FROM product_web pw
       JOIN products p ON p.id = pw.product_id
       WHERE pw.is_published AND p.category_id IS NULL`,
    ),
  );
  // INV-15 every store hostname is lowercase, well formed and unique even when case is ignored
  add(
    'INV-15',
    await q(
      db,
      `SELECT hostname FROM store_domains
       WHERE hostname <> lower(hostname) OR hostname !~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$'
       UNION ALL
       SELECT lower(hostname) FROM store_domains GROUP BY lower(hostname) HAVING COUNT(*) > 1`,
    ),
  );
  // INV-16 no row of an online-store table points at another shop's product, category, tag, sale, picture, user or version
  add(
    'INV-16',
    await q(
      db,
      `SELECT 'product_web.product' AS link, pw.id::text AS row_id FROM product_web pw
         JOIN products p ON p.id = pw.product_id WHERE p.consumer_id <> pw.consumer_id
       UNION ALL
       SELECT 'product_web.goes_well_with', pw.id::text AS row_id FROM product_web pw
         CROSS JOIN LATERAL unnest(pw.goes_well_with) AS g(product_id)
         JOIN products gp ON gp.id = g.product_id WHERE gp.consumer_id <> pw.consumer_id
       UNION ALL
       SELECT 'product_web_images.product', i.id::text AS row_id FROM product_web_images i
         JOIN products p ON p.id = i.product_id WHERE p.consumer_id <> i.consumer_id
       UNION ALL
       SELECT 'product_web_images.media', i.id::text AS row_id FROM product_web_images i
         JOIN store_media m ON m.id = i.media_id WHERE m.consumer_id <> i.consumer_id
       UNION ALL
       SELECT 'product_web_images.variant', i.id::text AS row_id FROM product_web_images i
         JOIN product_variants v ON v.id = i.variant_id
         JOIN products p ON p.id = v.product_id WHERE p.consumer_id <> i.consumer_id
       UNION ALL
       SELECT 'category_web.category', c.id::text AS row_id FROM category_web c
         JOIN categories x ON x.id = c.category_id WHERE x.consumer_id <> c.consumer_id
       UNION ALL
       SELECT 'category_web.cover', c.id::text AS row_id FROM category_web c
         JOIN store_media m ON m.id = c.cover_media_id WHERE m.consumer_id <> c.consumer_id
       UNION ALL
       SELECT 'tag_web.tag', t.id::text AS row_id FROM tag_web t
         JOIN tags x ON x.id = t.tag_id WHERE x.consumer_id <> t.consumer_id
       UNION ALL
       SELECT 'tag_web.cover', t.id::text AS row_id FROM tag_web t
         JOIN store_media m ON m.id = t.cover_media_id WHERE m.consumer_id <> t.consumer_id
       UNION ALL
       SELECT 'online_order_meta.sale', o.id::text AS row_id FROM online_order_meta o
         JOIN sales s ON s.id = o.sale_id WHERE s.consumer_id <> o.consumer_id
       UNION ALL
       SELECT 'stores.published_version', st.id::text AS row_id FROM stores st
         JOIN storefront_versions v ON v.id = st.published_version_id WHERE v.consumer_id <> st.consumer_id
       UNION ALL
       SELECT 'storefront_versions.author', v.id::text AS row_id FROM storefront_versions v
         JOIN users u ON u.id = v.created_by WHERE u.consumer_id <> v.consumer_id
       UNION ALL
       SELECT 'store_media.author', m.id::text AS row_id FROM store_media m
         JOIN users u ON u.id = m.created_by WHERE u.consumer_id <> m.consumer_id
       UNION ALL
       SELECT 'store_audit_logs.user', a.id::text AS row_id FROM store_audit_logs a
         JOIN users u ON u.id = a.user_id WHERE u.consumer_id <> a.consumer_id
       UNION ALL
       SELECT 'variant_web_prices.variant', w.variant_id::text AS row_id FROM variant_web_prices w
         JOIN product_variants v ON v.id = w.variant_id
         JOIN products p ON p.id = v.product_id WHERE p.consumer_id <> w.consumer_id`,
    ),
  );
  return out;
}

/** Hash of everything one tenant owns; INV-13 compares it before and after a test. */
export async function snapshotTenant(
  db: PrismaClient,
  consumerId: number,
): Promise<string> {
  const tables = await q<{ table_name: string }>(
    db,
    `SELECT table_name FROM information_schema.columns
     WHERE table_schema = 'public' AND column_name = 'consumer_id' ORDER BY table_name`,
  );
  const parts: string[] = [];
  for (const { table_name } of tables) {
    const rows = await q<{ h: string }>(
      db,
      `SELECT COALESCE(md5(string_agg(row_to_json(t)::text, '|' ORDER BY row_to_json(t)::text)), '') AS h
       FROM "${table_name}" t WHERE t.consumer_id = ${Number(consumerId)}`,
    );
    parts.push(`${table_name}:${rows[0].h}`);
  }
  // Children that carry no consumer_id of their own
  const children: [string, string][] = [
    [
      'inventory_batches',
      `SELECT b.* FROM inventory_batches b JOIN branches br ON br.id = b.branch_id WHERE br.consumer_id = ${Number(consumerId)}`,
    ],
    [
      'sale_items',
      `SELECT i.* FROM sale_items i JOIN sales s ON s.id = i.sale_id WHERE s.consumer_id = ${Number(consumerId)}`,
    ],
    [
      'return_items',
      `SELECT i.* FROM return_items i JOIN returns r ON r.id = i.return_id WHERE r.consumer_id = ${Number(consumerId)}`,
    ],
  ];
  for (const [name, sql] of children) {
    const rows = await q<{ h: string }>(
      db,
      `SELECT COALESCE(md5(string_agg(row_to_json(t)::text, '|' ORDER BY row_to_json(t)::text)), '') AS h FROM (${sql}) t`,
    );
    parts.push(`${name}:${rows[0].h}`);
  }
  return parts.join('\n');
}

export async function assertInvariants(
  db: PrismaClient,
  bystander?: { consumerId: number; before: string },
): Promise<void> {
  const violations = await findViolations(db);
  if (bystander) {
    const after = await snapshotTenant(db, bystander.consumerId);
    if (after !== bystander.before) {
      violations.push({
        id: 'INV-13',
        detail: `bystander tenant ${bystander.consumerId} changed:\n${bystander.before}\n--- after ---\n${after}`,
      });
    }
  }
  if (violations.length) {
    throw new Error(
      `Invariant violations:\n${violations.map((v) => `  ${v.id} ${v.detail}`).join('\n')}`,
    );
  }
}
