\set ON_ERROR_STOP on
BEGIN;

CREATE SCHEMA workshop AUTHORIZATION bilsoft_migration;

CREATE TABLE workshop.job (
    branch_id bigint NOT NULL,
    id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('custody', 'repair', 'order')),
    customer_id uuid NOT NULL,
    description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 240),
    quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 10000),
    physical_grams numeric(12,3) CHECK (physical_grams > 0 AND physical_grams < 'NaN'::numeric),
    metal_grams numeric(12,3) CHECK (metal_grams > 0 AND metal_grams <= physical_grams),
    fineness smallint CHECK (fineness BETWEEN 1 AND 1000),
    target_date date CHECK (isfinite(target_date)),
    amount numeric(14,2) NOT NULL CHECK (amount >= 0 AND amount < 'NaN'::numeric),
    PRIMARY KEY (branch_id, id),
    UNIQUE (branch_id, id, kind),
    FOREIGN KEY (branch_id, customer_id) REFERENCES accounts.party (branch_id, id),
    CHECK (metal_grams IS NULL OR physical_grams IS NOT NULL),
    CHECK ((metal_grams IS NULL) = (fineness IS NULL)),
    CHECK ((kind = 'order') = (target_date IS NOT NULL)),
    CHECK (kind <> 'order' OR (amount > 0 AND physical_grams IS NULL)),
    CHECK (kind <> 'custody' OR amount = 0)
);
CREATE INDEX workshop_jobs_by_customer ON workshop.job (branch_id, customer_id);

CREATE TABLE workshop.job_event (
    branch_id bigint NOT NULL,
    id uuid NOT NULL,
    job_id uuid NOT NULL,
    kind text NOT NULL,
    action text NOT NULL,
    position integer NOT NULL CHECK (position BETWEEN 1 AND 6),
    holder text,
    note text NOT NULL CHECK (length(note) <= 240),
    input_hash text NOT NULL CHECK (length(input_hash) = 64),
    actor_subject text NOT NULL CHECK (btrim(actor_subject) <> ''),
    occurred_at timestamptz NOT NULL CHECK (isfinite(occurred_at)),
    PRIMARY KEY (branch_id, id),
    UNIQUE (branch_id, job_id, id, action),
    UNIQUE (branch_id, job_id, action),
    UNIQUE (branch_id, job_id, position),
    FOREIGN KEY (branch_id, job_id, kind) REFERENCES workshop.job (branch_id, id, kind),
    CHECK ((action = 'accepted') = (position = 1)),
    CHECK (action <> 'accepted' OR id = job_id),
    CHECK (CASE kind
        WHEN 'custody' THEN action IN ('accepted', 'delivered')
        WHEN 'repair' THEN action IN ('accepted', 'sent', 'ready', 'collected', 'delivered')
        WHEN 'order' THEN action IN ('accepted', 'ready', 'delivered', 'cancelled')
    END)
);

CREATE TABLE workshop.payment (
    branch_id bigint NOT NULL,
    id uuid NOT NULL,
    job_id uuid NOT NULL,
    action text NOT NULL,
    kind text NOT NULL,
    amount numeric(14,2) NOT NULL CHECK (amount > 0 AND amount < 'NaN'::numeric),
    source_id uuid,
    source_kind text GENERATED ALWAYS AS (CASE WHEN source_id IS NOT NULL THEN 'deposit' END) STORED,
    PRIMARY KEY (branch_id, id),
    UNIQUE (branch_id, job_id, kind),
    UNIQUE (branch_id, job_id, id, kind),
    FOREIGN KEY (branch_id, job_id, id, action) REFERENCES workshop.job_event (branch_id, job_id, id, action),
    FOREIGN KEY (branch_id, id) REFERENCES cash.movement (branch_id, id),
    FOREIGN KEY (branch_id, job_id, source_id, source_kind) REFERENCES workshop.payment (branch_id, job_id, id, kind),
    CHECK ((kind, action) IN (('deposit', 'accepted'), ('repair_fee', 'collected'),
                              ('order_balance', 'delivered'), ('deposit_refund', 'cancelled'))),
    CHECK ((kind = 'deposit_refund') = (source_id IS NOT NULL))
);

