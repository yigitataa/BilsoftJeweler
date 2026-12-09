\set ON_ERROR_STOP on
BEGIN;

ALTER TABLE sales.refund DROP CONSTRAINT refund_branch_id_sale_id_fkey,
    ADD FOREIGN KEY (branch_id, sale_id) REFERENCES sales.sale (branch_id, id);
-- The existing triple UNIQUE constraint continues to back the stock foreign keys.
ALTER TABLE sales.sale_line DROP CONSTRAINT sale_line_pkey;
DROP INDEX inventory.stock_movement_once_per_sale;
CREATE UNIQUE INDEX stock_movement_once_per_sale_piece
    ON inventory.stock_movement (branch_id, sale_id, piece_id, kind) WHERE sale_id IS NOT NULL;

CREATE TABLE accounts.purchase_document (
    branch_id bigint NOT NULL,
    id uuid NOT NULL,
    supplier_id uuid NOT NULL,
    status text NOT NULL CHECK (status IN ('draft', 'approved', 'received', 'cancelled')),
    revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    cash_amount numeric(14,2) NOT NULL CHECK (cash_amount BETWEEN 0 AND 999999999999.99),
    actor_subject text NOT NULL CHECK (btrim(actor_subject) <> ''),
    created_at timestamptz NOT NULL,
    purchase_id uuid,
    PRIMARY KEY (branch_id, id),
    FOREIGN KEY (branch_id, supplier_id) REFERENCES accounts.party (branch_id, id),
    FOREIGN KEY (branch_id, purchase_id, supplier_id) REFERENCES accounts.purchase (branch_id, id, supplier_id),
    CHECK (purchase_id IS NOT DISTINCT FROM CASE WHEN status = 'received' THEN id END)
);

CREATE TABLE accounts.purchase_document_line (
    branch_id bigint NOT NULL,
    document_id uuid NOT NULL,
    id uuid NOT NULL,
    position integer NOT NULL CHECK (position > 0),
    product_id uuid NOT NULL,
    fineness smallint NOT NULL,
    physical_grams numeric(12,3) NOT NULL CHECK (physical_grams > 0),
    metal_grams numeric(12,3) NOT NULL CHECK (metal_grams > 0 AND metal_grams <= physical_grams),
    cost numeric(14,2) NOT NULL CHECK (cost BETWEEN 0.01 AND 999999999999.99),
    piece_id bigint,
    PRIMARY KEY (branch_id, document_id, id),
    UNIQUE (branch_id, document_id, position),
    UNIQUE (branch_id, piece_id),
    UNIQUE (branch_id, document_id, id, piece_id),
    FOREIGN KEY (branch_id, document_id) REFERENCES accounts.purchase_document (branch_id, id),
    FOREIGN KEY (branch_id, product_id, fineness) REFERENCES inventory.product (branch_id, id, fineness),
    FOREIGN KEY (branch_id, piece_id) REFERENCES inventory.piece (branch_id, id)
);

INSERT INTO accounts.purchase_document
    (branch_id, id, supplier_id, status, cash_amount, actor_subject, created_at, purchase_id)
SELECT branch_id, id, supplier_id, 'received', cash_amount, actor_subject, occurred_at, id
FROM accounts.purchase;

INSERT INTO accounts.purchase_document_line
    (branch_id, document_id, id, position, product_id, fineness, physical_grams, metal_grams, cost, piece_id)
SELECT p.branch_id, p.id, p.id, 1, i.product_id, i.fineness, i.physical_grams, i.metal_grams, p.cost, i.id
FROM accounts.purchase p JOIN inventory.piece i ON (i.branch_id, i.id) = (p.branch_id, p.piece_id);

CREATE TABLE accounts.purchase_return (
    branch_id bigint NOT NULL,
    id uuid NOT NULL,
    purchase_id uuid NOT NULL,
    line_id uuid NOT NULL,
    piece_id bigint NOT NULL,
    actor_subject text NOT NULL CHECK (btrim(actor_subject) <> ''),
    occurred_at timestamptz NOT NULL,
    PRIMARY KEY (branch_id, id),
    UNIQUE (branch_id, id, purchase_id),
    UNIQUE (branch_id, id, piece_id),
    UNIQUE (branch_id, purchase_id, line_id),
    FOREIGN KEY (branch_id, purchase_id) REFERENCES accounts.purchase (branch_id, id),
    FOREIGN KEY (branch_id, purchase_id, line_id, piece_id)
        REFERENCES accounts.purchase_document_line (branch_id, document_id, id, piece_id)
);

