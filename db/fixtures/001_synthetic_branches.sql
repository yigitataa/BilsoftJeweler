\set ON_ERROR_STOP on
BEGIN;
-- Örnek kurulum için iki sentetik işletme ve kamu slug'ı yüklenir. Aynı kimlikte kayıt varsa korunur.
INSERT INTO pricing.branch (id, business_id, slug) VALUES
    (1, 'a0000000-0000-4000-8000-000000000001', 'demo'),
    (2, 'b0000000-0000-4000-8000-000000000002', 'demo-b')
ON CONFLICT (id) DO NOTHING;

-- Her iki örnek şubeye sürüm 1 başlangıç makası verilir. Var olan aynı sürüm yeniden yazılmaz.
INSERT INTO pricing.price_rule (branch_id, version, spread) VALUES
    (1, 1, 0.01),
    (2, 1, 0.02)
ON CONFLICT (branch_id, version) DO NOTHING;
COMMIT;
