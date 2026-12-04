\set ON_ERROR_STOP on
BEGIN;

ALTER TABLE pricing.branch_membership
    ADD COLUMN can_manage_accounts boolean NOT NULL DEFAULT false,
    ADD COLUMN can_manage_purchases boolean NOT NULL DEFAULT false,
    ADD COLUMN can_collect_receivables boolean NOT NULL DEFAULT false;

CREATE SCHEMA accounts;

CREATE TABLE accounts.party (
    branch_id bigint NOT NULL REFERENCES pricing.branch,
    id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('customer', 'supplier')),
    name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
    actor_subject text NOT NULL CHECK (btrim(actor_subject) <> ''),
    PRIMARY KEY (branch_id, id)
);

-- Carry forward the original cash references and business days of 06 sales and returns.
ALTER TABLE sales.sale DROP CONSTRAINT sale_branch_id_id_fkey,
    ADD COLUMN customer_id uuid,
    ADD COLUMN cash_amount numeric(14,2),
    ADD COLUMN cash_movement_id uuid,
    ADD COLUMN day_id uuid,
    ADD COLUMN occurred_at timestamptz;

ALTER TABLE sales.refund DROP CONSTRAINT refund_branch_id_id_fkey,
    ADD COLUMN cash_amount numeric(14,2),
    ADD COLUMN cash_movement_id uuid,
    ADD COLUMN day_id uuid,
    ADD COLUMN occurred_at timestamptz;

UPDATE sales.sale s SET cash_amount = m.amount, cash_movement_id = m.id, day_id = m.day_id, occurred_at = m.occurred_at
FROM cash.movement m WHERE (m.branch_id, m.id) = (s.branch_id, s.id);
UPDATE sales.refund r SET cash_amount = m.amount, cash_movement_id = m.id, day_id = m.day_id, occurred_at = m.occurred_at
FROM cash.movement m WHERE (m.branch_id, m.id) = (r.branch_id, r.id);

ALTER TABLE cash.movement ADD UNIQUE (branch_id, id, day_id, amount);

