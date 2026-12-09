\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION access_admin.manages_branch(branch bigint) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT EXISTS (SELECT FROM pricing.branch b WHERE b.id = branch AND access_admin.is_admin(b.business_id))
$$;
REVOKE ALL ON FUNCTION access_admin.manages_branch(bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION access_admin.manages_branch(bigint) TO bilsoft_app;

CREATE TABLE sales.pos_rule (
    branch_id bigint NOT NULL REFERENCES pricing.branch,
    id uuid NOT NULL,
    bank text NOT NULL CHECK (char_length(btrim(bank)) BETWEEN 1 AND 100),
    min_installments smallint NOT NULL CHECK (min_installments BETWEEN 1 AND 36),
    max_installments smallint NOT NULL CHECK (max_installments BETWEEN min_installments AND 36),
    revision integer NOT NULL CHECK (revision > 0),
    percent numeric(5,2) NOT NULL CHECK (percent BETWEEN 0 AND 100),
    actor_subject text NOT NULL,
    PRIMARY KEY (branch_id, id),
    UNIQUE (branch_id, bank, min_installments, max_installments, revision)
);

ALTER TABLE sales.sale ADD COLUMN payment_request text;
ALTER TABLE sales.sale DROP CONSTRAINT sale_cash_link,
    ADD CONSTRAINT sale_cash_link CHECK (cash_amount BETWEEN 0 AND 999999999999.99
        AND cash_movement_id IS NOT DISTINCT FROM (CASE WHEN cash_amount > 0 THEN id END)
        AND (customer_id IS NOT NULL OR cash_amount > 0 OR payment_request IS NOT NULL));
ALTER TABLE sales.refund ADD COLUMN card_movement_id uuid,
    ADD FOREIGN KEY (branch_id, card_movement_id) REFERENCES cash.movement (branch_id, id) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE sales.payment (
    branch_id bigint NOT NULL,
    id uuid NOT NULL,
    sale_id uuid NOT NULL,
    position int NOT NULL CHECK (position > 0),
    method text NOT NULL,
    unit text NOT NULL,
    quantity numeric(14,2) NOT NULL CHECK (quantity > 0 AND quantity <= 999999999999.99),
    amount_try numeric(14,2) NOT NULL CHECK (amount_try > 0 AND amount_try <= 999999999999.99),
    rate numeric(18,2),
    observed_at timestamptz,
    rate_source text,
    rule_id uuid,
    installments smallint,
    commission numeric(14,2),
    pos_result text,
    cash_movement_id uuid,
    actor_subject text NOT NULL,
    PRIMARY KEY (branch_id, id),
    UNIQUE (branch_id, sale_id, position),
    UNIQUE (branch_id, sale_id, id),
    FOREIGN KEY (branch_id, sale_id) REFERENCES sales.sale (branch_id, id),
    FOREIGN KEY (branch_id, rule_id) REFERENCES sales.pos_rule (branch_id, id),
    FOREIGN KEY (branch_id, cash_movement_id) REFERENCES cash.movement (branch_id, id),
    CHECK (
        (method = 'fx' AND unit IN ('USD', 'EUR') AND cash_movement_id IS NULL
            AND rate IS NOT NULL AND rate > 0 AND observed_at IS NOT NULL AND rate_source IS NOT NULL
            AND amount_try = round(quantity * rate, 2))
        OR (method IN ('cash', 'card') AND unit = 'TRY' AND quantity = amount_try AND cash_movement_id IS NOT NULL
            AND num_nonnulls(rate, observed_at, rate_source) = 0)
    ),
    CHECK (
        (method = 'card' AND rule_id IS NOT NULL AND installments IS NOT NULL AND installments BETWEEN 1 AND 36
            AND commission IS NOT NULL AND commission BETWEEN 0 AND amount_try AND pos_result IS NOT DISTINCT FROM 'approved')
        OR (method <> 'card' AND num_nonnulls(rule_id, installments, commission, pos_result) = 0)
    )
);

CREATE TABLE cash.fx_movement (
    branch_id bigint NOT NULL,
    id uuid NOT NULL,
    day_id uuid NOT NULL,
    request_id uuid,
    sale_id uuid,
    payment_id uuid,
    refund_id uuid,
    cash_movement_id uuid,
    kind text NOT NULL,
    unit text NOT NULL CHECK (unit IN ('USD', 'EUR')),
    quantity numeric(14,2) NOT NULL CHECK (quantity > 0 AND quantity <= 999999999999.99),
    amount_try numeric(14,2) NOT NULL CHECK (amount_try > 0 AND amount_try <= 999999999999.99),
    rate numeric(18,2) NOT NULL CHECK (rate > 0 AND amount_try = round(quantity * rate, 2)),
    observed_at timestamptz NOT NULL CHECK (isfinite(observed_at)),
    rate_source text NOT NULL,
    actor_subject text NOT NULL,
    occurred_at timestamptz NOT NULL,
    PRIMARY KEY (branch_id, id),
    UNIQUE (branch_id, request_id),
    UNIQUE (branch_id, payment_id, kind),
    FOREIGN KEY (branch_id, day_id) REFERENCES cash.register_day (branch_id, id),
    FOREIGN KEY (branch_id, sale_id, payment_id) REFERENCES sales.payment (branch_id, sale_id, id),
    FOREIGN KEY (branch_id, refund_id, sale_id) REFERENCES sales.refund (branch_id, id, sale_id),
    FOREIGN KEY (branch_id, cash_movement_id, day_id, amount_try) REFERENCES cash.movement (branch_id, id, day_id, amount),
    CHECK (
        (kind IN ('buy', 'sell') AND request_id IS NOT NULL AND cash_movement_id IS NOT DISTINCT FROM id
            AND num_nonnulls(sale_id, payment_id, refund_id) = 0)
        OR (kind IN ('sale', 'refund') AND sale_id IS NOT NULL AND payment_id IS NOT NULL
            AND request_id IS NULL AND cash_movement_id IS NULL
            AND ((kind = 'refund') = (refund_id IS NOT NULL)))
    )
);

CREATE INDEX fx_movements_by_unit ON cash.fx_movement (branch_id, unit);

ALTER TABLE gold.movement DROP CONSTRAINT movement_branch_id_receipt_id_fine_grams_fkey,
    ADD FOREIGN KEY (branch_id, receipt_id) REFERENCES gold.receipt (branch_id, id),
    DROP CONSTRAINT movement_kind_check,
    ADD CHECK (kind IN ('received', 'withdrawn', 'reversed', 'supplier_payment')),
    ADD CHECK (fine_grams > 0 AND fine_grams <= 999999999.999000);
-- Keep the existing receipt/refund links and permit recorded partial lot exits.
DO $$
DECLARE existing text;
BEGIN
    SELECT conname INTO STRICT existing FROM pg_constraint
    WHERE conrelid = 'gold.movement'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%kind = ''received''%';
    EXECUTE format('ALTER TABLE gold.movement DROP CONSTRAINT %I', existing);
END $$;

ALTER TABLE gold.movement ADD CONSTRAINT gold_movement_shape CHECK (
    (kind = 'received' AND id = receipt_id AND request_id IS NULL AND refund_id IS NULL
        AND cash_delta IS NULL AND due_reversed IS NULL)
    OR (kind IN ('withdrawn', 'supplier_payment') AND id <> receipt_id
        AND (request_id IS NOT NULL) = (kind = 'withdrawn') AND refund_id IS NULL
        AND cash_delta IS NULL AND due_reversed IS NULL)
    OR (kind = 'reversed' AND id <> receipt_id AND request_id IS NOT NULL AND refund_id IS NOT NULL AND refund_id = id
        AND cash_delta IS NOT NULL AND due_reversed IS NOT NULL)
);
DROP INDEX gold.gold_one_exit;
CREATE UNIQUE INDEX gold_one_exit ON gold.movement (branch_id, receipt_id) WHERE kind IN ('withdrawn', 'reversed');
CREATE INDEX gold_lot_movements ON gold.movement (branch_id, receipt_id);

ALTER TABLE accounts.entry ADD UNIQUE (branch_id, id, party_id);
CREATE TABLE accounts.fine_settlement (
    branch_id bigint NOT NULL,
    id uuid NOT NULL,
    request_id uuid NOT NULL,
    party_id uuid NOT NULL,
    source_id uuid NOT NULL,
    amount numeric(18,6) NOT NULL CHECK (amount > 0 AND amount <= 999999999999.999999),
    lot_id uuid,
    cash_movement_id uuid,
    gold_movement_id uuid,
    rate numeric(18,2),
    observed_at timestamptz,
    rate_source text,
    amount_try numeric(14,2),
    day_id uuid,
    actor_subject text NOT NULL,
    occurred_at timestamptz NOT NULL,
    PRIMARY KEY (branch_id, id),
    UNIQUE (branch_id, request_id),
    UNIQUE (branch_id, id, party_id),
    FOREIGN KEY (branch_id, source_id, party_id) REFERENCES accounts.entry (branch_id, id, party_id),
    FOREIGN KEY (branch_id, id) REFERENCES accounts.entry (branch_id, id) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (branch_id, cash_movement_id, day_id, amount_try) REFERENCES cash.movement (branch_id, id, day_id, amount),
    FOREIGN KEY (branch_id, gold_movement_id) REFERENCES gold.movement (branch_id, id),
    FOREIGN KEY (branch_id, lot_id) REFERENCES gold.receipt (branch_id, id),
    CHECK (
        (lot_id IS NULL AND gold_movement_id IS NULL AND cash_movement_id IS NOT DISTINCT FROM id
            AND num_nonnulls(rate, observed_at, rate_source, amount_try, day_id) = 5
            AND rate > 0 AND amount_try > 0 AND amount_try = round(amount * rate, 2))
        OR (lot_id IS NOT NULL AND gold_movement_id IS NOT DISTINCT FROM id
            AND num_nonnulls(cash_movement_id, rate, observed_at, rate_source, amount_try, day_id) = 0)
    )
);
CREATE INDEX fine_settlement_source ON accounts.fine_settlement (branch_id, source_id);
ALTER TABLE accounts.entry ADD COLUMN fine_settlement_id uuid,
    ADD FOREIGN KEY (branch_id, fine_settlement_id, party_id) REFERENCES accounts.fine_settlement (branch_id, id, party_id);
DO $$
DECLARE old_check text;
BEGIN
    SELECT conname INTO STRICT old_check FROM pg_constraint
    WHERE conrelid = 'accounts.entry'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%kind = ''opening''%num_nonnulls%';
    EXECUTE format('ALTER TABLE accounts.entry DROP CONSTRAINT %I', old_check);
    SELECT conname INTO STRICT old_check FROM pg_constraint
    WHERE conrelid = 'accounts.entry'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%kind = ''opening''%unit = ''TRY''%';
    EXECUTE format('ALTER TABLE accounts.entry DROP CONSTRAINT %I', old_check);
END $$;
ALTER TABLE accounts.entry ADD CONSTRAINT entry_source CHECK (
    (fine_settlement_id IS NULL AND (kind = 'opening' OR unit = 'TRY') AND (
        (purchase_return_id IS NULL AND (
        (kind = 'opening' AND num_nonnulls(purchase_id, sale_id, settlement_id, refund_id) = 0)
        OR (kind = 'purchase' AND is_debit AND purchase_id IS NOT NULL AND id = purchase_id
            AND num_nonnulls(sale_id, settlement_id, refund_id) = 0)
        OR (kind = 'sale' AND is_debit AND sale_id IS NOT NULL AND id = sale_id
            AND num_nonnulls(purchase_id, settlement_id, refund_id) = 0)
        OR (kind = 'settlement' AND NOT is_debit AND settlement_id IS NOT NULL AND id = settlement_id
            AND num_nonnulls(purchase_id, sale_id) = 1 AND refund_id IS NULL)
        OR (kind = 'refund' AND NOT is_debit AND sale_id IS NOT NULL AND refund_id IS NOT NULL AND id = refund_id
            AND num_nonnulls(purchase_id, settlement_id) = 0)
        ))
        OR (kind = 'supplier_return' AND NOT is_debit AND purchase_id IS NOT NULL
            AND purchase_return_id IS NOT NULL AND id = purchase_return_id
            AND num_nonnulls(sale_id, settlement_id, refund_id) = 0)
    ))
    OR (kind = 'fine_settlement' AND unit = 'FINE_GRAM' AND NOT is_debit AND fine_settlement_id IS NOT DISTINCT FROM id
        AND num_nonnulls(purchase_id, sale_id, settlement_id, refund_id, purchase_return_id) = 0)
);

GRANT SELECT, INSERT ON sales.pos_rule, sales.payment, cash.fx_movement, accounts.fine_settlement TO bilsoft_app;
ALTER TABLE sales.pos_rule ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.payment ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash.fx_movement ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounts.fine_settlement ENABLE ROW LEVEL SECURITY;

CREATE POLICY pos_rule_read ON sales.pos_rule FOR SELECT TO bilsoft_app
    USING (branch_id::text = current_setting('pricing.branch_id', true)
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = pos_rule.branch_id));
CREATE POLICY pos_rule_write ON sales.pos_rule FOR INSERT TO bilsoft_app
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
        AND actor_subject = current_setting('pricing.auth_subject', true) AND access_admin.manages_branch(branch_id));