ALTER TABLE accounts.entry
    DROP CONSTRAINT entry_check2,
    ADD COLUMN purchase_return_id uuid,
    ADD FOREIGN KEY (branch_id, purchase_return_id, purchase_id)
        REFERENCES accounts.purchase_return (branch_id, id, purchase_id),
    ADD CHECK (
        ((kind = 'opening' AND num_nonnulls(purchase_id, sale_id, settlement_id, refund_id) = 0)
        OR (kind = 'purchase' AND is_debit AND purchase_id IS NOT NULL AND id = purchase_id
            AND num_nonnulls(sale_id, settlement_id, refund_id) = 0)
        OR (kind = 'sale' AND is_debit AND sale_id IS NOT NULL AND id = sale_id
            AND num_nonnulls(purchase_id, settlement_id, refund_id) = 0)
        OR (kind = 'settlement' AND NOT is_debit AND settlement_id IS NOT NULL AND id = settlement_id
            AND num_nonnulls(purchase_id, sale_id) = 1 AND refund_id IS NULL)
        OR (kind = 'refund' AND NOT is_debit AND sale_id IS NOT NULL AND refund_id IS NOT NULL AND id = refund_id
            AND num_nonnulls(purchase_id, settlement_id) = 0)) AND purchase_return_id IS NULL
        OR (kind = 'supplier_return' AND NOT is_debit AND purchase_id IS NOT NULL
            AND purchase_return_id IS NOT NULL AND id = purchase_return_id
            AND num_nonnulls(sale_id, settlement_id, refund_id) = 0)
    );

ALTER TABLE inventory.piece
    ADD COLUMN supplier_returned boolean NOT NULL DEFAULT false,
    ADD CHECK (NOT supplier_returned OR active_sale_id IS NULL);

ALTER TABLE inventory.stock_movement
    DROP CONSTRAINT stock_movement_check,
    ADD COLUMN purchase_return_id uuid,
    ADD FOREIGN KEY (branch_id, purchase_return_id, piece_id) REFERENCES accounts.purchase_return (branch_id, id, piece_id),
    ADD CHECK (
        (kind = 'received' AND sale_id IS NULL AND purchase_return_id IS NULL)
        OR (kind IN ('sold', 'returned') AND sale_id IS NOT NULL AND purchase_return_id IS NULL)
        OR (kind = 'supplier_returned' AND sale_id IS NULL AND purchase_return_id IS NOT NULL)
    );
CREATE UNIQUE INDEX stock_supplier_return_once ON inventory.stock_movement (branch_id, piece_id)
    WHERE kind = 'supplier_returned';

ALTER TABLE accounts.purchase_document ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounts.purchase_document_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounts.purchase_return ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON accounts.purchase_document, accounts.purchase_document_line, accounts.purchase_return TO bilsoft_app;
GRANT UPDATE (supplier_id, cash_amount, status, revision, purchase_id) ON accounts.purchase_document TO bilsoft_app;
GRANT UPDATE (piece_id), DELETE ON accounts.purchase_document_line TO bilsoft_app;
GRANT UPDATE (supplier_returned) ON inventory.piece TO bilsoft_app;

CREATE FUNCTION accounts.purchase_document_access(p_branch bigint, p_write boolean) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
    SELECT p_branch::text = current_setting('pricing.branch_id', true)
       AND EXISTS (SELECT FROM pricing.branch_membership m
                   WHERE m.branch_id = p_branch AND m.subject = current_setting('pricing.auth_subject', true)
                     AND (NOT p_write OR m.can_manage_purchases AND m.can_receive_stock))
