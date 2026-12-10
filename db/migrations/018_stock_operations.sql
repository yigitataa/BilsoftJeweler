\set ON_ERROR_STOP on
BEGIN;

CREATE SCHEMA stock_ops;

-- Keep each branch's historical piece references. Every occurrence of the same physical piece uses the root barcode.
ALTER TABLE inventory.piece DROP CONSTRAINT piece_barcode_key,
    DROP COLUMN barcode,
    ADD COLUMN origin_id bigint REFERENCES inventory.piece(id),
    ADD COLUMN custody text NOT NULL DEFAULT 'stock' CHECK (custody IN ('stock', 'missing', 'in_transit', 'transferred')),
    ADD COLUMN sellable boolean GENERATED ALWAYS AS (active_sale_id IS NULL AND NOT supplier_returned AND custody = 'stock') STORED,
    ADD CHECK (custody = 'stock' OR (active_sale_id IS NULL AND NOT supplier_returned)),
    ADD CHECK (origin_id IS NULL OR origin_id < id);
ALTER TABLE inventory.piece ADD COLUMN barcode text GENERATED ALWAYS AS (
    'BK-D' || lpad(COALESCE(origin_id, id)::text,
      greatest(6, ((length(COALESCE(origin_id, id)::text) + 1) / 2) * 2), '0')
) STORED;
CREATE UNIQUE INDEX piece_live_identity ON inventory.piece (COALESCE(origin_id, id)) WHERE custody <> 'transferred';
CREATE INDEX piece_lookup_barcode ON inventory.piece (branch_id, barcode, id DESC);
CREATE INDEX piece_live_barcode ON inventory.piece (barcode) WHERE custody <> 'transferred';

