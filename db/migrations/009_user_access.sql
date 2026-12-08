\set ON_ERROR_STOP on
BEGIN;
CREATE SCHEMA access_admin;

CREATE TABLE access_admin.account (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL,
    subject text CHECK (btrim(subject) <> ''),
    email text CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 254),
    status text NOT NULL CHECK (status IN ('pending', 'active', 'disabled')),
    business_admin boolean NOT NULL DEFAULT false,
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    invitation_hash bytea UNIQUE CHECK (octet_length(invitation_hash) = 32),
    invitation_expires_at timestamptz,
    UNIQUE (business_id, subject),
    UNIQUE (business_id, email),
    CHECK (status <> 'active' OR subject IS NOT NULL),
    CHECK (status <> 'pending' OR
        (subject IS NULL AND email IS NOT NULL AND invitation_hash IS NOT NULL AND invitation_expires_at IS NOT NULL)),
    CHECK (status = 'pending' OR invitation_hash IS NULL)
);

CREATE TABLE access_admin.branch_grant (
    account_id uuid NOT NULL REFERENCES access_admin.account,
    branch_id bigint NOT NULL REFERENCES pricing.branch,
    roles text[] NOT NULL CHECK (cardinality(roles) BETWEEN 1 AND 4 AND roles <@ ARRAY[
        'SALES_CASH', 'STOCK', 'PRICING', 'VIEWER', 'LEGACY']),
    legacy_mask integer CHECK (legacy_mask BETWEEN 0 AND 16383),
    CHECK ((roles = ARRAY['LEGACY']) = (legacy_mask IS NOT NULL)),
    PRIMARY KEY (account_id, branch_id)
);

