\set ON_ERROR_STOP on
BEGIN;

-- Kimlik sağlayıcısındaki sub değerini şubeyle eşler. Makas yönetme izni varsayılan olarak kapalıdır.
CREATE TABLE pricing.branch_membership (
    subject text NOT NULL CHECK (btrim(subject) <> ''),
    branch_id bigint NOT NULL REFERENCES pricing.branch,
    can_manage_price_rule boolean NOT NULL DEFAULT false,
    PRIMARY KEY (subject, branch_id)
);

-- Üyelik sorguları işlemdeki doğrulanmış kullanıcı kimliğiyle sınırlandırılır.
ALTER TABLE pricing.branch_membership ENABLE ROW LEVEL SECURITY;
CREATE POLICY subject_scope ON pricing.branch_membership FOR SELECT TO bilsoft_app
    USING (subject = current_setting('pricing.auth_subject', true));
GRANT SELECT ON pricing.branch_membership TO bilsoft_app;

-- The public slug lookup needs only slug and id. The operator can check a known business/branch pair.
REVOKE SELECT ON pricing.branch FROM bilsoft_app;
GRANT SELECT (id, slug) ON pricing.branch TO bilsoft_app;
-- Yerel operatöre işletme-şube ilişkisinin varlığını boolean olarak bildirir.
CREATE FUNCTION pricing.branch_in_business(target_business uuid, target_branch bigint)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
    SELECT EXISTS (SELECT FROM pricing.branch WHERE business_id = target_business AND id = target_branch)
$$;
-- İşlevi çağırma izni uygulama rolüne verilir. Kamu rolünün varsayılan izni geri alınır.
REVOKE ALL ON FUNCTION pricing.branch_in_business(uuid, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pricing.branch_in_business(uuid, bigint) TO bilsoft_app;

-- Public reads and the local operator use branch scope. Admin requests also carry an authenticated subject.
-- İşlemde doğrulanmış kullanıcı varsa şube kapsamına ek üyelik denetimi uygulanır. Yazım için yönetme izni gerekir.
DO $$
DECLARE
    relation text;
BEGIN
    FOREACH relation IN ARRAY ARRAY['rate_snapshot', 'price_rule', 'current_publication', 'rule_audit']
    LOOP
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

COMMIT;