CREATE FUNCTION stock_ops.same_business(source bigint, destination bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT EXISTS (SELECT FROM pricing.branch a JOIN pricing.branch b USING (business_id)
        JOIN pricing.branch_membership ma ON ma.branch_id = a.id
        JOIN pricing.branch_membership mb ON mb.branch_id = b.id AND mb.subject = ma.subject
        WHERE a.id = source AND b.id = destination AND a.id <> b.id
          AND ma.subject = current_setting('pricing.auth_subject', true))
$$;

CREATE FUNCTION stock_ops.other_branch_barcode(source bigint, code text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT EXISTS (SELECT FROM inventory.piece i
        JOIN pricing.branch b ON b.id = i.branch_id
        JOIN pricing.branch a ON a.business_id = b.business_id AND a.id = source
        JOIN pricing.branch_membership m ON m.branch_id = a.id
        WHERE m.subject = current_setting('pricing.auth_subject', true)
          AND source::text = current_setting('pricing.branch_id', true)
          AND i.branch_id <> source AND i.barcode = code AND i.custody <> 'transferred')
$$;

CREATE TABLE stock_ops.count_session (
    branch_id bigint NOT NULL REFERENCES pricing.branch,
    id uuid NOT NULL,
    movement_cutoff bigint NOT NULL CHECK (movement_cutoff >= 0),
    started_by text NOT NULL,
    started_at timestamptz NOT NULL,
    finished_by text,
    finished_at timestamptz,
    applied_by text,
    applied_at timestamptz,
    reason text,
    result jsonb,
    PRIMARY KEY (branch_id, id),
    CHECK ((finished_at IS NULL) = (finished_by IS NULL)),
    CHECK ((applied_at IS NULL) = (applied_by IS NULL) AND (applied_at IS NULL) = (result IS NULL)),
    CHECK ((applied_at IS NULL AND reason IS NULL) OR
           (applied_at IS NOT NULL AND finished_at IS NOT NULL AND reason IS NOT NULL AND length(btrim(reason)) BETWEEN 1 AND 240))
);
CREATE UNIQUE INDEX count_active ON stock_ops.count_session (branch_id) WHERE applied_at IS NULL;

CREATE TABLE stock_ops.count_expected (
    branch_id bigint NOT NULL,
    session_id uuid NOT NULL,
    piece_id bigint NOT NULL,
    PRIMARY KEY (branch_id, session_id, piece_id),
    FOREIGN KEY (branch_id, session_id) REFERENCES stock_ops.count_session (branch_id, id),
    FOREIGN KEY (branch_id, piece_id) REFERENCES inventory.piece (branch_id, id)
);

CREATE TABLE stock_ops.count_scan (
    branch_id bigint NOT NULL,
    session_id uuid NOT NULL,
    barcode text NOT NULL CHECK (length(barcode) BETWEEN 1 AND 80),
    piece_id bigint,
    issue text CHECK (issue IN ('invalid_barcode', 'unknown_barcode', 'other_branch')),
    actor text NOT NULL,
    scanned_at timestamptz NOT NULL,
    PRIMARY KEY (branch_id, session_id, barcode),
    FOREIGN KEY (branch_id, session_id) REFERENCES stock_ops.count_session (branch_id, id),
    FOREIGN KEY (branch_id, piece_id) REFERENCES inventory.piece (branch_id, id),
    CHECK ((issue IS NULL) = (piece_id IS NOT NULL))
);

CREATE TABLE stock_ops.count_review (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    branch_id bigint NOT NULL,
    session_id uuid NOT NULL,
    barcode text NOT NULL,
    version text NOT NULL,
    decision text NOT NULL CHECK (decision IN ('keep', 'missing', 'found')),
    reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 240),
    actor text NOT NULL,
    reviewed_at timestamptz NOT NULL,
    FOREIGN KEY (branch_id, session_id) REFERENCES stock_ops.count_session (branch_id, id)
);

CREATE INDEX count_reviews_by_code ON stock_ops.count_review (branch_id, session_id, barcode, id DESC);

CREATE TABLE stock_ops.transfer (
    source_id bigint NOT NULL REFERENCES pricing.branch,
    target_id bigint NOT NULL REFERENCES pricing.branch,
    id uuid NOT NULL,
    input_hash text NOT NULL,
    created_by text NOT NULL,
    created_at timestamptz NOT NULL,
    sent_by text,
    sent_at timestamptz,
    received_by text,
    received_at timestamptz,
    PRIMARY KEY (source_id, id),
    UNIQUE (source_id, target_id, id),
    CHECK (source_id <> target_id),
    CHECK ((sent_at IS NULL) = (sent_by IS NULL)),
    CHECK ((received_at IS NULL) = (received_by IS NULL)),
    CHECK (received_at IS NULL OR sent_at IS NOT NULL)
);
CREATE INDEX transfer_target ON stock_ops.transfer (target_id, created_at DESC);

CREATE TABLE stock_ops.transfer_line (
    source_id bigint NOT NULL,
    target_id bigint NOT NULL,
    transfer_id uuid NOT NULL,
    source_piece_id bigint NOT NULL,
    target_piece_id bigint,
    PRIMARY KEY (source_id, transfer_id, source_piece_id),
    UNIQUE (target_id, target_piece_id),
    FOREIGN KEY (source_id, target_id, transfer_id) REFERENCES stock_ops.transfer (source_id, target_id, id),
    FOREIGN KEY (source_id, source_piece_id) REFERENCES inventory.piece (branch_id, id),
    FOREIGN KEY (target_id, target_piece_id) REFERENCES inventory.piece (branch_id, id)
);

ALTER TABLE inventory.stock_movement DROP CONSTRAINT stock_movement_check,
    ADD COLUMN count_id uuid,
    ADD COLUMN transfer_id uuid,
    ADD COLUMN transfer_source_id bigint,
    ADD COLUMN reason text,
    ADD FOREIGN KEY (branch_id, count_id) REFERENCES stock_ops.count_session (branch_id, id),
    ADD FOREIGN KEY (transfer_source_id, transfer_id) REFERENCES stock_ops.transfer (source_id, id),
    ADD CHECK (
        (kind = 'received' AND num_nonnulls(sale_id, purchase_return_id, count_id, transfer_id) = 0)
        OR (kind IN ('sold', 'returned') AND sale_id IS NOT NULL AND num_nonnulls(purchase_return_id, count_id, transfer_id) = 0)
        OR (kind = 'supplier_returned' AND purchase_return_id IS NOT NULL AND num_nonnulls(sale_id, count_id, transfer_id) = 0)
        OR (kind IN ('count_out', 'count_in') AND count_id IS NOT NULL AND reason IS NOT NULL
            AND length(btrim(reason)) BETWEEN 1 AND 240 AND num_nonnulls(sale_id, purchase_return_id, transfer_id) = 0)
        OR (kind IN ('transfer_out', 'transfer_in') AND transfer_id IS NOT NULL
            AND num_nonnulls(sale_id, purchase_return_id, count_id) = 0)
    ),
    ADD CHECK ((transfer_id IS NULL) = (transfer_source_id IS NULL));
CREATE UNIQUE INDEX movement_count_once ON inventory.stock_movement (branch_id, count_id, piece_id) WHERE count_id IS NOT NULL;
CREATE UNIQUE INDEX movement_transfer_once ON inventory.stock_movement (branch_id, transfer_source_id, transfer_id, piece_id)
    WHERE transfer_id IS NOT NULL;
CREATE INDEX movement_piece_version ON inventory.stock_movement (branch_id, piece_id, id DESC);

CREATE TABLE stock_ops.import_package (
    branch_id bigint NOT NULL REFERENCES pricing.branch,
    id uuid NOT NULL,
    fingerprint text NOT NULL,
    preview jsonb NOT NULL,
    actor text NOT NULL,
    applied_at timestamptz NOT NULL,
    PRIMARY KEY (branch_id, id),
    UNIQUE (branch_id, fingerprint)
);

CREATE TABLE stock_ops.import_line (
    branch_id bigint NOT NULL,
    package_id uuid NOT NULL,
    kind text NOT NULL,
    line_number integer NOT NULL CHECK (line_number >= 2),
    source_key text NOT NULL,
    created boolean NOT NULL,
    product_id uuid,
    piece_id bigint,
    day_id uuid,
    party_id uuid,
    entry_id uuid,
    PRIMARY KEY (branch_id, package_id, kind, line_number),
    FOREIGN KEY (branch_id, package_id) REFERENCES stock_ops.import_package (branch_id, id),
    FOREIGN KEY (branch_id, product_id) REFERENCES inventory.product (branch_id, id),
    FOREIGN KEY (branch_id, piece_id) REFERENCES inventory.piece (branch_id, id),
    FOREIGN KEY (branch_id, day_id) REFERENCES cash.register_day (branch_id, id),
    FOREIGN KEY (branch_id, entry_id, party_id) REFERENCES accounts.entry (branch_id, id, party_id),
    CHECK (
        (kind = 'products' AND product_id IS NOT NULL AND num_nonnulls(piece_id, day_id, party_id, entry_id) = 0)
        OR (kind = 'pieces' AND piece_id IS NOT NULL AND num_nonnulls(product_id, day_id, party_id, entry_id) = 0)
        OR (kind = 'cash' AND day_id IS NOT NULL AND num_nonnulls(product_id, piece_id, party_id, entry_id) = 0)
        OR (kind = 'accounts' AND party_id IS NOT NULL AND entry_id IS NOT NULL AND num_nonnulls(product_id, piece_id, day_id) = 0)
    )
);
CREATE UNIQUE INDEX import_stock_key ON stock_ops.import_line (branch_id, source_key) WHERE kind = 'pieces' AND created;

REVOKE ALL ON FUNCTION stock_ops.same_business(bigint, bigint), stock_ops.other_branch_barcode(bigint, text) FROM PUBLIC;
GRANT USAGE ON SCHEMA stock_ops TO bilsoft_app;
GRANT EXECUTE ON FUNCTION stock_ops.same_business(bigint, bigint), stock_ops.other_branch_barcode(bigint, text) TO bilsoft_app;

GRANT SELECT, INSERT ON ALL TABLES IN SCHEMA stock_ops TO bilsoft_app;
GRANT UPDATE (finished_by, finished_at, applied_by, applied_at, reason, result) ON stock_ops.count_session TO bilsoft_app;
GRANT UPDATE (sent_by, sent_at, received_by, received_at) ON stock_ops.transfer TO bilsoft_app;
GRANT UPDATE (target_piece_id) ON stock_ops.transfer_line TO bilsoft_app;
GRANT UPDATE (custody) ON inventory.piece TO bilsoft_app;

DO $$
DECLARE
    relation text;
    permit text;
BEGIN
    FOREACH relation IN ARRAY ARRAY['count_session', 'count_expected', 'count_scan', 'count_review', 'import_package', 'import_line'] LOOP
        permit := CASE WHEN relation IN ('import_package', 'import_line') THEN
            'm.can_receive_stock AND m.can_write_catalog AND m.can_open_cash AND m.can_manage_accounts'
            WHEN relation = 'count_review' THEN 'm.can_receive_stock AND m.can_write_catalog'
            ELSE 'm.can_receive_stock' END;
        EXECUTE format('ALTER TABLE stock_ops.%I ENABLE ROW LEVEL SECURITY', relation);
        EXECUTE format('CREATE POLICY branch_read ON stock_ops.%I FOR SELECT TO bilsoft_app
            USING (branch_id::text = current_setting(''pricing.branch_id'', true)
                   AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = %I.branch_id))', relation, relation);
        EXECUTE format('CREATE POLICY branch_insert ON stock_ops.%I FOR INSERT TO bilsoft_app
            WITH CHECK (branch_id::text = current_setting(''pricing.branch_id'', true)
                        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = %I.branch_id AND (%s)))',
                       relation, relation, permit);
    END LOOP;
    FOREACH relation IN ARRAY ARRAY['transfer', 'transfer_line'] LOOP
        EXECUTE format('ALTER TABLE stock_ops.%I ENABLE ROW LEVEL SECURITY', relation);
        EXECUTE format('CREATE POLICY branch_read ON stock_ops.%I FOR SELECT TO bilsoft_app
            USING (current_setting(''pricing.branch_id'', true) IN (source_id::text, target_id::text)
                AND stock_ops.same_business(source_id, target_id))', relation);
        EXECUTE format('CREATE POLICY branch_insert ON stock_ops.%I FOR INSERT TO bilsoft_app
            WITH CHECK (source_id::text = current_setting(''pricing.branch_id'', true)
                AND stock_ops.same_business(source_id, target_id)
                AND 2 = (SELECT count(*) FROM pricing.branch_membership m WHERE m.branch_id IN (source_id, target_id)
                         AND m.can_receive_stock AND m.can_write_catalog))', relation);
        EXECUTE format('CREATE POLICY branch_update ON stock_ops.%I FOR UPDATE TO bilsoft_app
            USING (current_setting(''pricing.branch_id'', true) IN (source_id::text, target_id::text)
                AND stock_ops.same_business(source_id, target_id)
                AND 2 = (SELECT count(*) FROM pricing.branch_membership m WHERE m.branch_id IN (source_id, target_id)
                         AND m.can_receive_stock AND m.can_write_catalog))', relation);
    END LOOP;
END $$;

CREATE POLICY count_write ON stock_ops.count_session FOR UPDATE TO bilsoft_app
    USING (branch_id::text = current_setting('pricing.branch_id', true)
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = count_session.branch_id AND m.can_receive_stock))
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
        AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = count_session.branch_id
                    AND m.can_receive_stock AND (applied_at IS NULL OR m.can_write_catalog)));

