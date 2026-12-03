-- Bir rol oluşturma hatasında psql betiğini durdurur ve sonraki komutların çalışmasını engeller.
\set ON_ERROR_STOP on
BEGIN;
-- Şema sahibi ve uygulama bağlantısı ayrı rollerdir. Oturum bilgileri kurulum ortamından sağlanır.
CREATE ROLE bilsoft_migration LOGIN NOINHERIT;
CREATE ROLE bilsoft_app LOGIN NOINHERIT;
COMMIT;
