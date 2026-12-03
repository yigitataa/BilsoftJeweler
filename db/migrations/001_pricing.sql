\set ON_ERROR_STOP on
BEGIN;
-- Bu uygulamaya ayrılmış veritabanında genel bağlantı ve geçici tablo izinlerini kısıtla.
REVOKE CONNECT, TEMPORARY ON DATABASE :"DBNAME" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"DBNAME" TO bilsoft_app;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA pricing;

-- İşletmenin şubesini ve kamu adresinde kullanılan benzersiz slug değerini saklar.
CREATE TABLE pricing.branch (
    id bigint PRIMARY KEY CHECK (id > 0),
    business_id uuid NOT NULL,
    slug text NOT NULL UNIQUE CHECK (slug <> '')
);

-- The first flow has one symbol, unit and direction per branch.
-- Her şubede bir gözlem zamanı bir kur kaydına karşılık gelir. Teslim zamanı ve pozitif ham kur saklanır.
CREATE TABLE pricing.rate_snapshot (
    branch_id bigint NOT NULL REFERENCES pricing.branch,
    observed_at timestamptz NOT NULL CHECK (isfinite(observed_at)),
    received_at timestamptz NOT NULL CHECK (isfinite(received_at) AND received_at >= observed_at),
    raw_amount numeric NOT NULL CHECK (raw_amount > 0 AND raw_amount < 'Infinity'::numeric),
    PRIMARY KEY (branch_id, observed_at)
);

-- Makas değişiklikleri şube içinde sürüm ekler. Bileşik anahtar kuralı aynı şubenin yayınına bağlar.
CREATE TABLE pricing.price_rule (
    branch_id bigint NOT NULL REFERENCES pricing.branch,
    version bigint NOT NULL CHECK (version > 0),
    spread numeric NOT NULL CHECK (spread > -1 AND spread < 'Infinity'::numeric),
    PRIMARY KEY (branch_id, version)
);

-- Şube başına tek güncel satış tutarı. Kural ve snapshot yabancı anahtarları aynı şubeye aittir.
CREATE TABLE pricing.current_publication (
    branch_id bigint PRIMARY KEY REFERENCES pricing.branch,
    version bigint NOT NULL CHECK (version > 0),
    rule_version bigint NOT NULL,
    snapshot_observed_at timestamptz NOT NULL,
    amount numeric NOT NULL CHECK (amount > 0 AND amount < 'Infinity'::numeric),
    FOREIGN KEY (branch_id, rule_version) REFERENCES pricing.price_rule,
    FOREIGN KEY (branch_id, snapshot_observed_at) REFERENCES pricing.rate_snapshot
);

-- Makas değişiminin önceki ve yeni kural sürümlerini, yayın sürümünü ve DB zamanını tutar.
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
-- Uygulama rolü fiyat satırlarına işlemde ayarlanan şube kimliği üzerinden erişir.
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

-- Uygulama rolüne günlük okuma, yayın ve kural işlemleri için gerekli izinleri ver.
GRANT USAGE ON SCHEMA pricing TO bilsoft_app;
GRANT SELECT ON pricing.branch TO bilsoft_app;
GRANT SELECT, INSERT ON pricing.rate_snapshot, pricing.price_rule TO bilsoft_app;
GRANT SELECT, INSERT, UPDATE ON pricing.current_publication TO bilsoft_app;
GRANT INSERT ON pricing.rule_audit TO bilsoft_app;
COMMIT;
