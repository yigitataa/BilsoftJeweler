"""Create the completed, synthetic transactions for the step 11 panel fixture."""

from uuid import uuid4

from postgres_e_documents import CUSTOMER, ISSUER
from postgres_pricing import http


def seed_document_samples(api, token):
    headers = {"Authorization": f"Bearer {token}"}

    def write(path, body, status=201):
        return http(api, f"/api/v1/admin/branches/1{path}", status, headers=headers, method="POST", body=body)

    def account(kind, name):
        return write("/accounts/parties", {"requestId": str(uuid4()), "kind": kind, "name": name})["id"]

    write("/cash/open", {"openingAmount": "5000.00"})
    customer = account("customer", "Belge Test Müşterisi")
    supplier = account("supplier", "Belge Test Tedarikçisi")
    product = write("/inventory/products", {
        "sku": "TEST-11-GMS", "name": "Örnek gümüş yüzük", "category": "Yüzük", "fineness": 925,
        "salePriceTry": "1250.00",
    })
    purchase_id = str(uuid4())
    purchase_path = f"/accounts/purchase-documents/{purchase_id}"
    purchase = write("/accounts/purchase-documents", {
        "id": purchase_id, "revision": 0, "supplierId": supplier, "cashAmount": "0.00",
        "lines": [{"productId": product["id"], "physicalGrams": grams, "metalGrams": grams, "cost": "800.00"}
                  for grams in ("2.100", "2.300", "2.500", "2.700")],
    })
    approved = write(purchase_path + "/approve", {"revision": purchase["revision"]})
    purchase = write(purchase_path + "/receive", {"revision": approved["revision"]})
    write(f"/accounts/purchases/{purchase_id}/payments", {"requestId": str(uuid4()), "amount": "300.00"})

    payments = [{"method": "fx", "unit": "USD", "quantity": "25"}, {"method": "cash", "unit": "TRY", "quantity": "1000"}]
    quote = write("/sales/payment-quote", {
        "customerId": customer, "creditApproved": True, "total": "2500.00", "payments": payments,
    }, status=200)
    sale = write("/sales", {
        "requestId": str(uuid4()), "customerId": customer, "creditApproved": True, "payments": payments,
        "quoteToken": quote["quoteToken"],
        "lines": [{"barcode": line["barcode"], "expectedAmount": "1250.00"} for line in purchase["lines"][:2]],
    })
    write(f"/accounts/sales/{sale['id']}/collections", {"requestId": str(uuid4()), "amount": "250.00"})
    single = write("/sales", {
        "requestId": str(uuid4()), "customerId": customer, "barcode": purchase["lines"][2]["barcode"], "expectedAmount": "1250.00",
    })
    write("/documents/settings", {
        "receipt": {"storeName": "Sentetik Kuyumcu", "contact": "fiş@example.invalid", "paper": "80mm", "fontSize": 11},
        "issuer": ISSUER,
    }, status=200)
    write(f"/documents/customers/{customer}", CUSTOMER, status=200)
    return {
        "sale": f"/panel/satis?sube=1&satis={sale['id']}",
        "single": f"/panel/satis?sube=1&satis={single['id']}",
        "purchase": f"/panel/cari?sube=1&tedarikci={supplier}&alim={purchase_id}",
    }
