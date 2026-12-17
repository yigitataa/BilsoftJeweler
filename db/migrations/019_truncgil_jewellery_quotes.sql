\set ON_ERROR_STOP on
BEGIN;

ALTER TABLE pricing.market_quote
    DROP CONSTRAINT market_quote_check1,
    ADD CONSTRAINT market_quote_symbol_direction_check CHECK (
        symbol IN ('XAG_GRAM', 'USD_TRY', 'EUR_TRY', 'XAU_QUARTER', 'XAU_HALF', 'XAU_FULL')
        OR (symbol = 'XAU_FINE_GRAM' AND direction = 'BUY')
    );

COMMIT;