CREATE POLICY payment_read ON sales.payment FOR SELECT TO bilsoft_app
    USING (branch_id::text = current_setting('pricing.branch_id', true)
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = payment.branch_id));
CREATE POLICY payment_write ON sales.payment FOR INSERT TO bilsoft_app
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
        AND actor_subject = current_setting('pricing.auth_subject', true)
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = payment.branch_id AND m.can_create_sale));
CREATE POLICY fx_read ON cash.fx_movement FOR SELECT TO bilsoft_app
    USING (branch_id::text = current_setting('pricing.branch_id', true)
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = fx_movement.branch_id));
CREATE POLICY fx_write ON cash.fx_movement FOR INSERT TO bilsoft_app
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
        AND actor_subject = current_setting('pricing.auth_subject', true)
        AND EXISTS (SELECT FROM cash.register_day d WHERE (d.branch_id, d.id) = (fx_movement.branch_id, fx_movement.day_id)
                    AND d.closed_at IS NULL)
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = fx_movement.branch_id
                    AND CASE kind WHEN 'sale' THEN m.can_create_sale WHEN 'refund' THEN m.can_return_sale
                        ELSE m.can_write_cash_movement END));
CREATE POLICY fine_read ON accounts.fine_settlement FOR SELECT TO bilsoft_app
    USING (branch_id::text = current_setting('pricing.branch_id', true)
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = fine_settlement.branch_id));
CREATE POLICY fine_write ON accounts.fine_settlement FOR INSERT TO bilsoft_app
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
        AND actor_subject = current_setting('pricing.auth_subject', true)
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = fine_settlement.branch_id
                    AND m.can_manage_purchases AND (fine_settlement.lot_id IS NULL OR m.can_manage_gold))
        AND EXISTS (SELECT FROM accounts.entry e JOIN accounts.party p ON (p.branch_id, p.id) = (e.branch_id, e.party_id)
                    WHERE (e.branch_id, e.id, e.party_id) = (fine_settlement.branch_id, source_id, fine_settlement.party_id)
                        AND p.kind = 'supplier' AND e.kind = 'opening' AND e.unit = 'FINE_GRAM' AND e.is_debit));
