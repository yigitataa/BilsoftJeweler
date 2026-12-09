\set ON_ERROR_STOP on
BEGIN;

-- Closing records keep the physical count and the book balance as separate amounts.
ALTER TABLE cash.register_day DROP CONSTRAINT register_day_check,
    ADD CONSTRAINT register_day_closing_values CHECK (
        (closed_at IS NULL AND closed_by IS NULL AND counted_amount IS NULL
         AND closing_expected_amount IS NULL AND closing_card_amount IS NULL)
        OR
        (closed_at IS NOT NULL AND isfinite(closed_at) AND closed_at >= opened_at
         AND closed_by IS NOT NULL AND btrim(closed_by) <> ''
         AND counted_amount IS NOT NULL AND counted_amount BETWEEN 0 AND 99999999999999999999.99
         AND closing_expected_amount IS NOT NULL AND closing_expected_amount <> 'NaN'::numeric
         AND closing_card_amount IS NOT NULL AND closing_card_amount <> 'NaN'::numeric)
    );

ALTER TABLE cash.register_reopening DROP CONSTRAINT register_reopening_check,
    ADD CONSTRAINT register_reopening_expected_finite CHECK (expected_amount <> 'NaN'::numeric);

COMMIT;
