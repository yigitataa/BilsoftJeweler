\set ON_ERROR_STOP on
BEGIN;
ALTER TABLE pricing.branch ADD COLUMN stream_version bigint NOT NULL DEFAULT 0;

GRANT SELECT (stream_version) ON pricing.branch TO bilsoft_app;

-- Satırlar aynı işlem içinde değişir. Geri alınan yazı sürüm tüketmez.
CREATE FUNCTION pricing.bump_stream_version() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    UPDATE pricing.branch SET stream_version = stream_version + 1 WHERE id = NEW.branch_id;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION pricing.bump_stream_version() FROM PUBLIC;

CREATE TRIGGER stream_publication AFTER INSERT OR UPDATE ON pricing.current_publication
    FOR EACH ROW EXECUTE FUNCTION pricing.bump_stream_version();
CREATE TRIGGER stream_quote AFTER INSERT OR UPDATE ON pricing.market_quote
    FOR EACH ROW EXECUTE FUNCTION pricing.bump_stream_version();
CREATE TRIGGER stream_manual AFTER INSERT ON pricing.market_manual
    FOR EACH ROW EXECUTE FUNCTION pricing.bump_stream_version();
CREATE TRIGGER stream_selection AFTER INSERT OR UPDATE ON pricing.market_selection
    FOR EACH ROW EXECUTE FUNCTION pricing.bump_stream_version();
COMMIT;
