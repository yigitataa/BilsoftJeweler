"""Populate a disposable panel database through the same API used by the panel."""

from uuid import uuid4

from postgres_pricing import http


PRODUCTS = (
    ("Gümüş kolye ucu", "Kolye ucu"),
    ("Gümüş yüzük", "Yüzük"),
    ("Gümüş bileklik", "Bileklik"),
    ("Gümüş küpe", "Küpe"),
    ("Gümüş broş", "Broş"),
)


def seed_store_day_samples(api, token):
    headers = {"Authorization": f"Bearer {token}"}
    prefix = "/api/v1/admin/branches/1"

    def write(path, body, status=201):
        return http(api, prefix + path, status, headers=headers, method="POST", body=body)

    def party(kind, label, number):
        return write("/accounts/parties", {
            "requestId": str(uuid4()), "kind": kind, "name": f"Örnek {label} {number:02d}",
        })["id"]

    day = write("/cash/open", {"openingAmount": "2000.00"})
    sales = []
    for index, (name, category) in enumerate(PRODUCTS, 1):
        product = write("/inventory/products", {
            "sku": f"ORNEK-09B-{index:02d}", "name": f"Örnek {name}", "category": category,
            "fineness": 925, "salePriceTry": "1250.00",
        })
        supplier = party("supplier", "Tedarikçi", index)
        customer = party("customer", "Müşteri", index)
        purchase = write("/accounts/purchases", {
            "requestId": str(uuid4()), "supplierId": supplier, "productId": product["id"],
            "physicalGrams": "2.500", "metalGrams": "2.500", "cost": "800.00", "cashAmount": "0.00",
        })
        sales.append(write("/sales", {
            "requestId": str(uuid4()), "barcode": purchase["barcode"],
            "expectedAmount": "1250.00", "cashAmount": "1250.00", "customerId": customer,
        }))

    for sale in sales:
        write(f"/sales/{sale['id']}/refund", {})
    write(f"/cash/{day['id']}/close", {"countedCash": "2000.00"}, status=200)
    print("Örnek gün hazır · demo · 5 kart, 5 parça, 5 tedarikçi, 5 müşteri, 5 alım, 5 satış, 5 iade, 10 kasa hareketi.",
          flush=True)
