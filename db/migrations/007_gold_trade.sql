\set ON_ERROR_STOP on
BEGIN;

ALTER TABLE pricing.branch_membership
    ADD COLUMN can_buy_gold boolean NOT NULL DEFAULT false,
    ADD COLUMN can_exchange_gold boolean NOT NULL DEFAULT false,
    ADD COLUMN can_manage_gold boolean NOT NULL DEFAULT false;

ALTER TABLE sales.sale ADD COLUMN is_exchange boolean NOT NULL DEFAULT false;
ALTER POLICY sale_member_write ON sales.sale
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
        AND actor_subject = current_setting('pricing.auth_subject', true)
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = sale.branch_id AND m.can_create_sale
                    AND (NOT sale.is_exchange OR m.can_exchange_gold))
        AND (customer_id IS NULL OR EXISTS (SELECT FROM accounts.party p
             WHERE (p.branch_id, p.id) = (sale.branch_id, sale.customer_id) AND p.kind = 'customer')));

ALTER POLICY refund_member_write ON sales.refund
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
        AND actor_subject = current_setting('pricing.auth_subject', true)
        AND EXISTS (SELECT FROM pricing.branch_membership m JOIN sales.sale s ON s.branch_id = m.branch_id
                    WHERE (s.branch_id, s.id) = (refund.branch_id, refund.sale_id) AND m.can_return_sale
                    AND (NOT s.is_exchange OR m.can_manage_gold)));

CREATE SCHEMA gold;

-- Each weighed lot has one intake and at most one physical exit.
CREATE TABLE gold.receipt (
    branch_id bigint NOT NULL,
    id uuid NOT NULL,
    request_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    sale_id uuid,
    physical_grams numeric(12,3) NOT NULL CHECK (physical_grams > 0 AND physical_grams <= 999999999.999),
    metal_grams numeric(12,3) NOT NULL CHECK (metal_grams > 0 AND metal_grams <= physical_grams),
    fineness smallint NOT NULL CHECK (fineness BETWEEN 1 AND 1000),
    fine_grams numeric(15,6) GENERATED ALWAYS AS (metal_grams * fineness / 1000) STORED,
    price_per_fine_gram numeric(14,2) NOT NULL CHECK (price_per_fine_gram > 0 AND price_per_fine_gram <= 999999999999.99),
    agreed_amount numeric(14,2) NOT NULL CHECK (agreed_amount > 0 AND agreed_amount <= 999999999999.99),
    settlement text NOT NULL CHECK (settlement IN ('cash', 'account', 'none')),
    cash_delta numeric(14,2) NOT NULL CHECK (abs(cash_delta) <= 999999999999.99),
    cash_movement_id uuid,
    actor_subject text NOT NULL CHECK (btrim(actor_subject) <> ''),
    occurred_at timestamptz NOT NULL CHECK (isfinite(occurred_at)),
    PRIMARY KEY (branch_id, id),
    UNIQUE (branch_id, request_id),
    UNIQUE (branch_id, id, fine_grams),
    CHECK (sale_id IS NULL OR sale_id = id),
    CHECK ((sale_id IS NULL AND settlement = 'cash' AND cash_delta = -agreed_amount)
        OR (sale_id IS NOT NULL AND ((settlement = 'cash' AND cash_delta <> 0) OR (settlement <> 'cash' AND cash_delta = 0)))),
    CHECK (cash_movement_id IS NOT DISTINCT FROM (CASE WHEN cash_delta <> 0 THEN id END)),
    FOREIGN KEY (branch_id, customer_id) REFERENCES accounts.party (branch_id, id),
    FOREIGN KEY (branch_id, sale_id, customer_id) REFERENCES sales.sale (branch_id, id, customer_id),
    FOREIGN KEY (branch_id, cash_movement_id) REFERENCES cash.movement (branch_id, id) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE gold.movement (
    branch_id bigint NOT NULL,
    id uuid NOT NULL,
    receipt_id uuid NOT NULL,
    request_id uuid,
    kind text NOT NULL CHECK (kind IN ('received', 'withdrawn', 'reversed')),
    fine_grams numeric(15,6) NOT NULL,
    reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 240),
    refund_id uuid,
    due_reversed numeric(14,2) CHECK (due_reversed BETWEEN 0 AND 999999999999.99),
    cash_delta numeric(14,2) CHECK (abs(cash_delta) <= 999999999999.99),
    cash_movement_id uuid,
    actor_subject text NOT NULL CHECK (btrim(actor_subject) <> ''),
    occurred_at timestamptz NOT NULL CHECK (isfinite(occurred_at)),
    PRIMARY KEY (branch_id, id),
    UNIQUE (branch_id, request_id),
    CHECK ((kind = 'received' AND id = receipt_id AND request_id IS NULL AND refund_id IS NULL
            AND cash_delta IS NULL AND due_reversed IS NULL)
        OR (kind = 'withdrawn' AND id <> receipt_id AND request_id IS NOT NULL AND refund_id IS NULL
            AND cash_delta IS NULL AND due_reversed IS NULL)
        OR (kind = 'reversed' AND id <> receipt_id AND request_id IS NOT NULL AND refund_id IS NOT NULL AND refund_id = id
            AND cash_delta IS NOT NULL AND due_reversed IS NOT NULL)),
    CHECK (cash_movement_id IS NOT DISTINCT FROM (CASE WHEN cash_delta <> 0 THEN id END)),
    FOREIGN KEY (branch_id, receipt_id, fine_grams) REFERENCES gold.receipt (branch_id, id, fine_grams),
    FOREIGN KEY (branch_id, refund_id, receipt_id) REFERENCES sales.refund (branch_id, id, sale_id),
    FOREIGN KEY (branch_id, cash_movement_id) REFERENCES cash.movement (branch_id, id) DEFERRABLE INITIALLY DEFERRED
);

