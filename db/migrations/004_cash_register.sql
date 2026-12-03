\set ON_ERROR_STOP on
BEGIN;

ALTER TABLE pricing.branch_membership
    ADD COLUMN can_open_cash boolean NOT NULL DEFAULT false,
    ADD COLUMN can_write_cash_movement boolean NOT NULL DEFAULT false,
    ADD COLUMN can_close_cash boolean NOT NULL DEFAULT false,
    ADD COLUMN can_create_sale boolean NOT NULL DEFAULT false,
    ADD COLUMN can_return_sale boolean NOT NULL DEFAULT false;

CREATE SCHEMA cash;

CREATE TABLE cash.register_day (
    branch_id bigint NOT NULL REFERENCES pricing.branch,
    id uuid NOT NULL,
    business_date date NOT NULL,
    opening_amount numeric(14,2) NOT NULL CHECK (opening_amount BETWEEN 0 AND 999999999999.99),
    opened_by text NOT NULL CHECK (btrim(opened_by) <> ''),
    opened_at timestamptz NOT NULL CHECK (isfinite(opened_at)),
    closed_by text,
    closed_at timestamptz,
    counted_amount numeric(22,2),
    closing_expected_amount numeric(22,2),
    closing_card_amount numeric(22,2),
    PRIMARY KEY (branch_id, id),
    UNIQUE (branch_id, business_date),
    CHECK (
        (closed_at IS NULL AND closed_by IS NULL AND counted_amount IS NULL
         AND closing_expected_amount IS NULL AND closing_card_amount IS NULL)
        OR
        (closed_at IS NOT NULL AND isfinite(closed_at) AND closed_at >= opened_at
         AND closed_by IS NOT NULL AND btrim(closed_by) <> ''
         AND counted_amount IS NOT NULL AND counted_amount BETWEEN 0 AND 99999999999999999999.99
         AND closing_expected_amount IS NOT NULL AND closing_expected_amount = counted_amount
         AND closing_card_amount IS NOT NULL AND closing_card_amount <> 'NaN'::numeric)
    )
);

CREATE UNIQUE INDEX cash_one_open_day ON cash.register_day (branch_id) WHERE closed_at IS NULL;

CREATE TABLE cash.movement (
    branch_id bigint NOT NULL,
    day_id uuid NOT NULL,
    id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN (
        'cash_in', 'cash_out', 'expense', 'card_in',
        'sale_cash', 'sale_card', 'refund_cash', 'refund_card'
    )),
    amount numeric(14,2) NOT NULL CHECK (amount > 0 AND amount <= 999999999999.99),
    reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 240),
    operation_reference text NOT NULL CHECK (char_length(btrim(operation_reference)) BETWEEN 1 AND 80),
    actor_subject text NOT NULL CHECK (btrim(actor_subject) <> ''),
    occurred_at timestamptz NOT NULL CHECK (isfinite(occurred_at)),
    PRIMARY KEY (branch_id, id),
    FOREIGN KEY (branch_id, day_id) REFERENCES cash.register_day (branch_id, id)
);

CREATE INDEX cash_movement_by_day ON cash.movement (branch_id, day_id, occurred_at, id);
CREATE UNIQUE INDEX cash_movement_by_commerce_reference ON cash.movement (branch_id, kind, operation_reference)
    WHERE kind IN ('sale_cash', 'sale_card', 'refund_cash', 'refund_card');

GRANT USAGE ON SCHEMA cash TO bilsoft_app;
GRANT SELECT, INSERT ON cash.register_day, cash.movement TO bilsoft_app;
GRANT UPDATE (closed_by, closed_at, counted_amount, closing_expected_amount, closing_card_amount)
    ON cash.register_day TO bilsoft_app;

ALTER TABLE cash.register_day ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash.movement ENABLE ROW LEVEL SECURITY;

CREATE POLICY cash_day_member_read ON cash.register_day FOR SELECT TO bilsoft_app
    USING (branch_id::text = current_setting('pricing.branch_id', true)
           AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = register_day.branch_id));
CREATE POLICY cash_day_open ON cash.register_day FOR INSERT TO bilsoft_app
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
                AND opened_by = current_setting('pricing.auth_subject', true) AND closed_at IS NULL
                AND EXISTS (SELECT FROM pricing.branch_membership m
                            WHERE m.branch_id = register_day.branch_id AND m.can_open_cash));
CREATE POLICY cash_day_close ON cash.register_day FOR UPDATE TO bilsoft_app
    USING (branch_id::text = current_setting('pricing.branch_id', true) AND closed_at IS NULL
           AND EXISTS (SELECT FROM pricing.branch_membership m
                       WHERE m.branch_id = register_day.branch_id AND m.can_close_cash))
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
                AND closed_by = current_setting('pricing.auth_subject', true) AND closed_at IS NOT NULL
                AND EXISTS (SELECT FROM pricing.branch_membership m
                            WHERE m.branch_id = register_day.branch_id AND m.can_close_cash));

CREATE POLICY cash_movement_member_read ON cash.movement FOR SELECT TO bilsoft_app
    USING (branch_id::text = current_setting('pricing.branch_id', true)
           AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = movement.branch_id));
CREATE POLICY cash_movement_write ON cash.movement FOR INSERT TO bilsoft_app
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
                AND actor_subject = current_setting('pricing.auth_subject', true)
                AND EXISTS (SELECT FROM cash.register_day d
                            WHERE d.branch_id = movement.branch_id AND d.id = movement.day_id AND d.closed_at IS NULL)
                AND EXISTS (
                    SELECT FROM pricing.branch_membership m WHERE m.branch_id = movement.branch_id
                    AND CASE
                        WHEN movement.kind IN ('sale_cash', 'sale_card') THEN m.can_create_sale
                        WHEN movement.kind IN ('refund_cash', 'refund_card') THEN m.can_return_sale
                        ELSE m.can_write_cash_movement
                    END
                ));

COMMIT;