CREATE TABLE workshop.conversion (
    branch_id bigint NOT NULL,
    id uuid NOT NULL,
    lot_id uuid NOT NULL,
    destination text NOT NULL CHECK (destination IN ('workshop', 'melting')),
    metal_grams numeric(12,3) NOT NULL CHECK (metal_grams > 0 AND metal_grams < 'NaN'::numeric),
    fine_grams numeric(15,6) NOT NULL CHECK (fine_grams > 0 AND fine_grams <= metal_grams),
    holder text NOT NULL CHECK (length(btrim(holder)) BETWEEN 1 AND 120),
    note text NOT NULL CHECK (length(note) <= 240),
    input_hash text NOT NULL CHECK (length(input_hash) = 64),
    actor_subject text NOT NULL CHECK (btrim(actor_subject) <> ''),
    occurred_at timestamptz NOT NULL CHECK (isfinite(occurred_at)),
    PRIMARY KEY (branch_id, id),
    UNIQUE (branch_id, lot_id),
    UNIQUE (branch_id, id, fine_grams),
    FOREIGN KEY (branch_id, lot_id) REFERENCES gold.receipt (branch_id, id),
    FOREIGN KEY (branch_id, id) REFERENCES gold.movement (branch_id, id)
);

CREATE TABLE workshop.conversion_return (
    branch_id bigint NOT NULL,
    conversion_id uuid NOT NULL,
    id uuid NOT NULL,
    sent_fine_grams numeric(15,6) NOT NULL,
    returned_fine_grams numeric(15,6) NOT NULL CHECK (returned_fine_grams > 0),
    loss_fine_grams numeric(15,6) NOT NULL CHECK (loss_fine_grams >= 0),
    loss_reason text,
    labor_try numeric(14,2) NOT NULL CHECK (labor_try >= 0 AND labor_try < 'NaN'::numeric),
    note text NOT NULL CHECK (length(note) BETWEEN 1 AND 240),
    input_hash text NOT NULL CHECK (length(input_hash) = 64),
    actor_subject text NOT NULL CHECK (btrim(actor_subject) <> ''),
    occurred_at timestamptz NOT NULL CHECK (isfinite(occurred_at)),
    PRIMARY KEY (branch_id, id),
    UNIQUE (branch_id, conversion_id),
    FOREIGN KEY (branch_id, conversion_id, sent_fine_grams) REFERENCES workshop.conversion (branch_id, id, fine_grams),
    CHECK (returned_fine_grams + loss_fine_grams = sent_fine_grams),
    CHECK ((loss_fine_grams = 0 AND loss_reason IS NULL) OR
           (loss_fine_grams > 0 AND loss_reason IS NOT NULL AND length(btrim(loss_reason)) BETWEEN 1 AND 240))
);

CREATE TABLE workshop.conversion_piece (
    branch_id bigint NOT NULL,
    return_id uuid NOT NULL,
    piece_id bigint NOT NULL,
    PRIMARY KEY (branch_id, piece_id),
    FOREIGN KEY (branch_id, return_id) REFERENCES workshop.conversion_return (branch_id, id),
    FOREIGN KEY (branch_id, piece_id) REFERENCES inventory.piece (branch_id, id)
);
CREATE INDEX workshop_pieces_by_return ON workshop.conversion_piece (branch_id, return_id);

ALTER TABLE gold.movement DROP CONSTRAINT movement_kind_check, DROP CONSTRAINT gold_movement_shape,
    ADD CHECK (kind IN ('received', 'withdrawn', 'reversed', 'supplier_payment', 'conversion_out')),
    ADD CONSTRAINT gold_movement_shape CHECK (
        (kind = 'received' AND id = receipt_id AND request_id IS NULL AND refund_id IS NULL
            AND cash_delta IS NULL AND due_reversed IS NULL)
        OR (kind IN ('withdrawn', 'supplier_payment', 'conversion_out') AND id <> receipt_id
            AND (request_id IS NOT NULL) = (kind = 'withdrawn') AND refund_id IS NULL
            AND cash_delta IS NULL AND due_reversed IS NULL)
        OR (kind = 'reversed' AND id <> receipt_id AND request_id IS NOT NULL AND refund_id = id
            AND refund_id IS NOT NULL AND cash_delta IS NOT NULL AND due_reversed IS NOT NULL)
    );