CREATE TABLE access_admin.audit (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    business_id uuid NOT NULL,
    account_id uuid NOT NULL REFERENCES access_admin.account,
    actor text NOT NULL,
    action text NOT NULL CHECK (action IN ('bootstrap', 'invite', 'claim', 'assign', 'disable', 'renew')),
    previous_state jsonb,
    next_state jsonb NOT NULL,
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Her mevcut sütunun biti sabittir. Rol izinleri bu bitlerin birleşimidir.
CREATE FUNCTION access_admin.legacy_mask(m pricing.branch_membership) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
    SELECT m.can_manage_price_rule::int + 2*m.can_write_catalog::int + 4*m.can_receive_stock::int
        + 8*m.can_open_cash::int + 16*m.can_write_cash_movement::int + 32*m.can_close_cash::int
        + 64*m.can_create_sale::int + 128*m.can_return_sale::int + 256*m.can_manage_accounts::int
        + 512*m.can_manage_purchases::int + 1024*m.can_collect_receivables::int
        + 2048*m.can_buy_gold::int + 4096*m.can_exchange_gold::int + 8192*m.can_manage_gold::int
$$;

CREATE FUNCTION access_admin.role_mask(roles text[], legacy integer) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
    SELECT COALESCE(legacy,
        CASE WHEN 'SALES_CASH' = ANY(roles) THEN 1272 ELSE 0 END
        + CASE WHEN 'STOCK' = ANY(roles) THEN 6 ELSE 0 END
        + CASE WHEN 'PRICING' = ANY(roles) THEN 1 ELSE 0 END)
$$;

-- Yükseltmede işlem tablolarındaki mevcut üyelikler aynen korunur.
CREATE FUNCTION access_admin.import_legacy_memberships() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    INSERT INTO access_admin.account (business_id, subject, status)
    SELECT DISTINCT b.business_id, m.subject, 'active'
    FROM pricing.branch_membership m JOIN pricing.branch b ON b.id = m.branch_id
    ON CONFLICT (business_id, subject) DO NOTHING;

    INSERT INTO access_admin.branch_grant (account_id, branch_id, roles, legacy_mask)
    SELECT a.id, m.branch_id,
        ARRAY[CASE perm.mask WHEN 0 THEN 'VIEWER' WHEN 1 THEN 'PRICING' WHEN 6 THEN 'STOCK'
            WHEN 1272 THEN 'SALES_CASH' ELSE 'LEGACY' END],
        CASE WHEN perm.mask NOT IN (0, 1, 6, 1272) THEN perm.mask END
    FROM pricing.branch_membership m
    JOIN pricing.branch b ON b.id = m.branch_id
    JOIN access_admin.account a ON (a.business_id, a.subject) = (b.business_id, m.subject)
    CROSS JOIN LATERAL (SELECT access_admin.legacy_mask(m) AS mask) perm
    WHERE NOT a.business_admin AND a.status = 'active'
    ON CONFLICT (account_id, branch_id) DO NOTHING;
END;
$$;
SELECT access_admin.import_legacy_memberships();

CREATE FUNCTION access_admin.actor() RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
    SELECT NULLIF(current_setting('pricing.auth_subject', true), '')
$$;

CREATE FUNCTION access_admin.lock_business(target uuid) RETURNS void
LANGUAGE sql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
    SELECT pg_advisory_xact_lock(hashtextextended('bilsoft-access:' || target::text, 0))
$$;

CREATE FUNCTION access_admin.is_admin(target uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
    SELECT EXISTS (SELECT FROM access_admin.account
        WHERE business_id = target AND subject = access_admin.actor() AND business_admin AND status = 'active')
$$;

-- İşlem API’leri ve mevcut RLS aynı şube üyeliği sütunlarını kullanmaya devam eder.
CREATE FUNCTION access_admin.refresh_membership(target uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    account access_admin.account;
BEGIN
    SELECT * INTO STRICT account FROM access_admin.account a WHERE a.id = target;
    IF account.subject IS NULL THEN RETURN; END IF;

    DELETE FROM pricing.branch_membership m USING pricing.branch b
        WHERE b.id = m.branch_id AND b.business_id = account.business_id AND m.subject = account.subject;
    IF account.status <> 'active' THEN RETURN; END IF;

    INSERT INTO pricing.branch_membership (subject, branch_id, can_manage_price_rule, can_write_catalog, can_receive_stock,
        can_open_cash, can_write_cash_movement, can_close_cash, can_create_sale, can_return_sale, can_manage_accounts,
        can_manage_purchases, can_collect_receivables, can_buy_gold, can_exchange_gold, can_manage_gold)
    SELECT account.subject, b.id, (p.mask & 1) <> 0, (p.mask & 2) <> 0, (p.mask & 4) <> 0,
        (p.mask & 8) <> 0, (p.mask & 16) <> 0, (p.mask & 32) <> 0, (p.mask & 64) <> 0, (p.mask & 128) <> 0,
        (p.mask & 256) <> 0, (p.mask & 512) <> 0, (p.mask & 1024) <> 0, (p.mask & 2048) <> 0,
        (p.mask & 4096) <> 0, (p.mask & 8192) <> 0
    FROM pricing.branch b
    LEFT JOIN access_admin.branch_grant g ON g.branch_id = b.id AND g.account_id = target
    CROSS JOIN LATERAL (
        SELECT CASE WHEN account.business_admin THEN 16383 ELSE access_admin.role_mask(g.roles, g.legacy_mask) END AS mask
    ) p
    WHERE b.business_id = account.business_id AND (account.business_admin OR g.branch_id IS NOT NULL);
END;
$$;

CREATE FUNCTION access_admin.add_branch_memberships() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    admin_id uuid;
BEGIN
    PERFORM access_admin.lock_business(NEW.business_id);
    FOR admin_id IN SELECT id FROM access_admin.account
        WHERE business_id = NEW.business_id AND business_admin AND status = 'active'
    LOOP
        PERFORM access_admin.refresh_membership(admin_id);
    END LOOP;
    RETURN NEW;
END;
$$;
CREATE FUNCTION access_admin.keep_branch_business() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF NEW.business_id <> OLD.business_id THEN
        RAISE EXCEPTION 'Branch business cannot change' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER keep_branch_business BEFORE UPDATE OF business_id ON pricing.branch
    FOR EACH ROW EXECUTE FUNCTION access_admin.keep_branch_business();

CREATE TRIGGER add_business_admin_memberships AFTER INSERT ON pricing.branch
    FOR EACH ROW EXECUTE FUNCTION access_admin.add_branch_memberships();

CREATE FUNCTION access_admin.account_state(target uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
    SELECT jsonb_build_object('id', a.id, 'subject', a.subject, 'email', a.email,
        'status', CASE WHEN a.status = 'pending' AND a.invitation_expires_at <= statement_timestamp()
                       THEN 'expired' ELSE a.status END,
        'businessAdmin', a.business_admin, 'version', a.revision, 'invitationExpiresAt', a.invitation_expires_at,
        'assignments', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('branchId', g.branch_id::text, 'roles', g.roles,
                'legacyPermissionMask', g.legacy_mask) ORDER BY b.slug)
            FROM pricing.branch b
            LEFT JOIN access_admin.branch_grant g ON g.branch_id = b.id AND g.account_id = a.id
            WHERE b.business_id = a.business_id AND g.account_id IS NOT NULL
        ), '[]'::jsonb))
    FROM access_admin.account a WHERE a.id = target
$$;

CREATE FUNCTION access_admin.scopes() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', a.business_id, 'label', branch.label)
        ORDER BY branch.label, a.business_id), '[]'::jsonb)
    FROM access_admin.account a
    JOIN LATERAL (SELECT min(b.slug) AS label FROM pricing.branch b WHERE b.business_id = a.business_id) branch
        ON branch.label IS NOT NULL
    WHERE a.subject = access_admin.actor() AND a.business_admin AND a.status = 'active'
