"""Çevrimdışı rehberin kapsamını ve kaynak bağlantılarını denetler."""
import json
import re
import subprocess
from pathlib import Path
from uret import declared_files

page = Path(__file__).with_name('index.html').read_text()
data = json.loads(page.split('type="application/json">', 1)[1].split('</script>', 1)[0])
paths = subprocess.check_output(['git','ls-files','-z']).decode().split('\0')
wanted = {p for p in paths if p in ('.nvmrc','.env.example','.gitignore','src/web/.npmrc') or
          (not p.startswith(('docs/','output/')) and re.search(r'\.(cs|csproj|css|csv|json|mjs|py|sql|tsx?|yml)$',p))}
files = data['files']
wanted.update(declared_files())
assert len(files) == len(wanted) and {f['path'] for f in files} == wanted, 'Kapsam hatası'
assert data['version'] == subprocess.check_output(['git','rev-parse','HEAD']).decode().strip()
lines = symbols = 0
for f in files:
    path = f['path']
    original = Path(path).read_text().splitlines()
    if path == '.env.example':
        original = [re.sub('^([^#=]+)=.*$',r'\1=<gizli>',s) for s in original]
    assert f['code'] == original, path
    assert len(f['notes']) == len(original) and all(n.strip() for n in f['notes']), path
    assert f['info'] and 0 < f['area'] < len(data['sections']), path
    for n, symbol in f['symbols']:
        assert symbol in original[n-1], path
        symbols += 1
    lines += len(original)
assert len(data['sections']) == 19
assert all(any(f['area']==n for f in files) for n in range(1,19))
for part in data['sections']:
    for name in re.findall(r'\x60([^\x60 ]+\.\w+)\x60', '\n'.join(part)):
        assert sum(Path(f['path']).name == name for f in files)==1, name
maps = {(i,n) for i,f in enumerate(files) if f['path'].startswith('src/api/')
        for n,s in enumerate(f['code'],1) if re.search(r'\.Map(Get|Post|Put|Patch|Delete)\(',s)}
assert maps == {(i,n) for v,p,i,n in data['routes']}
for verb,route,i,n in data['routes']:
    assert route.startswith(('/api/','/health/')) and ('Map'+verb.title()+'(') in files[i]['code'][n-1]
for i,n,key,expected in data['cases']:
    f=files[i]
    assert f['path'].startswith('tests/') and key in f['code'][n-1] and expected in f['code'][n-1]
assert {'U-05[89s]','U-05[90s]','T12-SALE[basket]'} <= {case[2] for case in data['cases']}
print(len(data['cases']), 'bağlı test senaryosu.')
assert '5.055' in next(f for f in files if f['path'].endswith('/PriceCalculator.cs'))['notes'][26]
assert 'beş saniye' in ' '.join(next(f for f in files if f['path'].endswith('/use-market-prices.ts'))['notes'])
assert not re.search(r'-----BEGIN [A-Z ]*PRIVATE KEY-----|https?://[^/ "\n]+:[^/ "\n]+@',page)
print(f'{len(files)} dosya, {lines} satır ve not, {symbols} bildirim, {len(maps)} HTTP eşlemesi, 18 bölüm. Kaynak ve bağlantı kontrolleri tamamlandı.')

warnings = data['warnings']
assert len(warnings) == len({tuple(row) for row in warnings})
for i, n, code, message, extra in warnings:
    origin = files[i]['code'][n-1]
    if message not in origin:
        assert files[i]['path'].endswith('/cash-register.tsx')
        assert all(part.strip() in origin for part in re.split(r'\{.*?\}', message.replace('Önceki kasa', 'kasa').replace('tarihli kasa', 'tarihli{} kasa'))), (i,n)
    assert not code or code in origin or code in '\n'.join(files[i]['code'][max(0,n-5):n])
assert {files[i]['area'] for i, *_ in warnings} == set(range(2,18)) - {6}
assert {'last_admin','previous_day_open','count_mismatch','price_changed','payment_quote_changed',
        'invalid_package','gold_not_reconciled','provider_timeout','incoming_total_mismatch'} <= {w[2] for w in warnings}
assert any('taslağa zaten eklendi' in row[3] and row[4] for row in warnings)
assert any('POS ödemesi reddedildi.' in row[3] and not row[4] for row in warnings)
print(sum(not row[4] for row in warnings), 'kırmızı uyarı.')
print(len(warnings), 'uyarı kaynağı ve satır bağlantısı doğrulandı.')