CREATE UNIQUE INDEX gold_conversion_once ON gold.movement (branch_id, receipt_id) WHERE kind = 'conversion_out';
CREATE POLICY conversion_gold_write ON gold.movement FOR INSERT TO bilsoft_app
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
        AND actor_subject = current_setting('pricing.auth_subject', true) AND kind = 'conversion_out'
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = movement.branch_id
                    AND m.can_manage_gold AND m.can_receive_stock));

ALTER TABLE cash.movement DROP CONSTRAINT movement_kind_check,
    ADD CHECK (kind IN ('cash_in', 'cash_out', 'expense', 'card_in', 'sale_cash', 'sale_card', 'refund_cash', 'refund_card',
                       'purchase_cash', 'supplier_payment', 'customer_collection', 'gold_purchase',
                       'exchange_cash_in', 'exchange_cash_out', 'exchange_reverse_in', 'exchange_reverse_out',
                       'fx_buy', 'fx_sell', 'fine_payment', 'repair_fee', 'order_deposit', 'order_balance', 'order_deposit_refund'));
CREATE POLICY workshop_cash_write ON cash.movement FOR INSERT TO bilsoft_app
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
        AND actor_subject = current_setting('pricing.auth_subject', true)
        AND kind IN ('repair_fee', 'order_deposit', 'order_balance', 'order_deposit_refund')
        AND EXISTS (SELECT FROM cash.register_day d WHERE (d.branch_id, d.id) = (movement.branch_id, movement.day_id)
                    AND d.closed_at IS NULL)
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = movement.branch_id AND m.can_manage_accounts
                    AND (CASE WHEN movement.kind = 'order_deposit_refund' THEN m.can_return_sale
                              ELSE m.can_collect_receivables END)));

-- The existing manual-cash policy also admits writers on an open day.
CREATE POLICY workshop_cash_permission ON cash.movement AS RESTRICTIVE FOR INSERT TO bilsoft_app
    WITH CHECK (kind NOT IN ('repair_fee', 'order_deposit', 'order_balance', 'order_deposit_refund')
        OR EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = movement.branch_id AND m.can_manage_accounts
                    AND (CASE WHEN movement.kind = 'order_deposit_refund' THEN m.can_return_sale
                              ELSE m.can_collect_receivables END)));

GRANT USAGE ON SCHEMA workshop TO bilsoft_app;
GRANT SELECT, INSERT ON ALL TABLES IN SCHEMA workshop TO bilsoft_app;

DO $$
DECLARE
    relation text;
    actor_check text;
    permission text;
BEGIN
    FOREACH relation IN ARRAY ARRAY['job', 'job_event', 'payment', 'conversion', 'conversion_return', 'conversion_piece'] LOOP
        actor_check := CASE WHEN relation IN ('job_event', 'conversion', 'conversion_return')
            THEN 'AND actor_subject = current_setting(''pricing.auth_subject'', true)' ELSE '' END;
        permission := CASE relation
            WHEN 'job' THEN 'm.can_manage_accounts'
            WHEN 'job_event' THEN 'm.can_manage_accounts AND (action <> ''cancelled'' OR m.can_return_sale)
                                 AND (action <> ''collected'' OR m.can_collect_receivables)'
            WHEN 'payment' THEN 'm.can_manage_accounts AND (CASE WHEN kind = ''deposit_refund'' THEN m.can_return_sale
                                 ELSE m.can_collect_receivables END)'
            ELSE 'm.can_manage_gold AND m.can_receive_stock' END;
        EXECUTE format('ALTER TABLE workshop.%I ENABLE ROW LEVEL SECURITY', relation);
        EXECUTE format('CREATE POLICY branch_read ON workshop.%I FOR SELECT TO bilsoft_app
            USING (branch_id::text = current_setting(''pricing.branch_id'', true)
               AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = %I.branch_id))', relation, relation);
        EXECUTE format('CREATE POLICY branch_write ON workshop.%I FOR INSERT TO bilsoft_app
            WITH CHECK (branch_id::text = current_setting(''pricing.branch_id'', true) %s
               AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = %I.branch_id AND (%s)))',
            relation, actor_check, relation, permission);
    END LOOP;
END $$;

COMMIT;