$$;

CREATE FUNCTION access_admin.directory(target uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT CASE WHEN access_admin.is_admin(target) THEN jsonb_build_object(
        'branches', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id::text, 'slug', slug) ORDER BY slug)
            FROM pricing.branch WHERE business_id = target), '[]'::jsonb),
        'users', COALESCE((SELECT jsonb_agg(access_admin.account_state(id) ORDER BY email NULLS LAST, subject, id)
            FROM access_admin.account WHERE business_id = target), '[]'::jsonb)
    ) END
$$;

CREATE FUNCTION access_admin.change_access(tenant uuid, target uuid, operation text, expected bigint,
    address text, administrator boolean, grants jsonb, code_hash bytea) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    account access_admin.account;
    previous jsonb;
    next_state jsonb;
BEGIN
    IF NOT access_admin.is_admin(tenant) THEN RETURN '{"status":"not_found"}'; END IF;
    PERFORM access_admin.lock_business(tenant);
    IF NOT access_admin.is_admin(tenant) THEN RETURN '{"status":"not_found"}'; END IF;

    IF operation IS NULL OR operation NOT IN ('invite', 'assign', 'disable', 'renew') THEN RETURN '{"status":"invalid_request"}'; END IF;
    IF operation <> 'invite' THEN
        SELECT * INTO account FROM access_admin.account a WHERE a.id = target AND a.business_id = tenant;
        IF NOT FOUND THEN RETURN '{"status":"not_found"}'; END IF;
        IF account.revision IS DISTINCT FROM expected THEN RETURN '{"status":"conflict"}'; END IF;
        IF account.status = 'disabled' THEN RETURN '{"status":"disabled"}'; END IF;
        previous := access_admin.account_state(target);
    END IF;

    IF operation IN ('invite', 'assign') THEN
        IF administrator IS NULL OR jsonb_typeof(grants) IS DISTINCT FROM 'array' OR
            (administrator AND jsonb_array_length(grants) <> 0) OR
            (NOT administrator AND jsonb_array_length(grants) = 0)
        THEN
            RETURN '{"status":"invalid_request"}';
        END IF;
        IF EXISTS (
            SELECT FROM jsonb_to_recordset(grants) AS g("branchId" bigint, roles text[])
            LEFT JOIN pricing.branch b ON b.id = g."branchId" AND b.business_id = tenant
            WHERE b.id IS NULL
        ) THEN
            RETURN '{"status":"not_found"}';
        END IF;
        IF EXISTS (
            SELECT FROM jsonb_to_recordset(grants) AS g("branchId" bigint, roles text[])
            WHERE roles IS NULL OR cardinality(roles) NOT BETWEEN 1 AND 4 OR
                NOT (roles <@ ARRAY['SALES_CASH', 'STOCK', 'PRICING', 'VIEWER']) OR
                cardinality(roles) <> (SELECT count(DISTINCT r) FROM unnest(roles) r)
        ) OR EXISTS (
            SELECT FROM jsonb_to_recordset(grants) AS g("branchId" bigint)
            GROUP BY g."branchId" HAVING count(*) > 1
        ) THEN
            RETURN '{"status":"invalid_request"}';
        END IF;
    END IF;

    IF account.status = 'active' AND account.business_admin AND
        (operation = 'disable' OR (operation = 'assign' AND administrator IS DISTINCT FROM true)) AND
        (SELECT count(*) FROM access_admin.account WHERE business_id = tenant AND business_admin AND status = 'active') <= 1
    THEN
        RETURN '{"status":"last_admin"}';
    END IF;

    IF operation = 'invite' THEN
        IF address IS NULL OR address <> lower(address) OR length(address) NOT BETWEEN 3 AND 254 OR
            octet_length(code_hash) IS DISTINCT FROM 32 THEN
            RETURN '{"status":"invalid_request"}';
        END IF;
        IF EXISTS (SELECT FROM access_admin.account WHERE business_id = tenant AND email = address) THEN
            RETURN '{"status":"email_exists"}';
        END IF;
        INSERT INTO access_admin.account (business_id, email, status, business_admin, invitation_hash, invitation_expires_at)
        VALUES (tenant, address, 'pending', administrator, code_hash, clock_timestamp() + interval '7 days')
        RETURNING id INTO target;
    ELSIF operation = 'renew' THEN
        IF account.status <> 'pending' OR octet_length(code_hash) IS DISTINCT FROM 32 THEN
            RETURN '{"status":"invalid_request"}';
        END IF;
        UPDATE access_admin.account SET invitation_hash = code_hash,
            invitation_expires_at = clock_timestamp() + interval '7 days', revision = revision + 1 WHERE id = target;
    ELSIF operation = 'disable' THEN
        UPDATE access_admin.account SET status = 'disabled', revision = revision + 1, invitation_hash = NULL
        WHERE id = target;
    ELSE
        UPDATE access_admin.account SET business_admin = administrator, revision = revision + 1 WHERE id = target;
    END IF;

    IF operation IN ('invite', 'assign') THEN
        DELETE FROM access_admin.branch_grant WHERE account_id = target;
        INSERT INTO access_admin.branch_grant (account_id, branch_id, roles)
        SELECT target, g."branchId", g.roles FROM jsonb_to_recordset(grants) AS g("branchId" bigint, roles text[]);
    END IF;
    PERFORM access_admin.refresh_membership(target);
    next_state := access_admin.account_state(target);
    INSERT INTO access_admin.audit (business_id, account_id, actor, action, previous_state, next_state)
        VALUES (tenant, target, access_admin.actor(), operation, previous, next_state);
    RETURN jsonb_build_object('status', 'ok', 'user', next_state);