CREATE POLICY fine_entry_write ON accounts.entry FOR INSERT TO bilsoft_app
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
        AND actor_subject = current_setting('pricing.auth_subject', true) AND kind = 'fine_settlement'
        AND EXISTS (SELECT FROM accounts.fine_settlement f WHERE (f.branch_id, f.id) = (entry.branch_id, entry.id)
                    AND f.actor_subject = entry.actor_subject AND f.amount = entry.amount));
CREATE POLICY fine_gold_write ON gold.movement FOR INSERT TO bilsoft_app
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
        AND actor_subject = current_setting('pricing.auth_subject', true) AND kind = 'supplier_payment'
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = movement.branch_id
                    AND m.can_manage_purchases AND m.can_manage_gold));

ALTER TABLE cash.movement DROP CONSTRAINT movement_kind_check,
    ADD CHECK (kind IN ('cash_in', 'cash_out', 'expense', 'card_in', 'sale_cash', 'sale_card', 'refund_cash', 'refund_card',
                       'purchase_cash', 'supplier_payment', 'customer_collection', 'gold_purchase',
                       'exchange_cash_in', 'exchange_cash_out', 'exchange_reverse_in', 'exchange_reverse_out',
                       'fx_buy', 'fx_sell', 'fine_payment'));

CREATE POLICY fx_cash_write ON cash.movement FOR INSERT TO bilsoft_app
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
        AND actor_subject = current_setting('pricing.auth_subject', true)
        AND EXISTS (SELECT FROM cash.register_day d WHERE (d.branch_id, d.id) = (movement.branch_id, movement.day_id)
                    AND d.closed_at IS NULL)
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = movement.branch_id
                    AND ((movement.kind IN ('fx_buy', 'fx_sell') AND m.can_write_cash_movement)
                        OR (movement.kind = 'fine_payment' AND m.can_manage_purchases))));
-- Reserve the fine payment kind for supplier-payment permission even for ordinary cash writers.
CREATE POLICY fine_cash_permission ON cash.movement AS RESTRICTIVE FOR INSERT TO bilsoft_app
    WITH CHECK (kind <> 'fine_payment' OR EXISTS (SELECT FROM pricing.branch_membership m
        WHERE m.branch_id = movement.branch_id AND m.can_manage_purchases));

COMMIT;
