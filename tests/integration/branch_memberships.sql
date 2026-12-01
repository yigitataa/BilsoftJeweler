\set ON_ERROR_STOP on
INSERT INTO pricing.branch_membership (subject, branch_id, can_manage_price_rule) VALUES
    ('fixture-a', 1, true),
    ('fixture-a-viewer', 1, false),
    ('fixture-b', 2, true);