END;
$$;

CREATE FUNCTION access_admin.claim_invitation(address text, code_hash bytea) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    invited access_admin.account;
    actor text := access_admin.actor();
    previous jsonb;
BEGIN
    IF actor IS NULL OR length(actor) > 255 THEN RETURN '{"status":"not_found"}'; END IF;
    SELECT * INTO invited FROM access_admin.account a
        WHERE a.invitation_hash = code_hash AND a.email = address AND a.status = 'pending';
    IF NOT FOUND THEN RETURN '{"status":"not_found"}'; END IF;
    PERFORM access_admin.lock_business(invited.business_id);

    SELECT * INTO invited FROM access_admin.account a
        WHERE a.id = invited.id AND a.invitation_hash = code_hash AND a.email = address AND
            a.status = 'pending' AND a.invitation_expires_at > clock_timestamp();
    IF NOT FOUND THEN RETURN '{"status":"not_found"}'; END IF;
    IF EXISTS (SELECT FROM access_admin.account a WHERE a.business_id = invited.business_id AND a.subject = actor)
        OR EXISTS (SELECT FROM pricing.branch_membership m JOIN pricing.branch b ON b.id = m.branch_id
            WHERE b.business_id = invited.business_id AND m.subject = actor)
    THEN
        RETURN '{"status":"already_member"}';
    END IF;

    previous := access_admin.account_state(invited.id);
    UPDATE access_admin.account SET subject = actor, status = 'active', revision = revision + 1,
        invitation_hash = NULL WHERE id = invited.id;
    PERFORM access_admin.refresh_membership(invited.id);
    INSERT INTO access_admin.audit (business_id, account_id, actor, action, previous_state, next_state)
    VALUES (invited.business_id, invited.id, actor, 'claim', previous, access_admin.account_state(invited.id));
    RETURN '{"status":"ok"}';
END;
$$;

-- İlk yönetici yalnız migration sahibi tarafından, bilinen sağlayıcı sub değeriyle kurulur.
CREATE FUNCTION access_admin.bootstrap_business_admin(tenant uuid, verified_subject text) RETURNS uuid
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
            invitation_hash = NULL, revision = account.revision + 1
        RETURNING id INTO target;
    DELETE FROM access_admin.branch_grant WHERE account_id = target;
    PERFORM access_admin.refresh_membership(target);
    INSERT INTO access_admin.audit (business_id, account_id, actor, action, previous_state, next_state)
    VALUES (tenant, target, session_user, 'bootstrap', previous, access_admin.account_state(target));
    RETURN target;
END;
$$;

REVOKE ALL ON SCHEMA access_admin FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA access_admin FROM PUBLIC;
GRANT USAGE ON SCHEMA access_admin TO bilsoft_app;
GRANT EXECUTE ON FUNCTION access_admin.scopes(), access_admin.directory(uuid),
    access_admin.change_access(uuid, uuid, text, bigint, text, boolean, jsonb, bytea),
    access_admin.claim_invitation(text, bytea) TO bilsoft_app;
COMMIT;
