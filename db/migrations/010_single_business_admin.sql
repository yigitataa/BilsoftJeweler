\set ON_ERROR_STOP on
BEGIN;

-- Geçmiş denetim kalır. Açık kodlar iptal edilir ve etkin şube üyeliklerine dokunulmaz.
DROP FUNCTION access_admin.claim_invitation(text, bytea);
DROP FUNCTION access_admin.change_access(uuid, uuid, text, bigint, text, boolean, jsonb, bytea);

ALTER TABLE access_admin.audit DROP CONSTRAINT audit_action_check;
ALTER TABLE access_admin.audit ADD CHECK (action IN
    ('bootstrap', 'invite', 'claim', 'assign', 'disable', 'renew', 'grant_admin', 'retire_invite'));

WITH cancelled AS (
    UPDATE access_admin.account SET status = 'disabled', business_admin = false, revision = revision + 1, invitation_hash = NULL
    WHERE status = 'pending'
    RETURNING id, business_id
)
INSERT INTO access_admin.audit (business_id, account_id, actor, action, previous_state, next_state)
SELECT business_id, id, session_user, 'retire_invite', '{"status":"pending"}', '{"status":"disabled"}' FROM cancelled;

UPDATE access_admin.account SET business_admin = false WHERE status = 'disabled' AND business_admin;

ALTER TABLE access_admin.account
    DROP COLUMN invitation_hash,
    DROP COLUMN invitation_expires_at,
    DROP CONSTRAINT account_status_check,
    ADD CHECK (status IN ('active', 'disabled'));

CREATE OR REPLACE FUNCTION access_admin.import_legacy_memberships() RETURNS void
LANGUAGE sql SET search_path = pg_catalog, pg_temp AS $$
    INSERT INTO access_admin.account (business_id, subject, status)
    SELECT DISTINCT b.business_id, m.subject, 'active'
    FROM pricing.branch_membership m JOIN pricing.branch b ON b.id = m.branch_id
    ON CONFLICT (business_id, subject) DO NOTHING
$$;