ALTER TABLE sales.sale ALTER COLUMN cash_amount SET NOT NULL, ALTER COLUMN day_id SET NOT NULL,
    ALTER COLUMN occurred_at SET NOT NULL,
    ADD CONSTRAINT sale_cash_link CHECK (cash_amount >= 0 AND cash_amount <= 999999999999.99
        AND cash_movement_id IS NOT DISTINCT FROM (CASE WHEN cash_amount > 0 THEN id END)
        AND (customer_id IS NOT NULL OR cash_amount > 0)),
    ADD FOREIGN KEY (branch_id, customer_id) REFERENCES accounts.party (branch_id, id),
    ADD UNIQUE (branch_id, id, customer_id),
    ADD FOREIGN KEY (branch_id, day_id) REFERENCES cash.register_day (branch_id, id),
    ADD FOREIGN KEY (branch_id, cash_movement_id, day_id, cash_amount)
        REFERENCES cash.movement (branch_id, id, day_id, amount) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE sales.refund ALTER COLUMN cash_amount SET NOT NULL, ALTER COLUMN day_id SET NOT NULL,
    ALTER COLUMN occurred_at SET NOT NULL,
    ADD CONSTRAINT refund_cash_link CHECK (cash_amount >= 0 AND cash_amount <= 999999999999.99
        AND cash_movement_id IS NOT DISTINCT FROM (CASE WHEN cash_amount > 0 THEN id END)),
    ADD UNIQUE (branch_id, id, sale_id),
    ADD FOREIGN KEY (branch_id, day_id) REFERENCES cash.register_day (branch_id, id),
    ADD FOREIGN KEY (branch_id, cash_movement_id, day_id, cash_amount)
        REFERENCES cash.movement (branch_id, id, day_id, amount) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE accounts.purchase (
    branch_id bigint NOT NULL,
    id uuid NOT NULL,
    request_id uuid NOT NULL,
    supplier_id uuid NOT NULL,
    piece_id bigint NOT NULL,
    cost numeric(14,2) NOT NULL CHECK (cost > 0 AND cost <= 999999999999.99),
    cash_amount numeric(14,2) NOT NULL CHECK (cash_amount BETWEEN 0 AND cost),
    cash_movement_id uuid,
    actor_subject text NOT NULL CHECK (btrim(actor_subject) <> ''),
    occurred_at timestamptz NOT NULL,
    PRIMARY KEY (branch_id, id),
    UNIQUE (branch_id, request_id),
    UNIQUE (branch_id, piece_id),
    UNIQUE (branch_id, id, supplier_id),
    CHECK (cash_movement_id IS NOT DISTINCT FROM (CASE WHEN cash_amount > 0 THEN id END)),
    FOREIGN KEY (branch_id, supplier_id) REFERENCES accounts.party (branch_id, id),
    FOREIGN KEY (branch_id, piece_id) REFERENCES inventory.piece (branch_id, id),
    FOREIGN KEY (branch_id, cash_movement_id) REFERENCES cash.movement (branch_id, id) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE accounts.settlement (
    branch_id bigint NOT NULL,
    id uuid NOT NULL,
    request_id uuid NOT NULL,
    party_id uuid NOT NULL,
    purchase_id uuid,
    sale_id uuid,
    amount numeric(14,2) NOT NULL CHECK (amount > 0 AND amount <= 999999999999.99),
    actor_subject text NOT NULL CHECK (btrim(actor_subject) <> ''),
    occurred_at timestamptz NOT NULL,
    PRIMARY KEY (branch_id, id),
    UNIQUE (branch_id, request_id),
    CHECK (num_nonnulls(purchase_id, sale_id) = 1),
    FOREIGN KEY (branch_id, purchase_id, party_id) REFERENCES accounts.purchase (branch_id, id, supplier_id),
    FOREIGN KEY (branch_id, sale_id, party_id) REFERENCES sales.sale (branch_id, id, customer_id),
    FOREIGN KEY (branch_id, id) REFERENCES cash.movement (branch_id, id) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE accounts.entry (
    branch_id bigint NOT NULL,
    sequence bigint GENERATED ALWAYS AS IDENTITY,
    id uuid NOT NULL,
    party_id uuid NOT NULL,
    kind text NOT NULL,
    unit text NOT NULL CHECK (unit IN ('TRY', 'FINE_GRAM')),
    amount numeric(18,6) NOT NULL CHECK (amount > 0 AND amount <= 999999999999.999999),
    is_debit boolean NOT NULL,
    purchase_id uuid,
    sale_id uuid,
    settlement_id uuid,
    refund_id uuid,
    actor_subject text NOT NULL CHECK (btrim(actor_subject) <> ''),
    occurred_at timestamptz NOT NULL,
    PRIMARY KEY (branch_id, id),
    CHECK (unit <> 'TRY' OR (amount = trunc(amount, 2) AND amount <= 999999999999.99)),
    CHECK (kind = 'opening' OR unit = 'TRY'),
    CHECK (
        (kind = 'opening' AND num_nonnulls(purchase_id, sale_id, settlement_id, refund_id) = 0)
        OR (kind = 'purchase' AND is_debit AND purchase_id IS NOT NULL AND id = purchase_id
            AND num_nonnulls(sale_id, settlement_id, refund_id) = 0)
        OR (kind = 'sale' AND is_debit AND sale_id IS NOT NULL AND id = sale_id
            AND num_nonnulls(purchase_id, settlement_id, refund_id) = 0)
        OR (kind = 'settlement' AND NOT is_debit AND settlement_id IS NOT NULL AND id = settlement_id
            AND num_nonnulls(purchase_id, sale_id) = 1 AND refund_id IS NULL)
        OR (kind = 'refund' AND NOT is_debit AND sale_id IS NOT NULL AND refund_id IS NOT NULL AND id = refund_id
            AND num_nonnulls(purchase_id, settlement_id) = 0)
    ),
    FOREIGN KEY (branch_id, party_id) REFERENCES accounts.party (branch_id, id),
    FOREIGN KEY (branch_id, purchase_id, party_id) REFERENCES accounts.purchase (branch_id, id, supplier_id),
    FOREIGN KEY (branch_id, sale_id, party_id) REFERENCES sales.sale (branch_id, id, customer_id),
    FOREIGN KEY (branch_id, settlement_id) REFERENCES accounts.settlement (branch_id, id),
    FOREIGN KEY (branch_id, refund_id, sale_id) REFERENCES sales.refund (branch_id, id, sale_id)
);

CREATE UNIQUE INDEX account_opening_by_unit ON accounts.entry (branch_id, party_id, unit) WHERE kind = 'opening';
CREATE INDEX account_statement ON accounts.entry (branch_id, party_id, sequence);
CREATE INDEX account_purchase_balance ON accounts.entry (branch_id, purchase_id) WHERE purchase_id IS NOT NULL;
CREATE INDEX account_sale_balance ON accounts.entry (branch_id, sale_id) WHERE sale_id IS NOT NULL;

GRANT USAGE ON SCHEMA accounts TO bilsoft_app;
GRANT SELECT, INSERT ON accounts.party, accounts.purchase, accounts.settlement, accounts.entry TO bilsoft_app;

ALTER TABLE accounts.party ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounts.purchase ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounts.settlement ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounts.entry ENABLE ROW LEVEL SECURITY;

CREATE POLICY party_member_read ON accounts.party FOR SELECT TO bilsoft_app
    USING (branch_id::text = current_setting('pricing.branch_id', true)
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = party.branch_id));
CREATE POLICY purchase_member_read ON accounts.purchase FOR SELECT TO bilsoft_app
    USING (branch_id::text = current_setting('pricing.branch_id', true)
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = purchase.branch_id));
CREATE POLICY settlement_member_read ON accounts.settlement FOR SELECT TO bilsoft_app
    USING (branch_id::text = current_setting('pricing.branch_id', true)
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = settlement.branch_id));
CREATE POLICY entry_member_read ON accounts.entry FOR SELECT TO bilsoft_app
    USING (branch_id::text = current_setting('pricing.branch_id', true)
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = entry.branch_id));

