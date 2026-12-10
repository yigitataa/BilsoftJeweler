"""Populate the isolated panel fixture through the same endpoints as the store."""

from collections import Counter
from datetime import datetime, time, timedelta
from decimal import Decimal
from random import Random
from uuid import uuid4
from zoneinfo import ZoneInfo

from postgres_e_documents import CUSTOMER, ISSUER
from postgres_pricing import equal, http


ISTANBUL = ZoneInfo("Europe/Istanbul")
HISTORY_DAYS = 119
# Price anchors are synthetic TRY per piece, not market quotations.
CATALOG = (
    ("ALY", "Klasik bombeli alyans", "Yüzük", 585, 3.2, 12800),
    ("TKY", "Tektaş montür yüzük", "Yüzük", 585, 2.9, 16800),
    ("BRG", "Baget taşlı yüzük", "Yüzük", 750, 3.8, 24750),
    ("MHR", "Mühür yüzük", "Yüzük", 585, 5.1, 21500),
    ("BUR", "Burma bilezik", "Bilezik", 916, 12.0, 74800),
    ("AJD", "Ajda bilezik", "Bilezik", 916, 8.0, 49800),
    ("TRB", "Trabzon hasır bileklik", "Bileklik", 916, 9.5, 63500),
    ("GUR", "Gurmet zincir bileklik", "Bileklik", 585, 5.2, 21900),
    ("NZA", "Nazar boncuklu bileklik", "Bileklik", 585, 2.6, 11950),
    ("ZNC", "Venedik zincir", "Zincir", 585, 4.0, 17500),
    ("HAL", "Halat zincir", "Zincir", 750, 6.1, 32900),
    ("YLD", "Yıldız kolye ucu", "Kolye ucu", 585, 1.5, 6950),
    ("INC", "İnci kolye", "Kolye", 585, 8.0, 16400),
    ("HLK", "Halka küpe çifti", "Küpe", 585, 2.7, 11900),
    ("CVC", "Taşlı çivi küpe çifti", "Küpe", 750, 1.8, 14350),
    ("GMS", "Gümüş figaro zincir", "Gümüş", 925, 9.0, 2350),
    ("GMB", "Gümüş taşlı bileklik", "Gümüş", 925, 6.8, 2800),
    ("GMY", "Gümüş ince bant yüzük", "Gümüş", 925, 3.7, 1450),
    ("CRK", "Çeyrek ziynet altını", "Ziynet", 916, 1.754, 11900),
    ("YRM", "Yarım ziynet altını", "Ziynet", 916, 3.508, 23500),
    ("TAM", "Tam ziynet altını", "Ziynet", 916, 7.016, 46800),
    ("ATA", "Cumhuriyet sikke altını", "Ziynet", 916, 7.216, 48100),
    ("GRM", "Külçe gram altın", "Gram altın", 995, 1.0, 6650),
    ("KLC", "Beş gram külçe altın", "Gram altın", 995, 5.0, 32950),
)
GIVEN = ("Elif", "Mert", "Zeynep", "Deniz", "Buse", "Selim", "Aslı", "Seda", "Ozan", "Melis",
         "Ayşe", "Ece", "Kerem", "Derya", "Emre", "İrem", "Aylin", "Pelin", "Onur", "Sibel")
FAMILY = ("Korkmaz", "Aydemir", "Uysal", "Yalçın", "Güneş", "Bulut", "Sezer", "Keskin", "Karaca",
          "Öztürk", "Taş", "Aksoy", "Yıldız", "Gür", "Erdem", "Kara", "Özkan", "Tekin", "Arslan")
SUPPLIERS = ("Yediveren Alyans Atölyesi", "Kumkapı Hasır İmalat", "Akikayar Toptan Takı", "Kuzey Döküm Atölyesi",
             "Maviyaka Zincir", "Yoncaaltı Gümüş İmalat", "Güney Külçe ve Ziynet", "İpekocak Takı Atölyesi",
             "Salkım Taş ve Montür", "Kırlangıç Bilezik İmalat", "Akasya Altın Toptan", "Badem Küpe Atölyesi")


def money(value):
    return f"{Decimal(value):.2f}"


