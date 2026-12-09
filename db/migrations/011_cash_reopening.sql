\set ON_ERROR_STOP on
BEGIN;

ALTER TABLE cash.register_day
    ADD COLUMN reopen_count integer NOT NULL DEFAULT 0 CHECK (reopen_count >= 0);

CREATE TABLE cash.register_reopening (
    branch_id bigint NOT NULL,
    day_id uuid NOT NULL,
    sequence integer NOT NULL CHECK (sequence > 0),
    closed_at timestamptz NOT NULL CHECK (isfinite(closed_at)),
    closed_by text NOT NULL CHECK (btrim(closed_by) <> ''),
    counted_amount numeric(22,2) NOT NULL CHECK (counted_amount >= 0),
    expected_amount numeric(22,2) NOT NULL CHECK (expected_amount = counted_amount),
    card_amount numeric(22,2) NOT NULL CHECK (card_amount <> 'NaN'::numeric),
    reopened_at timestamptz NOT NULL CHECK (isfinite(reopened_at) AND reopened_at >= closed_at),
    reopened_by text NOT NULL CHECK (btrim(reopened_by) <> ''),
    PRIMARY KEY (branch_id, day_id, sequence),
    FOREIGN KEY (branch_id, day_id) REFERENCES cash.register_day (branch_id, id)
);

ALTER TABLE cash.register_reopening ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON cash.register_reopening TO bilsoft_app;
CREATE POLICY cash_reopening_member_read ON cash.register_reopening FOR SELECT TO bilsoft_app
    USING (branch_id::text = current_setting('pricing.branch_id', true)
           AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = register_reopening.branch_id));

-- Archive the count and reopen together. The application role cannot clear the closure or write the audit directly.
CREATE FUNCTION cash.reopen_day(p_branch_id bigint, p_day_id uuid, p_reopen_count integer, p_now timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    actor text := current_setting('pricing.auth_subject', true);
    previous cash.register_day%ROWTYPE;
BEGIN
    IF current_setting('pricing.branch_id', true) IS DISTINCT FROM p_branch_id::text
       OR NOT EXISTS (
           SELECT FROM pricing.branch_membership m
           WHERE m.branch_id = p_branch_id AND m.subject = actor AND m.can_open_cash AND m.can_close_cash
       ) THEN
        RETURN false;
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(-p_branch_id);
    SELECT d.* INTO previous FROM cash.register_day d
    WHERE d.branch_id = p_branch_id AND d.id = p_day_id AND d.reopen_count = p_reopen_count
      AND d.closed_at <= p_now AND d.business_date = (p_now AT TIME ZONE 'Europe/Istanbul')::date
    FOR UPDATE;
    IF NOT FOUND THEN
        RETURN false;
    END IF;

    INSERT INTO cash.register_reopening (branch_id, day_id, sequence, closed_at, closed_by,
        counted_amount, expected_amount, card_amount, reopened_at, reopened_by)
    VALUES (p_branch_id, p_day_id, p_reopen_count + 1, previous.closed_at, previous.closed_by,
        previous.counted_amount, previous.closing_expected_amount, previous.closing_card_amount, p_now, actor);

    UPDATE cash.register_day SET closed_at = NULL, closed_by = NULL, counted_amount = NULL,
        closing_expected_amount = NULL, closing_card_amount = NULL, reopen_count = p_reopen_count + 1
    WHERE branch_id = p_branch_id AND id = p_day_id;
    RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION cash.reopen_day(bigint, uuid, integer, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cash.reopen_day(bigint, uuid, integer, timestamptz) TO bilsoft_app;

COMMIT;
