\set ON_ERROR_STOP on
BEGIN;

CREATE SCHEMA sales;

CREATE TABLE sales.sale (
    branch_id bigint NOT NULL REFERENCES pricing.branch,
    id uuid NOT NULL,
    request_id uuid NOT NULL,
    actor_subject text NOT NULL CHECK (btrim(actor_subject) <> ''),
    PRIMARY KEY (branch_id, id),
    UNIQUE (branch_id, request_id),
    FOREIGN KEY (branch_id, id) REFERENCES cash.movement (branch_id, id) DEFERRABLE INITIALLY DEFERRED
);

-- The first sale flow records exactly one physical piece per sale.
CREATE TABLE sales.sale_line (
    branch_id bigint NOT NULL,
    sale_id uuid NOT NULL,
    piece_id bigint NOT NULL,
    product_name text NOT NULL CHECK (btrim(product_name) <> ''),
    amount numeric(12,2) NOT NULL CHECK (amount > 0 AND amount <= 9999999999.99),
    PRIMARY KEY (branch_id, sale_id),
    UNIQUE (branch_id, sale_id, piece_id),
    FOREIGN KEY (branch_id, sale_id) REFERENCES sales.sale (branch_id, id),
    FOREIGN KEY (branch_id, piece_id) REFERENCES inventory.piece (branch_id, id)
);

CREATE TABLE sales.refund (
    branch_id bigint NOT NULL,
    id uuid NOT NULL,
    sale_id uuid NOT NULL,
    actor_subject text NOT NULL CHECK (btrim(actor_subject) <> ''),
    PRIMARY KEY (branch_id, id),
    UNIQUE (branch_id, sale_id),
    FOREIGN KEY (branch_id, sale_id) REFERENCES sales.sale_line (branch_id, sale_id),
    FOREIGN KEY (branch_id, id) REFERENCES cash.movement (branch_id, id) DEFERRABLE INITIALLY DEFERRED
);

ALTER TABLE inventory.piece ADD COLUMN active_sale_id uuid,
    ADD FOREIGN KEY (branch_id, active_sale_id, id) REFERENCES sales.sale_line (branch_id, sale_id, piece_id);

ALTER TABLE inventory.stock_movement
    DROP CONSTRAINT stock_movement_pkey,
    DROP CONSTRAINT stock_movement_kind_check,
    ADD COLUMN id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ADD COLUMN sale_id uuid,
    ADD FOREIGN KEY (branch_id, sale_id, piece_id) REFERENCES sales.sale_line (branch_id, sale_id, piece_id),
    ADD CHECK ((kind = 'received' AND sale_id IS NULL)
            OR (kind IN ('sold', 'returned') AND sale_id IS NOT NULL));

CREATE UNIQUE INDEX stock_receipt_once ON inventory.stock_movement (branch_id, piece_id) WHERE kind = 'received';
CREATE UNIQUE INDEX stock_movement_once_per_sale ON inventory.stock_movement (branch_id, sale_id, kind) WHERE sale_id IS NOT NULL;

GRANT USAGE ON SCHEMA sales TO bilsoft_app;
GRANT SELECT, INSERT ON sales.sale, sales.sale_line, sales.refund TO bilsoft_app;
GRANT UPDATE (active_sale_id) ON inventory.piece TO bilsoft_app;

ALTER TABLE sales.sale ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.sale_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.refund ENABLE ROW LEVEL SECURITY;

CREATE POLICY sale_member_read ON sales.sale FOR SELECT TO bilsoft_app
    USING (branch_id::text = current_setting('pricing.branch_id', true)
           AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = sale.branch_id));
CREATE POLICY sale_member_write ON sales.sale FOR INSERT TO bilsoft_app
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
                AND actor_subject = current_setting('pricing.auth_subject', true)
                AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = sale.branch_id AND m.can_create_sale));

CREATE POLICY line_member_read ON sales.sale_line FOR SELECT TO bilsoft_app
    USING (branch_id::text = current_setting('pricing.branch_id', true)
           AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = sale_line.branch_id));
CREATE POLICY line_member_write ON sales.sale_line FOR INSERT TO bilsoft_app
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
                AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = sale_line.branch_id AND m.can_create_sale));

CREATE POLICY refund_member_read ON sales.refund FOR SELECT TO bilsoft_app
    USING (branch_id::text = current_setting('pricing.branch_id', true)
           AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = refund.branch_id));
CREATE POLICY refund_member_write ON sales.refund FOR INSERT TO bilsoft_app
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
                AND actor_subject = current_setting('pricing.auth_subject', true)
                AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = refund.branch_id AND m.can_return_sale));

CREATE POLICY piece_commerce_update ON inventory.piece FOR UPDATE TO bilsoft_app
    USING (branch_id::text = current_setting('pricing.branch_id', true)
           AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = piece.branch_id
                       AND CASE WHEN piece.active_sale_id IS NULL THEN m.can_create_sale ELSE m.can_return_sale END))
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
                AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = piece.branch_id
                            AND CASE WHEN piece.active_sale_id IS NULL THEN m.can_return_sale ELSE m.can_create_sale END));

DROP POLICY movement_member_write ON inventory.stock_movement;
CREATE POLICY movement_member_write ON inventory.stock_movement FOR INSERT TO bilsoft_app
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
                AND actor_subject = current_setting('pricing.auth_subject', true)
                AND EXISTS (
                    SELECT FROM pricing.branch_membership m WHERE m.branch_id = stock_movement.branch_id
                    AND CASE stock_movement.kind
                        WHEN 'received' THEN m.can_receive_stock
                        WHEN 'sold' THEN m.can_create_sale
                        WHEN 'returned' THEN m.can_return_sale
                    END
                ));

COMMIT;