$$;
REVOKE ALL ON FUNCTION accounts.purchase_document_access(bigint, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION accounts.purchase_document_access(bigint, boolean) TO bilsoft_app;

CREATE POLICY document_read ON accounts.purchase_document FOR SELECT TO bilsoft_app
    USING (accounts.purchase_document_access(branch_id, false));
CREATE POLICY document_insert ON accounts.purchase_document FOR INSERT TO bilsoft_app
    WITH CHECK (accounts.purchase_document_access(branch_id, true)
                AND actor_subject = current_setting('pricing.auth_subject', true)
                AND (status = 'draft' OR (status = 'received' AND EXISTS (
                    SELECT FROM accounts.purchase p
                    WHERE (p.branch_id, p.id, p.actor_subject) = (purchase_document.branch_id, purchase_document.id,
                        purchase_document.actor_subject)))));
CREATE POLICY document_update ON accounts.purchase_document FOR UPDATE TO bilsoft_app
    USING (accounts.purchase_document_access(branch_id, true) AND status IN ('draft', 'approved'))
    WITH CHECK (accounts.purchase_document_access(branch_id, true));
CREATE POLICY document_line_read ON accounts.purchase_document_line FOR SELECT TO bilsoft_app
    USING (accounts.purchase_document_access(branch_id, false));
CREATE POLICY document_line_insert ON accounts.purchase_document_line FOR INSERT TO bilsoft_app
    WITH CHECK (accounts.purchase_document_access(branch_id, true) AND EXISTS (
        SELECT FROM accounts.purchase_document d WHERE (d.branch_id, d.id) = (purchase_document_line.branch_id,
            purchase_document_line.document_id) AND ((d.status = 'draft' AND purchase_document_line.piece_id IS NULL)
                OR (d.status = 'received' AND purchase_document_line.position = 1 AND EXISTS (
                    SELECT FROM accounts.purchase p WHERE (p.branch_id, p.id, p.piece_id) = (d.branch_id, d.id,
                        purchase_document_line.piece_id) AND p.actor_subject = current_setting('pricing.auth_subject', true))))));
CREATE POLICY document_line_delete ON accounts.purchase_document_line FOR DELETE TO bilsoft_app
    USING (accounts.purchase_document_access(branch_id, true) AND piece_id IS NULL AND EXISTS (
        SELECT FROM accounts.purchase_document d WHERE (d.branch_id, d.id) = (purchase_document_line.branch_id,
            purchase_document_line.document_id) AND d.status = 'draft'));
CREATE POLICY document_line_receive ON accounts.purchase_document_line FOR UPDATE TO bilsoft_app
    USING (accounts.purchase_document_access(branch_id, true) AND piece_id IS NULL AND EXISTS (
        SELECT FROM accounts.purchase_document d WHERE (d.branch_id, d.id) = (purchase_document_line.branch_id,
            purchase_document_line.document_id) AND d.status = 'approved'))
    WITH CHECK (accounts.purchase_document_access(branch_id, true) AND piece_id IS NOT NULL);
CREATE POLICY purchase_return_read ON accounts.purchase_return FOR SELECT TO bilsoft_app
    USING (accounts.purchase_document_access(branch_id, false));
CREATE POLICY purchase_return_write ON accounts.purchase_return FOR INSERT TO bilsoft_app
    WITH CHECK (accounts.purchase_document_access(branch_id, true)
        AND actor_subject = current_setting('pricing.auth_subject', true)
        AND EXISTS (SELECT FROM inventory.piece p WHERE (p.branch_id, p.id) = (purchase_return.branch_id, purchase_return.piece_id)
                    AND p.active_sale_id IS NULL AND NOT p.supplier_returned));

ALTER POLICY piece_commerce_update ON inventory.piece
    USING (branch_id::text = current_setting('pricing.branch_id', true) AND NOT supplier_returned
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = piece.branch_id
                    AND CASE WHEN piece.active_sale_id IS NULL THEN m.can_create_sale ELSE m.can_return_sale END))
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true) AND NOT supplier_returned
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = piece.branch_id
                    AND CASE WHEN piece.active_sale_id IS NULL THEN m.can_return_sale ELSE m.can_create_sale END));
CREATE POLICY piece_supplier_return ON inventory.piece FOR UPDATE TO bilsoft_app
    USING (accounts.purchase_document_access(branch_id, true) AND active_sale_id IS NULL AND NOT supplier_returned
        AND EXISTS (SELECT FROM accounts.purchase_return r WHERE (r.branch_id, r.piece_id) = (piece.branch_id, piece.id)))
    WITH CHECK (accounts.purchase_document_access(branch_id, true) AND active_sale_id IS NULL AND supplier_returned
        AND EXISTS (SELECT FROM accounts.purchase_return r WHERE (r.branch_id, r.piece_id) = (piece.branch_id, piece.id)));

CREATE POLICY supplier_return_stock_write ON inventory.stock_movement FOR INSERT TO bilsoft_app
    WITH CHECK (accounts.purchase_document_access(branch_id, true) AND kind = 'supplier_returned'
                AND actor_subject = current_setting('pricing.auth_subject', true));
CREATE POLICY supplier_return_entry_write ON accounts.entry FOR INSERT TO bilsoft_app
    WITH CHECK (accounts.purchase_document_access(branch_id, true) AND kind = 'supplier_return'
                AND actor_subject = current_setting('pricing.auth_subject', true));

COMMIT;
