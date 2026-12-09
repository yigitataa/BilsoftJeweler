\set ON_ERROR_STOP on
BEGIN;

GRANT SELECT ON inventory.stock_movement TO bilsoft_app;
CREATE POLICY movement_member_read ON inventory.stock_movement FOR SELECT TO bilsoft_app
    USING (branch_id::text = current_setting('pricing.branch_id', true)
           AND EXISTS (SELECT FROM pricing.branch_membership m WHERE m.branch_id = stock_movement.branch_id));

CREATE INDEX stock_movement_by_date ON inventory.stock_movement (branch_id, occurred_at);

COMMIT;