ALTER TABLE gold.receipt ADD FOREIGN KEY (branch_id, id)
    REFERENCES gold.movement (branch_id, id) DEFERRABLE INITIALLY DEFERRED;

CREATE UNIQUE INDEX gold_one_exit ON gold.movement (branch_id, receipt_id) WHERE kind <> 'received';
CREATE INDEX gold_movement_order ON gold.movement (branch_id, occurred_at, id);

GRANT USAGE ON SCHEMA gold TO bilsoft_app;
GRANT SELECT, INSERT ON gold.receipt, gold.movement TO bilsoft_app;
ALTER TABLE gold.receipt ENABLE ROW LEVEL SECURITY;
ALTER TABLE gold.movement ENABLE ROW LEVEL SECURITY;

CREATE POLICY gold_receipt_read ON gold.receipt FOR SELECT TO bilsoft_app
    USING (branch_id::text = current_setting('pricing.branch_id', true)
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = receipt.branch_id));
CREATE POLICY gold_movement_read ON gold.movement FOR SELECT TO bilsoft_app
    USING (branch_id::text = current_setting('pricing.branch_id', true)
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = movement.branch_id));

CREATE POLICY gold_receipt_write ON gold.receipt FOR INSERT TO bilsoft_app
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
        AND actor_subject = current_setting('pricing.auth_subject', true)
        AND EXISTS (SELECT FROM accounts.party p WHERE (p.branch_id, p.id) = (receipt.branch_id, receipt.customer_id)
                    AND p.kind = 'customer')
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = receipt.branch_id
                    AND CASE WHEN receipt.sale_id IS NULL THEN m.can_buy_gold ELSE m.can_exchange_gold AND m.can_create_sale END));
CREATE POLICY gold_movement_write ON gold.movement FOR INSERT TO bilsoft_app
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
        AND actor_subject = current_setting('pricing.auth_subject', true)
        AND EXISTS (SELECT FROM gold.receipt r JOIN pricing.branch_membership m ON m.branch_id = r.branch_id
                    WHERE (r.branch_id, r.id) = (movement.branch_id, movement.receipt_id)
                    AND CASE movement.kind
                        WHEN 'received' THEN CASE WHEN r.sale_id IS NULL THEN m.can_buy_gold ELSE m.can_exchange_gold AND m.can_create_sale END
                        WHEN 'withdrawn' THEN m.can_manage_gold
                        WHEN 'reversed' THEN m.can_manage_gold AND m.can_return_sale AND r.sale_id IS NOT NULL
                    END));

ALTER TABLE cash.movement DROP CONSTRAINT movement_kind_check,
    ADD CHECK (kind IN ('cash_in', 'cash_out', 'expense', 'card_in', 'sale_cash', 'sale_card', 'refund_cash', 'refund_card',
                       'purchase_cash', 'supplier_payment', 'customer_collection', 'gold_purchase',
                       'exchange_cash_in', 'exchange_cash_out', 'exchange_reverse_in', 'exchange_reverse_out'));

ALTER POLICY cash_movement_write ON cash.movement
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
        AND actor_subject = current_setting('pricing.auth_subject', true)
        AND EXISTS (SELECT FROM cash.register_day d WHERE (d.branch_id, d.id) = (movement.branch_id, movement.day_id)
                    AND d.closed_at IS NULL)
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = movement.branch_id
                    AND CASE
                        WHEN movement.kind IN ('sale_cash', 'sale_card') THEN m.can_create_sale
                        WHEN movement.kind IN ('refund_cash', 'refund_card') THEN m.can_return_sale
                        WHEN movement.kind = 'purchase_cash' THEN m.can_manage_purchases AND m.can_receive_stock
                        WHEN movement.kind = 'supplier_payment' THEN m.can_manage_purchases
                        WHEN movement.kind = 'customer_collection' THEN m.can_collect_receivables
                        WHEN movement.kind = 'gold_purchase' THEN m.can_buy_gold
                        WHEN movement.kind IN ('exchange_cash_in', 'exchange_cash_out') THEN m.can_exchange_gold AND m.can_create_sale
                        WHEN movement.kind IN ('exchange_reverse_in', 'exchange_reverse_out') THEN m.can_manage_gold AND m.can_return_sale
                        ELSE m.can_write_cash_movement
                    END));

COMMIT;
