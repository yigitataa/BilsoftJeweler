"""Paneldeki hata sözlükleri ve bileşen içindeki uyarı metinleri."""
import re
from pathlib import Path

# Sözlük dışındaki satırlar. Aynı mesajın farklı koşulları ayrı tutulur.
DIRECT = {
    'panel-sign-in': [54, 68, 75],
    'user-directory': [74, 80, 104, 113],
    'market-management': [49, 58, 59, 62, 76],
    'price-rule': [11, 12, 88, 110, 115, 116, 118],
    'prices': [81],
    'inventory': [23, 24, 25, 26, 27, 28, 30, 31, 32, 174, 197, 198, 227, 324],
    'tv-editor': [13, 26, 50, 58, 65, 76, 79],
    'cash-register': [92, 93, 94, 95, 221, 234, 281, 282, 389, 399],
    'quick-sale': [131, 133, 134, 137, 200, 209, 251, 284, 323, 414, 452, 520, 521, 522],
    'accounts': [114, 125, 174, 175, 176, 177, 279, 317, 350],
    'purchase-documents': [49],
    'fine-settlement': [149, 152, 160, 161],
    'payment-api': [70],
    'gold-desk': [116, 165, 166, 222],
    'document-api': [52],
    'document-settings': [73],
    'e-documents': [77],
    'reports': [124, 125],
    'store-day': [73],
    'workshop-api': [53],
    'workshop-desk': [88],
    'stock-ops-api': [76, 78],
    'opening': [64],
    'transfers': [60, 61, 84],
    'job-forms': [94],
    'panel-session': [256, 268],
}
TABLE = re.compile(r'const (errors|messages|paymentErrors|errorMessages|loginErrors|providerErrors): Record<string, string> = \{')
PAIR = re.compile(r'"?(\w+)"?: "([^"]+)"')
TEXT = re.compile(r'"([^"]+\.)"|>([^<>]+\.)<|^\s*([A-ZİŞÇÖÜĞ][^<>]+\.)\s*$')


# Panelde normal metin, yetki ipucu veya sarı bildirim olarak gösterilenler.
SUPPLEMENT = {
    'panel-sign-in': DIRECT['panel-sign-in'] + list(range(15, 19)),
    'panel-session': [268],
    'inventory': [25, 174, 197, 198, 227, 324],
    'cash-register': [281, 282, 399],
    'accounts': [317, 350],
    'fine-settlement': [149, 152],
    'quick-sale': [323],
    'job-forms': [94],
    'transfers': [61, 84],
}


def warnings(files):
    rows = []
    for i, file in enumerate(files):
        path = Path(file['path'])
        if Path('src/web/app/panel') not in path.parents or path.suffix not in ('.ts', '.tsx'):
            continue
        name = path.stem
        table = False
        for n, line in enumerate(file['code'], 1):
            if TABLE.search(line):
                table = True
            elif table and line.startswith('};'):
                table = False
            elif table:
                for code, message in PAIR.findall(line):
                    rows.append([i, n, code, message])
            elif name == 'e-documents' and 'uncertain: "' in line:
                for code, message in PAIR.findall(line):
                    if code in ('uncertain', 'failed'):
                        rows.append([i, n, code, message])
            elif n in DIRECT.get(name, ()):
                matches = TEXT.findall(line)
                if not matches:
                    raise ValueError(f'Uyarı metnini kontrol et: {name} {n}')
                for match in matches:
                    message = ''.join(match)
                    if message != 'Has gram kuru yükleniyor…':
                        rows.append([i, n, '', message])
            elif name == 'cash-register':
                case = re.search(r'case "(\w+)": return "([^"]+)"', line)
                if case:
                    rows.append([i, n, case[1], case[2]])
                elif n == 79:
                    rows.append([i, n, 'previous_day_open', '{Tarih} tarihli kasa açık. Önce bu günü kapatın.'])
                    rows.append([i, n, 'previous_day_open', 'Önceki kasa açık. Önce bu günü kapatın.'])
                elif n == 89:
                    rows.append([i, n, 'count_mismatch', TEXT.search(line)[1]])
                elif n == 88:
                    rows.append([i, n, 'count_mismatch', 'Kasa açık kaldı. Beklenen {tutar}, sayılan {tutar}, fark {fark}.'])
                elif n == 330:
                    rows.append([i, n, '', '{Tarih} tarihli kasa hâlâ açık. Bugünün kasasını açmadan önce bu günü kapatın.'])
    indexed = {}
    for i, n, *_ in rows:
        indexed.setdefault(Path(files[i]['path']).stem, set()).add(n)
    for name, numbers in DIRECT.items():
        missing = set(numbers) - indexed.get(name, set())
        if missing:
            raise ValueError(f'Eksik uyarı: {name} {missing}')
    for row in rows:
        i, n, code, message = row
        name = Path(files[i]['path']).stem
        extra = n in SUPPLEMENT.get(name, ())
        if name == 'stock-ops-api' and code in ('duplicate_barcode', 'unknown_barcode', 'other_branch'):
            extra = True
        row.append(extra)
    return rows
