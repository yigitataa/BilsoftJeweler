\set ON_ERROR_STOP on
BEGIN;

CREATE TABLE pricing.market_quote (
    branch_id bigint NOT NULL REFERENCES pricing.branch,
    symbol text NOT NULL,
    direction text NOT NULL CHECK (direction IN ('BUY', 'SELL')),
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    amount numeric(18,2) NOT NULL CHECK (amount BETWEEN 0.01 AND 9999999999999999.99),
    observed_at timestamptz NOT NULL CHECK (isfinite(observed_at)),
    received_at timestamptz NOT NULL CHECK (isfinite(received_at) AND received_at >= observed_at),
    PRIMARY KEY (branch_id, symbol, direction),
    CHECK (symbol IN ('XAG_GRAM', 'USD_TRY', 'EUR_TRY') OR
        (symbol = 'XAU_FINE_GRAM' AND direction = 'BUY'))
);

-- Her sürüm ayrı bir denetim satırıdır. Yalnız son sürüm etkin olabilir.
CREATE TABLE pricing.market_manual (
    branch_id bigint NOT NULL REFERENCES pricing.branch,
    symbol text NOT NULL CHECK (symbol IN
        ('XAU_FINE_GRAM', 'XAU_QUARTER', 'XAU_HALF', 'XAU_FULL', 'XAG_GRAM', 'USD_TRY', 'EUR_TRY')),
    direction text NOT NULL CHECK (direction IN ('BUY', 'SELL')),
    version bigint NOT NULL CHECK (version > 0),
    amount numeric(18,2) NOT NULL CHECK (amount BETWEEN 0.01 AND 9999999999999999.99),
    reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
    changed_by text NOT NULL CHECK (btrim(changed_by) <> ''),
    changed_at timestamptz NOT NULL CHECK (isfinite(changed_at)),
    expires_at timestamptz NOT NULL CHECK (isfinite(expires_at) AND expires_at > changed_at),
    PRIMARY KEY (branch_id, symbol, direction, version)
);

CREATE TABLE pricing.market_selection (
    branch_id bigint PRIMARY KEY REFERENCES pricing.branch,
    version bigint NOT NULL CHECK (version > 0),
    symbols text[] NOT NULL CHECK (symbols <@ ARRAY[
        'XAU_FINE_GRAM', 'XAU_QUARTER', 'XAU_HALF', 'XAU_FULL', 'XAG_GRAM', 'USD_TRY', 'EUR_TRY'])
);

DO $$
DECLARE
    relation text;
BEGIN
    FOREACH relation IN ARRAY ARRAY['market_quote', 'market_manual', 'market_selection']
    LOOP
        EXECUTE format('ALTER TABLE pricing.%I ENABLE ROW LEVEL SECURITY', relation);
        EXECUTE format('CREATE POLICY branch_scope ON pricing.%I TO bilsoft_app
            USING (branch_id::text = current_setting(''pricing.branch_id'', true))', relation);
        EXECUTE format('CREATE POLICY member_scope ON pricing.%I AS RESTRICTIVE TO bilsoft_app
            USING (NULLIF(current_setting(''pricing.auth_subject'', true), '''') IS NULL OR EXISTS (
                SELECT FROM pricing.branch_membership m WHERE m.branch_id = %I.branch_id
            ))
            WITH CHECK (NULLIF(current_setting(''pricing.auth_subject'', true), '''') IS NULL OR EXISTS (
                SELECT FROM pricing.branch_membership m WHERE m.branch_id = %I.branch_id AND m.can_manage_price_rule
            ))', relation, relation, relation);
    END LOOP;
END;
$$;

CREATE POLICY manual_actor ON pricing.market_manual AS RESTRICTIVE FOR INSERT TO bilsoft_app
    WITH CHECK (changed_by = current_setting('pricing.auth_subject', true));
GRANT SELECT (branch_id, symbol, direction, version, amount, changed_at, expires_at)
    ON pricing.market_manual TO bilsoft_app;
GRANT INSERT ON pricing.market_manual TO bilsoft_app;
GRANT SELECT, INSERT, UPDATE ON pricing.market_quote, pricing.market_selection TO bilsoft_app;
COMMIT;