CREATE FUNCTION stock_ops.transfer_origin_allowed(destination bigint, root bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT EXISTS (SELECT FROM stock_ops.transfer_line l
        JOIN stock_ops.transfer t ON (t.source_id,t.id) = (l.source_id,l.transfer_id)
        JOIN inventory.piece i ON (i.branch_id,i.id) = (l.source_id,l.source_piece_id)
        WHERE l.target_id = destination AND COALESCE(i.origin_id,i.id) = root
          AND i.custody = 'transferred' AND l.target_piece_id IS NULL
          AND t.sent_at IS NOT NULL AND t.received_at IS NULL
          AND stock_ops.same_business(l.source_id,l.target_id)
          AND 2 = (SELECT count(*) FROM pricing.branch_membership m
                   WHERE m.branch_id IN (l.source_id,l.target_id) AND m.can_write_catalog AND m.can_receive_stock
                        AND m.subject = current_setting('pricing.auth_subject', true)))
$$;
REVOKE ALL ON FUNCTION stock_ops.transfer_origin_allowed(bigint, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION stock_ops.transfer_origin_allowed(bigint, bigint) TO bilsoft_app;

ALTER POLICY piece_member_write ON inventory.piece WITH CHECK (
    branch_id::text = current_setting('pricing.branch_id', true)
    AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = piece.branch_id AND m.can_receive_stock)
    AND custody = 'stock' AND (origin_id IS NULL OR stock_ops.transfer_origin_allowed(branch_id, origin_id)));

CREATE POLICY stock_operations_update ON inventory.piece FOR UPDATE TO bilsoft_app
    USING (branch_id::text = current_setting('pricing.branch_id', true) AND active_sale_id IS NULL AND NOT supplier_returned
        AND EXISTS (SELECT FROM pricing.branch_membership m
                    WHERE m.branch_id = piece.branch_id AND m.can_receive_stock AND m.can_write_catalog))
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true) AND active_sale_id IS NULL AND NOT supplier_returned
        AND EXISTS (SELECT FROM pricing.branch_membership m
                    WHERE m.branch_id = piece.branch_id AND m.can_receive_stock AND m.can_write_catalog));
CREATE POLICY stock_operations_movement ON inventory.stock_movement FOR INSERT TO bilsoft_app
    WITH CHECK (branch_id::text = current_setting('pricing.branch_id', true)
        AND actor_subject = current_setting('pricing.auth_subject', true)
        AND kind IN ('count_out', 'count_in', 'transfer_out', 'transfer_in')
        AND EXISTS (SELECT FROM pricing.branch_membership m
                    WHERE m.branch_id = stock_movement.branch_id AND m.can_receive_stock AND m.can_write_catalog));

COMMIT;
