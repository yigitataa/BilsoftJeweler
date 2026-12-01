\set ON_ERROR_STOP on
BEGIN;
REVOKE CONNECT, TEMPORARY ON DATABASE :"DBNAME" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"DBNAME" TO bilsoft_app;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA pricing;

CREATE TABLE pricing.branch (
    id bigint PRIMARY KEY CHECK (id > 0),
    business_id uuid NOT NULL,
    slug text NOT NULL UNIQUE CHECK (slug <> '')
);

-- The first flow has one symbol, unit and direction per branch.
CREATE TABLE pricing.rate_snapshot (
    branch_id bigint NOT NULL REFERENCES pricing.branch,
    observed_at timestamptz NOT NULL CHECK (isfinite(observed_at)),
    received_at timestamptz NOT NULL CHECK (isfinite(received_at) AND received_at >= observed_at),
    raw_amount numeric NOT NULL CHECK (raw_amount > 0 AND raw_amount < 'Infinity'::numeric),
    PRIMARY KEY (branch_id, observed_at)
);

CREATE TABLE pricing.price_rule (
    branch_id bigint NOT NULL REFERENCES pricing.branch,
    version bigint NOT NULL CHECK (version > 0),
    spread numeric NOT NULL CHECK (spread > -1 AND spread < 'Infinity'::numeric),
    PRIMARY KEY (branch_id, version)
);

CREATE TABLE pricing.current_publication (
    branch_id bigint PRIMARY KEY REFERENCES pricing.branch,
    version bigint NOT NULL CHECK (version > 0),
    rule_version bigint NOT NULL,
    snapshot_observed_at timestamptz NOT NULL,
    amount numeric NOT NULL CHECK (amount > 0 AND amount < 'Infinity'::numeric),
    FOREIGN KEY (branch_id, rule_version) REFERENCES pricing.price_rule,
    FOREIGN KEY (branch_id, snapshot_observed_at) REFERENCES pricing.rate_snapshot
);

CREATE TABLE pricing.rule_audit (
    branch_id bigint NOT NULL,
    previous_rule_version bigint NOT NULL,
    rule_version bigint NOT NULL CHECK (rule_version = previous_rule_version + 1),
    publication_version bigint NOT NULL CHECK (publication_version > 0),
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (branch_id, rule_version),
    FOREIGN KEY (branch_id, previous_rule_version) REFERENCES pricing.price_rule,
    FOREIGN KEY (branch_id, rule_version) REFERENCES pricing.price_rule
);

-- The slug resolves through branch metadata. Price data requires transaction-local scope.
DO $$
DECLARE
    relation text;
BEGIN
    FOREACH relation IN ARRAY ARRAY['rate_snapshot', 'price_rule', 'current_publication', 'rule_audit']
    LOOP
        EXECUTE format('ALTER TABLE pricing.%I ENABLE ROW LEVEL SECURITY', relation);
        EXECUTE format('CREATE POLICY branch_scope ON pricing.%I TO bilsoft_app
            USING (branch_id::text = current_setting(''pricing.branch_id'', true))', relation);
    END LOOP;
END;
$$;

GRANT USAGE ON SCHEMA pricing TO bilsoft_app;
GRANT SELECT ON pricing.branch TO bilsoft_app;
GRANT SELECT, INSERT ON pricing.rate_snapshot, pricing.price_rule TO bilsoft_app;
GRANT SELECT, INSERT, UPDATE ON pricing.current_publication TO bilsoft_app;
GRANT INSERT ON pricing.rule_audit TO bilsoft_app;
COMMIT;