def key():
    return {"requestId": str(uuid4())}


class RetailBranch:
    """Write product, purchase, sale and ledger records using branch-scoped JWT calls."""

    def __init__(self, api, token, branch, customer_count, supplier_count):
        self.api, self.token, self.branch = api, token, branch
        self.random = Random(20261210 + branch)
        self.cards, self.stock = [], []
        self.recent_sales = []
        self.open_purchases = []
        self.counts = Counter()
        self.totals = Counter()
        self.customers = []
        self.suppliers = []
        self.party_profiles = {}
        self.report_months = set()
        self.add_catalog()
        self.add_accounts(customer_count, supplier_count)

    def request(self, path, body=None, status=None, branch=None):
        expected = status if status is not None else (201 if body is not None else 200)
        endpoint = f"/api/v1/admin/branches/{branch or self.branch}{path}"
        actual, result = http(self.api, endpoint, None, headers={"Authorization": f"Bearer {self.token}"},
                              method="GET" if body is None else "POST", body=body)
        if actual != expected:
            detail = (result or {}).get("status") if isinstance(result, dict) else None
            raise AssertionError(f"Şube {self.branch} · {path} · beklenen HTTP {expected}, gözlenen {actual} ({detail})")
        return result

    def add_catalog(self):
        sizes = ("Klasik", "Geniş", "İnce")
        for code, name, category, fineness, mass, base_price in CATALOG:
            variants = 1 if category in ("Ziynet", "Gram altın") else (3 if self.branch == 1 else 2)
            for index in range(variants):
                price = base_price + (index * base_price // 11 // 50 * 50)
                sku = f"{code}-{fineness}-{index + 1:02d}"
                label = name if variants == 1 else f"{name} · {sizes[index]}"
                card = self.request("/inventory/products", {"sku": sku, "name": label, "category": category,
                                    "fineness": fineness, "salePriceTry": money(price)})
                self.cards.append((card["id"], category, mass * (1 + index * .08), price))
        self.counts["products"] = len(self.cards)

    def add_accounts(self, customer_count, supplier_count):
        names = [(first, last) for first in GIVEN for last in FAMILY]
        self.random.shuffle(names)
        for first, last in names[:customer_count]:
            party = self.request("/accounts/parties", key() | {"kind": "customer", "name": f"{first} {last}"})
            self.customers.append(party["id"])
            self.party_profiles[party["id"]] = CUSTOMER | {"givenName": first, "familyName": last}
        for label in SUPPLIERS[:supplier_count]:
            self.suppliers.append(self.request("/accounts/parties", key() | {"kind": "supplier", "name": label})["id"])
        self.counts["customers"] = len(self.customers)
        self.counts["suppliers"] = len(self.suppliers)

    def receive(self, cards):
        lines = []
        for card, category, mass, price in cards:
            metal = round(mass * self.random.uniform(.9, 1.1), 3) if category not in ("Ziynet", "Gram altın") else mass
            weight = metal + .15 if category in ("Yüzük", "Kolye") else metal
            lines.append({"productId": card, "physicalGrams": f"{weight:.3f}", "metalGrams": f"{metal:.3f}",
                          "cost": money(price * 78 // 100)})
        supplier = self.random.choice(self.suppliers)
        document_id = str(uuid4())
        path = f"/accounts/purchase-documents/{document_id}"
        draft = self.request("/accounts/purchase-documents", {"id": document_id, "revision": 0,
                             "supplierId": supplier, "cashAmount": "0.00", "lines": lines})
        approved = self.request(path + "/approve", {"revision": draft["revision"]})
        received = self.request(path + "/receive", {"revision": approved["revision"]})
        self.stock.extend((row["barcode"], card[3]) for row, card in zip(received["lines"], cards))
        self.counts["purchaseDocuments"] += 1
        self.counts["piecesReceived"] += len(cards)
        cost = sum(Decimal(line["cost"]) for line in lines)
        self.totals["purchasesTry"] += cost
        self.open_purchases.append((document_id, cost))

    def pay_supplier(self, budget):
        document_id, balance = self.open_purchases[0]
        till = self.request("/cash")["day"]
        amount = min(budget, balance, Decimal(till["expectedCash"]) - 20000)
        if amount <= 0:
            return
        self.request(f"/accounts/purchases/{document_id}/payments", key() | {"amount": money(amount)})
        self.counts["supplierPayments"] += 1
        if amount == balance:
            self.open_purchases.pop(0)
        else:
            self.open_purchases[0] = (document_id, balance - amount)

    def sell(self, sequence, *, issue_document=False):
        size = 2 if sequence % 6 == 0 else 1
        parts = self.random.sample(self.stock, size)
        total = sum(piece[1] for piece in parts)
        customer = self.random.choice(self.customers[:60] if sequence % 4 else self.customers)
        lines = [{"barcode": barcode, "expectedAmount": money(price)} for barcode, price in parts]
        body = key() | {"lines": lines, "customerId": customer}
        case = sequence % 10
        if case in (1, 2, 4, 7):
            card = total if case in (1, 4, 7) else total // 2
            payments = [{"method": "card", "unit": "TRY", "quantity": money(card),
                         "bank": "Pera Demo POS", "installments": 3 if case == 7 else 1}]
            if card < total:
                payments.append({"method": "cash", "unit": "TRY", "quantity": money(total - card)})
            quote = self.request("/sales/payment-quote", {"customerId": customer, "total": money(total),
                                 "payments": payments}, status=200)
            body.update(payments=payments, quoteToken=quote["quoteToken"], posApproved=True)
        elif case in (3, 8):
            body["cashAmount"] = money(total // 3)
        sale = self.request("/sales", body)
        for piece in parts:
            self.stock.remove(piece)
        self.counts["sales"] += 1
        self.counts["saleLines"] += len(parts)
        self.totals["grossSalesTry"] += total
        if case == 3 and sequence % 3 == 0:
            self.request(f"/accounts/sales/{sale['id']}/collections", key() | {"amount": money(total // 6)})
            self.counts["collections"] += 1
        if case in (0, 5, 6, 9):
            self.recent_sales.append((sale["id"], parts, total))
        if issue_document:
            self.document(sale["id"], customer, sequence)

    def document(self, sale_id, customer, sequence):
        self.request(f"/documents/customers/{customer}", self.party_profiles[customer], status=200)
        path = f"/documents/sales/{sale_id}"
        self.request(path, {"action": "draft", "kind": "archive"})
        if sequence % 3:
            self.request(path, {"action": "send"}, status=200)
            if sequence % 3 == 1:
                self.request(path, {"action": "send"}, status=200)
        self.counts["documents"] += 1

    def return_sale(self):
        sale_id, parts, total = self.recent_sales.pop()
        till = self.request("/cash")["day"]
        shortfall = total + 10000 - Decimal(till["expectedCash"])
        if shortfall > 0:
            self.request(f"/cash/{till['id']}/movements", key() | {"kind": "cash_in",
                         "amount": money(shortfall), "reason": "İade öncesi kasa takviyesi",
                         "reference": f"IADE-{sale_id}"})
        self.request(f"/sales/{sale_id}/refund", {})
        self.stock.extend(parts)
        self.counts["returns"] += 1
        self.totals["refundsTry"] += total

    def workshop(self, day, index):
        customer = self.random.choice(self.customers)
        base = key() | {"customerId": customer, "quantity": 1}
        self.request("/workshop/jobs", base | {"kind": "custody", "description": "22 ayar burma bilezik · emanet",
                     "holder": "Emanet kasası", "physicalGrams": "11.250", "metalGrams": "11.250", "fineness": 916})
        repair = self.request("/workshop/jobs", base | key() | {"kind": "repair", "description": "Alyans ölçü küçültme",
                              "holder": "Tezgâh teslimi", "amount": "650.00"})
        path = f"/workshop/jobs/{repair['id']}/events"
        self.request(path, key() | {"action": "sent", "holder": "Yediveren Atölyesi", "note": "Ölçü 14’ten 13’e"})
        if index % 2:
            self.request(path, key() | {"action": "ready", "holder": "Tezgâh", "note": "Yüzey polisajı tamamlandı"})
        if index % 3 == 0 and index % 2:
            self.request(path, key() | {"action": "collected", "expectedCash": "650.00", "note": "Bedel tahsil edildi"})
            self.request(path, key() | {"action": "delivered", "holder": "Müşteri", "note": "Ürün müşteriye teslim edildi"})
        self.request("/workshop/jobs", base | key() | {"kind": "order", "description": "İsim işlemeli 14 ayar kolye",
                     "targetDate": (day + timedelta(days=12)).isoformat(), "amount": "18900.00", "deposit": "3500.00"})
        self.counts["workshopJobs"] += 3

    def buy_scrap(self, index):
        weight = f"{Decimal('2.040') + Decimal(index % 12) / 10:.3f}"
        self.request("/gold/receipts", key() | {
            "weighing": {"customerId": self.random.choice(self.customers), "physicalGrams": weight, "metalGrams": weight,
                         "fineness": (585, 750, 916)[index % 3], "agreedAmount": money(2150 + index * 11)},
            "expectedUnitPrice": "800.00", "settlement": "cash",
        })
        self.counts["scrapReceipts"] += 1

    def open(self, opening):
        return self.request("/cash/open", {"openingAmount": opening})

    def close(self, day):
        current = self.request("/cash")["day"]
        equal("Aynı kasa günü kapatılır", day["id"], current["id"])
        self.request(f"/cash/{day['id']}/close", {"countedCash": current["expectedCash"]}, status=200)
        self.counts["closedDays"] += 1

    def count_stock(self, *, apply):
        count = self.request("/stock-operations/counts", key())
        path = f"/stock-operations/counts/{count['header']['id']}"
        for barcode, _ in self.stock[1:]:
            self.request(path + "/scan", {"barcode": barcode})
        result = self.request(path + "/finish", {})
        equal("Sayımda bir parça eksik", 1, sum(row["expected"] and not row["scanned"] for row in result["rows"]))
        if apply:
            self.request(path + "/apply", {"reason": "Vitrin sayım farkı, yönetici onayladı"})
            self.stock.pop(0)
        self.counts["stockCounts"] += 1

    def check(self, first, last):
        path = f"?period=custom&from={first}&to={last}"
        sales = self.request("/reports/sales" + path)["data"]
        purchases = self.request("/reports/purchases" + path)["data"]
        stock = self.request("/reports/stock" + path)["data"]
        cash = self.request("/reports/cash" + path)["data"]
        accounts = self.request("/reports/accounts" + path)["data"]
        equal("Rapor satış ve iade toplamı", money(self.totals["grossSalesTry"] - self.totals["refundsTry"]), sales["netSales"])
        equal("Rapor alış toplamı", money(self.totals["purchasesTry"]), purchases["netPurchases"])
        equal("Rapor eldeki tekil ürün adedi", len(self.stock), stock["current"]["count"])
        equal("Rapor kasa günü adedi", self.counts["closedDays"] + 1, len(cash["days"]))
        equal("Başka işletme erişimi", None, self.request("/store-day", status=404, branch=2))
        for month in sorted(self.report_months):
            rows = self.request(f"/reports/sales?period=monthly&from={month}-01")["data"]["rows"]
            equal(f"{month} içinde satış hareketleri", True, len(rows) > 0)
        print(f"DEMO-REPORT[{self.branch}] Geçti · {first}–{last} · "
              f"{dict(self.counts)} · Eldeki parça {stock['current']['count']} · "
              f"fiziksel {stock['current']['physicalGrams']} g · has {stock['current']['fineGrams']} g · "
              f"brüt satış {money(self.totals['grossSalesTry'])} TL · net satış {sales['netSales']} TL · "
              f"alış {purchases['netPurchases']} TL · kasa hareketi {len(cash['movements'])} · "
              f"cari hareket {len(accounts['movements'])}", flush=True)


def seed_retail_samples(api, token, clock, db):
    """Build four months of commercial activity and leave a real-time open business day."""
    from panel_fixture import refresh_commerce_rates

    now = datetime.now(ISTANBUL)
    today = now.date()
    first = today - timedelta(days=HISTORY_DAYS)
    days = [first + timedelta(days=index) for index in range(HISTORY_DAYS)]
    branches = [RetailBranch(api, token, 1, 150, 12), RetailBranch(api, token, 3, 75, 7)]
    for branch in branches:
        branch.request("/payments/pos-rules", {"bank": "Pera Demo POS", "minInstallments": 1,
                       "maxInstallments": 1, "percent": "1.15", "expectedRevision": 0})
        branch.request("/payments/pos-rules", {"bank": "Pera Demo POS", "minInstallments": 2,
                       "maxInstallments": 6, "percent": "2.30", "expectedRevision": 0})
        label = "Sedefhan Kuyumculuk · Merkez" if branch.branch == 1 else "Sedefhan Kuyumculuk · Ek Şube"
        branch.request("/documents/settings", {"receipt": {"storeName": label, "paper": "80mm", "fontSize": 11},
                       "issuer": ISSUER | {"name": label}}, status=200)

    for index, day in enumerate(days):
        if day.weekday() == 6:
            continue
        clock.write_text(datetime.combine(day, time(10, 7), ISTANBUL).isoformat(), encoding="utf-8")
        for branch in branches:
            till = branch.open(money(branch.random.randrange(72000, 96001, 500) if branch.branch == 1 else
                                    branch.random.randrange(43000, 61001, 500)))
            if not branch.stock:
                lineup = branch.cards * (5 if branch.branch == 1 else 4)
                for offset in range(0, len(lineup), 20):
                    branch.receive(lineup[offset:offset + 20])
            if index % 3 == 0:
                branch.receive(branch.random.choices(branch.cards, k=18 if branch.branch == 1 else 10))
            volume = branch.random.randint(3, 7) if branch.branch == 1 else branch.random.randint(1, 4)
            if day.weekday() == 5:
                volume += 2
            for step in range(volume):
                clock.write_text(datetime.combine(day, time(11 + step // 2, 5 + step * 6), ISTANBUL).isoformat(), encoding="utf-8")
                branch.sell(branch.counts["sales"], issue_document=index % 12 == 2 and step == 0)
            if index % 11 == 2 and branch.recent_sales:
                branch.return_sale()
            if index % 6 == 0:
                branch.request(f"/cash/{till['id']}/movements", key() | {"kind": "expense",
                    "amount": money(180 + index * 4), "reason": "Etiket sarfı ve atölye ulaşımı", "reference": f"EXP-{index:03d}"})
                branch.buy_scrap(index)
            if index % 2 == 0:
                branch.pay_supplier(Decimal("46000.00") if branch.branch == 1 else Decimal("26000.00"))
            if index % 10 == 3:
                branch.workshop(day, index)
            clock.write_text(datetime.combine(day, time(18, 20), ISTANBUL).isoformat(), encoding="utf-8")
            branch.close(till)
            branch.report_months.add(day.strftime("%Y-%m"))
            clock.write_text(datetime.combine(day, time(10, 7), ISTANBUL).isoformat(), encoding="utf-8")
        if index % 20 == 0:
            print(f"Demo işlem geçmişi · {day} tamamlandı", flush=True)

    clock.write_text("system", encoding="utf-8")
    refresh_commerce_rates(db)
    for branch in branches:
        branch.open("85000.00" if branch.branch == 1 else "52000.00")
        branch.receive(branch.random.choices(branch.cards, k=12))
        for offset in range(4):
            branch.sell(branch.counts["sales"], issue_document=offset == 0)
        branch.buy_scrap(121)
        branch.workshop(today, 121)
    main, annex = branches
    for unit, quantity, rate in (("USD", "250", "34"), ("EUR", "150", "37")):
        main.request("/payments/currency", key() | {"unit": unit, "direction": "buy", "quantity": quantity, "expectedRate": rate})
    parts = main.stock[:3]
    transfer = main.request("/stock-operations/transfers", key() | {"target": "3", "barcodes": [part[0] for part in parts]})
    path = f"/stock-operations/transfers/1/{transfer['header']['id']}"
    main.request(path + "/send", {})
    annex.request(path + "/receive", {})
    for part in parts:
        main.stock.remove(part)
    annex.stock.extend(parts)
    main.count_stock(apply=True)
    annex.count_stock(apply=False)
    for branch in branches:
        branch.check(first, today)
