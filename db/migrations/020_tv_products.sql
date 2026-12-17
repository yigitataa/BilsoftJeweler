\set ON_ERROR_STOP on
BEGIN;

CREATE TABLE inventory.tv_product (
    branch_id bigint NOT NULL,
    product_id uuid NOT NULL,
    revision uuid NOT NULL UNIQUE,
    enabled boolean NOT NULL,
    photos bytea[] NOT NULL CHECK (cardinality(photos) BETWEEN 1 AND 3),
    PRIMARY KEY (branch_id, product_id),
    FOREIGN KEY (branch_id, product_id) REFERENCES inventory.product (branch_id, id)
);

ALTER TABLE inventory.tv_product ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON inventory.tv_product TO bilsoft_app;
CREATE POLICY tv_catalog ON inventory.tv_product FOR ALL TO bilsoft_app
    USING (branch_id::text = current_setting('pricing.branch_id', true)
       AND EXISTS (SELECT FROM pricing.branch_membership m
                   WHERE m.branch_id = tv_product.branch_id AND m.can_write_catalog));

-- Kamu yalnız satışa açık ürünlerin yayın bilgilerini ve istenen tek kareyi okuyabilir.
CREATE FUNCTION inventory.tv_feed(store text, requested uuid, angle integer)
RETURNS TABLE (revision uuid, name text, price numeric, frames integer, photo bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT t.revision, p.name, p.sale_price_try, cardinality(t.photos),
           CASE WHEN requested IS NOT NULL THEN t.photos[angle] END
    FROM pricing.branch b
    JOIN inventory.tv_product t ON t.branch_id = b.id
    JOIN inventory.product p ON (p.branch_id, p.id) = (t.branch_id, t.product_id)
    WHERE b.slug = store AND t.enabled AND (requested IS NULL OR t.revision = requested)
      AND EXISTS (SELECT FROM inventory.piece i
                  WHERE (i.branch_id, i.product_id) = (p.branch_id, p.id) AND i.sellable)
    ORDER BY p.sku
$$;
REVOKE ALL ON FUNCTION inventory.tv_feed(text,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION inventory.tv_feed(text,uuid,integer) TO bilsoft_app;
COMMIT;
