\set ON_ERROR_STOP on
BEGIN;

CREATE SCHEMA documents;

CREATE TABLE documents.customer_profile (
    branch_id bigint NOT NULL,
    party_id uuid NOT NULL,
    profile jsonb NOT NULL,
    PRIMARY KEY (branch_id, party_id),
    FOREIGN KEY (branch_id, party_id) REFERENCES accounts.party (branch_id, id)
);

CREATE TABLE documents.branch_settings (
    branch_id bigint PRIMARY KEY REFERENCES pricing.branch,
    settings jsonb NOT NULL
);

CREATE TABLE documents.outgoing (
    branch_id bigint NOT NULL,
    sale_id uuid NOT NULL,
    id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('invoice', 'archive')),
    state text NOT NULL CHECK (state IN ('draft', 'uncertain', 'failed', 'sent', 'cancelled', 'refunded')),
    snapshot jsonb NOT NULL,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    provider_number text,
    error_code text,
    refund_id uuid,
    PRIMARY KEY (branch_id, sale_id),
    UNIQUE (branch_id, id),
    UNIQUE (branch_id, provider_number),
    FOREIGN KEY (branch_id, sale_id) REFERENCES sales.sale (branch_id, id),
    FOREIGN KEY (branch_id, refund_id, sale_id) REFERENCES sales.refund (branch_id, id, sale_id),
    CHECK ((state = 'refunded') = (refund_id IS NOT NULL)),
    CHECK (state NOT IN ('sent', 'refunded') OR provider_number IS NOT NULL)
);

-- The test provider has its own records and stable UUID lookup. Its results survive an API restart.
CREATE TABLE documents.synthetic_delivery (
    branch_id bigint NOT NULL,
    id uuid NOT NULL,
    number text NOT NULL,
    state text NOT NULL CHECK (state IN ('sent', 'cancelled', 'refunded')),
    PRIMARY KEY (branch_id, id),
    FOREIGN KEY (branch_id, id) REFERENCES documents.outgoing (branch_id, id)
);

CREATE TABLE documents.incoming (
    branch_id bigint NOT NULL,
    id uuid NOT NULL,
    number text NOT NULL,
    purchase_id uuid NOT NULL,
    supplier_id uuid NOT NULL,
    supplier_name text NOT NULL,
    amount numeric(14,2) NOT NULL CHECK (amount > 0),
    issue_date date NOT NULL,
    linked_at timestamptz NOT NULL,
    PRIMARY KEY (branch_id, id),
    UNIQUE (branch_id, purchase_id),
    UNIQUE (branch_id, supplier_id, number),
    FOREIGN KEY (branch_id, purchase_id) REFERENCES accounts.purchase_document (branch_id, id),
    FOREIGN KEY (branch_id, purchase_id, supplier_id) REFERENCES accounts.purchase (branch_id, id, supplier_id)
);

GRANT USAGE ON SCHEMA documents TO bilsoft_app;
GRANT SELECT ON documents.branch_settings TO bilsoft_app;
GRANT SELECT, INSERT, UPDATE ON documents.customer_profile TO bilsoft_app;
GRANT INSERT, UPDATE (settings) ON documents.branch_settings TO bilsoft_app;
GRANT SELECT, INSERT ON documents.outgoing, documents.synthetic_delivery, documents.incoming TO bilsoft_app;
GRANT UPDATE (state, updated_at, provider_number, error_code, refund_id) ON documents.outgoing TO bilsoft_app;
GRANT UPDATE (state) ON documents.synthetic_delivery TO bilsoft_app;

DO $$
DECLARE relation text;
BEGIN
    FOREACH relation IN ARRAY ARRAY['branch_settings', 'customer_profile', 'outgoing', 'synthetic_delivery', 'incoming']
    LOOP
        EXECUTE format('ALTER TABLE documents.%I ENABLE ROW LEVEL SECURITY', relation);
        EXECUTE format('CREATE POLICY member_read ON documents.%I FOR SELECT TO bilsoft_app USING (
            branch_id::text = current_setting(''pricing.branch_id'', true)
            AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = %I.branch_id AND %s))',
            relation, relation, CASE WHEN relation = 'branch_settings' THEN 'true' ELSE 'm.can_manage_accounts' END);
        EXECUTE format('CREATE POLICY manager_write ON documents.%I FOR ALL TO bilsoft_app USING (
            branch_id::text = current_setting(''pricing.branch_id'', true)
            AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = %I.branch_id AND m.can_manage_accounts))
            WITH CHECK (branch_id::text = current_setting(''pricing.branch_id'', true)
            AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = %I.branch_id AND m.can_manage_accounts))',
            relation, relation, relation);
    END LOOP;
END;
$$;

COMMIT;