CREATE POLICY party_member_write ON accounts.party FOR INSERT TO bilsoft_app
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
        AND actor_subject = current_setting('pricing.auth_subject', true)
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = party.branch_id AND m.can_manage_accounts));
CREATE POLICY purchase_member_write ON accounts.purchase FOR INSERT TO bilsoft_app
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
        AND actor_subject = current_setting('pricing.auth_subject', true)
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = purchase.branch_id
                    AND m.can_manage_purchases AND m.can_receive_stock)
        AND EXISTS (SELECT FROM accounts.party p WHERE (p.branch_id, p.id) = (purchase.branch_id, purchase.supplier_id)
                    AND p.kind = 'supplier'));
CREATE POLICY settlement_member_write ON accounts.settlement FOR INSERT TO bilsoft_app
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
        AND actor_subject = current_setting('pricing.auth_subject', true)
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = settlement.branch_id
                    AND CASE WHEN sale_id IS NOT NULL THEN m.can_collect_receivables ELSE m.can_manage_purchases END));
CREATE POLICY entry_member_write ON accounts.entry FOR INSERT TO bilsoft_app
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
        AND actor_subject = current_setting('pricing.auth_subject', true)
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = entry.branch_id
                    AND CASE kind
                        WHEN 'opening' THEN m.can_manage_accounts
                        WHEN 'purchase' THEN m.can_manage_purchases AND m.can_receive_stock
                        WHEN 'sale' THEN m.can_create_sale
                        WHEN 'settlement' THEN CASE WHEN sale_id IS NOT NULL THEN m.can_collect_receivables ELSE m.can_manage_purchases END
                        WHEN 'refund' THEN m.can_return_sale
                    END));

ALTER POLICY sale_member_write ON sales.sale
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
        AND actor_subject = current_setting('pricing.auth_subject', true)
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = sale.branch_id AND m.can_create_sale)
        AND (customer_id IS NULL OR EXISTS (SELECT FROM accounts.party p
             WHERE (p.branch_id, p.id) = (sale.branch_id, sale.customer_id) AND p.kind = 'customer')));

ALTER TABLE cash.movement DROP CONSTRAINT movement_kind_check,
    ADD CHECK (kind IN ('cash_in', 'cash_out', 'expense', 'card_in', 'sale_cash', 'sale_card',
                       'refund_cash', 'refund_card', 'purchase_cash', 'supplier_payment', 'customer_collection'));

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
                        ELSE m.can_write_cash_movement
                    END));

COMMIT;
