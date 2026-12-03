\set ON_ERROR_STOP on
BEGIN;

ALTER TABLE pricing.branch_membership
    ADD COLUMN can_write_catalog boolean NOT NULL DEFAULT false,
    ADD COLUMN can_receive_stock boolean NOT NULL DEFAULT false;

CREATE SCHEMA inventory;

CREATE TABLE inventory.product (
    branch_id bigint NOT NULL REFERENCES pricing.branch,
    id uuid NOT NULL,
    sku text NOT NULL CHECK (sku ~ '^[A-Z0-9][A-Z0-9._-]{0,39}$'),
    name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
    category text NOT NULL CHECK (char_length(btrim(category)) BETWEEN 1 AND 60),
    fineness smallint NOT NULL CHECK (fineness BETWEEN 1 AND 1000),
    sale_price_try numeric(12,2) NOT NULL CHECK (sale_price_try > 0 AND sale_price_try <= 9999999999.99),
    PRIMARY KEY (branch_id, id),
    UNIQUE (branch_id, sku),
    UNIQUE (branch_id, id, fineness)
);

CREATE TABLE inventory.piece (
    id bigint GENERATED ALWAYS AS IDENTITY (MAXVALUE 999999999999) PRIMARY KEY,
    branch_id bigint NOT NULL,
    product_id uuid NOT NULL,
    request_id uuid NOT NULL,
    fineness smallint NOT NULL,
    physical_grams numeric(12,3) NOT NULL CHECK (physical_grams > 0 AND physical_grams <= 999999999.999),
    metal_grams numeric(12,3) NOT NULL CHECK (metal_grams > 0 AND metal_grams <= physical_grams),
    fine_grams numeric(15,6) GENERATED ALWAYS AS (metal_grams * fineness / 1000) STORED,
    -- At least six digits. Keep complete digit pairs as the global sequence grows.
    barcode text GENERATED ALWAYS AS
        ('BK-D' || lpad(id::text, greatest(6, ((length(id::text) + 1) / 2) * 2), '0')) STORED,
    UNIQUE (barcode),
    UNIQUE (branch_id, id),
    UNIQUE (branch_id, request_id),
    FOREIGN KEY (branch_id, product_id, fineness) REFERENCES inventory.product (branch_id, id, fineness)
);

CREATE INDEX inventory_piece_product ON inventory.piece (branch_id, product_id);

CREATE TABLE inventory.stock_movement (
    branch_id bigint NOT NULL,
    piece_id bigint NOT NULL,
    kind text NOT NULL CHECK (kind = 'received'),
    actor_subject text NOT NULL CHECK (btrim(actor_subject) <> ''),
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (branch_id, piece_id, kind),
    FOREIGN KEY (branch_id, piece_id) REFERENCES inventory.piece (branch_id, id)
);

GRANT USAGE ON SCHEMA inventory TO bilsoft_app;
GRANT SELECT, INSERT ON inventory.product, inventory.piece TO bilsoft_app;
GRANT INSERT ON inventory.stock_movement TO bilsoft_app;

ALTER TABLE inventory.product ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory.piece ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory.stock_movement ENABLE ROW LEVEL SECURITY;

CREATE POLICY product_member_read ON inventory.product FOR SELECT TO bilsoft_app
    USING (branch_id::text = current_setting('pricing.branch_id', true)
           AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = product.branch_id));
CREATE POLICY product_member_write ON inventory.product FOR INSERT TO bilsoft_app
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
                AND EXISTS (SELECT FROM pricing.branch_membership m
                            WHERE m.branch_id = product.branch_id AND m.can_write_catalog));

CREATE POLICY piece_member_read ON inventory.piece FOR SELECT TO bilsoft_app
    USING (branch_id::text = current_setting('pricing.branch_id', true)
           AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = piece.branch_id));
CREATE POLICY piece_member_write ON inventory.piece FOR INSERT TO bilsoft_app
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
                AND EXISTS (SELECT FROM pricing.branch_membership m
                            WHERE m.branch_id = piece.branch_id AND m.can_receive_stock));
CREATE POLICY movement_member_write ON inventory.stock_movement FOR INSERT TO bilsoft_app
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
                AND actor_subject = current_setting('pricing.auth_subject', true)
                AND EXISTS (SELECT FROM pricing.branch_membership m
                            WHERE m.branch_id = stock_movement.branch_id AND m.can_receive_stock));

COMMIT;