-- Rol yalnız işletme düzeyinde atanır. Üyelik tablosu önceki işlem izinlerini de taşır.
CREATE OR REPLACE FUNCTION access_admin.refresh_membership(target uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    member access_admin.account;
BEGIN
    SELECT * INTO STRICT member FROM access_admin.account a WHERE a.id = target;
    IF member.subject IS NULL THEN RETURN; END IF;

    IF member.status = 'disabled' THEN
        DELETE FROM pricing.branch_membership m USING pricing.branch b
        WHERE b.id = m.branch_id AND b.business_id = member.business_id AND m.subject = member.subject;
    ELSIF member.business_admin THEN
        INSERT INTO pricing.branch_membership (subject, branch_id, can_manage_price_rule,
            can_write_catalog, can_receive_stock, can_open_cash, can_write_cash_movement, can_close_cash,
            can_create_sale, can_return_sale, can_manage_accounts, can_manage_purchases, can_collect_receivables,
            can_buy_gold, can_exchange_gold, can_manage_gold)
        SELECT member.subject, b.id, true, true, true, true, true, true, true, true, true, true, true, true, true, true
        FROM pricing.branch b WHERE b.business_id = member.business_id
        ON CONFLICT (subject, branch_id) DO UPDATE SET can_manage_price_rule = true,
            can_write_catalog = true, can_receive_stock = true, can_open_cash = true, can_write_cash_movement = true,
            can_close_cash = true, can_create_sale = true, can_return_sale = true, can_manage_accounts = true,
            can_manage_purchases = true, can_collect_receivables = true, can_buy_gold = true, can_exchange_gold = true,
            can_manage_gold = true;
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION access_admin.account_state(target uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
    SELECT jsonb_build_object('id', a.id, 'subject', a.subject, 'email', a.email, 'status', a.status,
        'businessAdmin', a.business_admin, 'version', a.revision, 'branches', COALESCE((
            SELECT jsonb_agg(b.slug ORDER BY b.slug) FROM pricing.branch_membership m
            JOIN pricing.branch b ON b.id = m.branch_id
            WHERE m.subject = a.subject AND b.business_id = a.business_id
        ), '[]'::jsonb))
    FROM access_admin.account a WHERE a.id = target
$$;

CREATE OR REPLACE FUNCTION access_admin.directory(target uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT CASE WHEN access_admin.is_admin(target) THEN jsonb_build_object(
        'users', COALESCE((SELECT jsonb_agg(access_admin.account_state(id)
            ORDER BY business_admin DESC, email NULLS LAST, subject, id)
            FROM access_admin.account WHERE business_id = target AND subject IS NOT NULL), '[]'::jsonb)
    ) END
$$;

CREATE FUNCTION access_admin.set_business_access(tenant uuid, target uuid, expected bigint, enable_admin boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    member access_admin.account;
    previous jsonb;
    next_state jsonb;
BEGIN
    IF NOT access_admin.is_admin(tenant) THEN RETURN '{"status":"not_found"}'; END IF;
    PERFORM access_admin.lock_business(tenant);
    IF NOT access_admin.is_admin(tenant) THEN RETURN '{"status":"not_found"}'; END IF;

    SELECT * INTO member FROM access_admin.account a WHERE a.id = target AND a.business_id = tenant AND a.subject IS NOT NULL;
    IF NOT FOUND THEN RETURN '{"status":"not_found"}'; END IF;
    IF member.revision IS DISTINCT FROM expected THEN RETURN '{"status":"conflict"}'; END IF;
    IF member.status = 'disabled' THEN RETURN '{"status":"disabled"}'; END IF;
    IF enable_admin IS NULL THEN RETURN '{"status":"invalid_request"}'; END IF;
    IF enable_admin AND member.business_admin THEN RETURN '{"status":"ok"}'; END IF;
    IF NOT enable_admin AND member.business_admin AND
        (SELECT count(*) FROM access_admin.account WHERE business_id = tenant AND business_admin AND status = 'active') <= 1
    THEN
        RETURN '{"status":"last_admin"}';
    END IF;

    previous := access_admin.account_state(target);
    IF enable_admin THEN
        UPDATE access_admin.account SET business_admin = true, revision = revision + 1 WHERE id = target;
    ELSE
        UPDATE access_admin.account SET business_admin = false, status = 'disabled', revision = revision + 1 WHERE id = target;
    END IF;

    PERFORM access_admin.refresh_membership(target);
    next_state := access_admin.account_state(target);
    INSERT INTO access_admin.audit (business_id, account_id, actor, action, previous_state, next_state)
    VALUES (tenant, target, access_admin.actor(), CASE WHEN enable_admin THEN 'grant_admin' ELSE 'disable' END, previous, next_state);
    RETURN jsonb_build_object('status', 'ok', 'user', next_state);
END;
$$;

CREATE OR REPLACE FUNCTION access_admin.bootstrap_business_admin(tenant uuid, verified_subject text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    target uuid;
    previous jsonb;
BEGIN
    PERFORM access_admin.lock_business(tenant);
    IF NOT EXISTS (SELECT FROM pricing.branch WHERE business_id = tenant) OR
        verified_subject IS NULL OR length(btrim(verified_subject)) NOT BETWEEN 1 AND 255
    THEN
        RAISE EXCEPTION 'Business or verified subject missing';
    END IF;
    IF EXISTS (SELECT FROM access_admin.account WHERE business_id = tenant AND business_admin AND status = 'active') THEN
        SELECT id INTO target FROM access_admin.account WHERE business_id = tenant AND subject = verified_subject
            AND business_admin AND status = 'active';
        IF target IS NULL THEN RAISE EXCEPTION 'Business already has an administrator'; END IF;
        RETURN target;
    END IF;

    SELECT id INTO target FROM access_admin.account WHERE business_id = tenant AND subject = verified_subject;
    previous := access_admin.account_state(target);
    INSERT INTO access_admin.account (business_id, subject, status, business_admin)
        VALUES (tenant, verified_subject, 'active', true)
        ON CONFLICT (business_id, subject) DO UPDATE SET status = 'active', business_admin = true,
            revision = account.revision + 1
        RETURNING id INTO target;
    PERFORM access_admin.refresh_membership(target);
    INSERT INTO access_admin.audit (business_id, account_id, actor, action, previous_state, next_state)
    VALUES (tenant, target, session_user, 'bootstrap', previous, access_admin.account_state(target));
    RETURN target;
END;
$$;

DROP TABLE access_admin.branch_grant;
DROP FUNCTION access_admin.role_mask(text[], integer);
DROP FUNCTION access_admin.legacy_mask(pricing.branch_membership);
REVOKE ALL ON FUNCTION access_admin.set_business_access(uuid, uuid, bigint, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION access_admin.set_business_access(uuid, uuid, bigint, boolean) TO bilsoft_app;
SELECT access_admin.import_legacy_memberships();
COMMIT;
