\set ON_ERROR_STOP on
-- Bu komutu şema sahibi rolüyle ve sağlayıcıda doğrulanmış sub değeriyle bir kez çalıştırın.
SELECT access_admin.bootstrap_business_admin(:'business_id'::uuid, :'subject');
