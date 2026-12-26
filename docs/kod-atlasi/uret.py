"""Depodaki ürün ve test kaynaklarından çevrimdışı Türkçe başvuru dosyası üretir."""
import json
import re
import subprocess
from pathlib import Path

from satirlar import describe
from uyarilar import warnings

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
EXT = {'.cs', '.csproj', '.ts', '.tsx', '.css', '.mjs', '.sql', '.py', '.yml', '.csv', '.json'}
EXTRA = {'.nvmrc', '.env.example', '.gitignore', 'src/web/.npmrc'}
AREAS = {
    'access': 3, 'kullanicilar': 3, 'price-rule': 4, 'market-prices': 5, 'fiyatlar': 5,
    'price-display': 6, '[screen]': 6, 'stok': 7, 'inventory': 7, 'tv': 8, 'kasa': 9,
    'cash': 9, 'satis': 10, 'sales': 10, 'cari': 11, 'accounts': 11, 'odemeler': 12,
    'payments': 12, 'altin': 13, 'gold': 13, 'belgeler': 14, 'documents': 14,
    'raporlar': 15, 'reports': 15, 'store-day': 15, 'atolye': 16, 'workshop': 16,
    'stok-islemleri': 17, 'stock-operations': 17,
}


def declared_files():
    # Git'e henüz eklenmemiş dosyalardan yalnız katalogda tam yoluyla belirtilenleri al.
    return {p for p in catalog() if p.startswith(('src/', 'tests/')) and '..' not in Path(p).parts
            and (ROOT / p).is_file() and not (ROOT / p).is_symlink()}


def sources():
    tracked = subprocess.check_output(['git', 'ls-files', '-z'], cwd=ROOT).decode().split('\0')
    return [p for p in sorted(set(tracked) | declared_files()) if p in EXTRA or p == 'global.json' or
            (p.startswith(('src/', 'tests/', 'db/', 'scripts/', '.github/')) and Path(p).suffix in EXT)]


def catalog():
    index = {}
    for line in (HERE / 'dosyalar.txt').read_text().splitlines():
        key, info = line.split(' ', 1)
        if key == '#':
            section = int(info)
        else:
            index[key] = (section, info)
    return index


def role(p, index, titles):
    if p in index:
        return index[p]
    name = Path(p).name
    if name in index:
        return index[name]
    section = next((AREAS[k] for k in Path(p).parts if k in AREAS), 2)
    if p.endswith('.csv'):
        return 17, 'Açılış ayrıştırıcısı için örnek sütunlar ve veri. ' + (
            'Hatalı satır davranışını denemek için kullanılır.' if 'hatali' in p else 'İlk satır alan adlarını taşır.')
    if name == 'route.ts':
        if '/v1/' in p or '/v2/' in p:
            section = 8 if '/tv/' in p else 4 if '/v1/' in p else 6
        path = p.split('/app')[1][:-9]
        return section, f'{path} için Next.js isteklerini karşılar. Köşeli parantezler dinamik yol değerlerini belirtir.'
    if name == 'page.tsx':
        if '/[screen]/' in p:
            return 6, 'TV ve vitrin yolunu doğrular. Şube verilmemişse demo seçer, geçersiz ekranda 404 üretir.'
        path = p.split('/app')[1][:-9] or '/'
        if path == '/panel':
            section = 15
        return section, f'{path} adresinin Next.js girişidir. ' + ('Panele giden bağlantıyı gösterir.' if path == '/' else titles[section] + ' bölümünü açar.')
    if name == 'layout.tsx':
        return 2, ('Panel sayfalarını ortak oturum ve yükleme görünümüyle sarar.' if '/panel/' in p
                   else 'Kök HTML yapısını ve sayfa üst verisini tanımlar.')
    if p.endswith('.css'):
        label = {'home': 'Giriş sayfası', 'globals': 'Uygulamanın geneli', 'panel': 'Panelin ortak bileşenleri',
                 'panel-sign-in': 'Oturum açma ekranı', 'panel-brand': 'Marka işareti',
                 'store-day': 'Mağaza özeti'}.get(name.split('.')[0], titles[section])
        return (15 if name.startswith('store-day') else section), f'{label} için yerleşim, görünüm ve stil kurallarını tanımlar.'
    raise ValueError('Eksik dosya açıklaması ' + p)


def read(p):
    lines = (ROOT / p).read_text().splitlines()
    if p == '.env.example':
        return [s.split('=', 1)[0] + '=<gizli>' if '=' in s and not s.startswith('#') else s for s in lines]
    return lines


def routes(files):
    """Minimal API yol önekleri ile tek tek eşlemeleri birleştirir."""
    result = []
    constants = {}
    for f in files:
        if f['path'].startswith('src/api/'):
            constants.update(re.findall(r'const string (Prefix|feed) = "([^"]+)"', '\n'.join(f['code'])))
    for i, f in enumerate(files):
        if not f['path'].startswith('src/api/'):
            continue
        groups = {'app': '', 'group': constants.get('Prefix', '')}
        for n, line in enumerate(f['code'], 1):
            m = re.search(r'var (\w+) = app.MapGroup\((".*?"|\w+)\)', line)
            if m:
                key, arg = m.groups()
                groups[key] = constants.get(arg, arg.strip('"'))
            m = re.search(r'(\w+)\.Map(Get|Post|Put|Delete|Patch)\(([^,]+),', line)
            if m:
                owner, verb, tail = m.groups()
                path = groups[owner] + ''.join(constants.get(t, t.strip('"')) for t in tail.split(' + '))
                result.append([verb.upper(), path, i, n])
    return result


def scenarios(files):
    """Statik olarak yazılmış test kimliklerini kaynak satırlarına bağlar."""
    cases = []
    for i,f in enumerate(files):
        if not f['path'].startswith('tests/'):
            continue
        for n,line in enumerate(f['code'],1):
            m = re.match(r'^\s*(?:Case\()?"([A-Z][A-Z0-9]*-[^"]+)"[:,] \(?"([^"]{12,})"',line)
            if m and ' ' in m[2]:
                cases.append([i,n,m[1],m[2]])
    return cases


def build():
    sections = [[]] + [part.strip().split('\n\n') for part in (HERE / 'ozellikler.md').read_text().split('\n## ')[1:]]
    titles = [''] + [part[0] for part in sections[1:]]
    index = catalog()
    files = []
    for p in sources():
        area, info = role(p, index, titles)
        lines = read(p)
        notes, symbols = describe(p, lines)
        files.append(dict(path=p, area=area, info=info, code=lines, notes=notes, symbols=symbols))
    data = dict(sections=sections, files=files, routes=routes(files), cases=scenarios(files), warnings=warnings(files),
                version=subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT).decode().strip())
    raw = json.dumps(data, ensure_ascii=False, separators=(',', ':')).replace('<', r'\u003c')
    page = (HERE / 'sayfa.html.in').read_text().replace('@@DATA@@', raw)
    (HERE / 'index.html').write_text(page)
    print(len(files), 'dosya,', sum(len(f['code']) for f in files), 'satır,', len(data['routes']), 'HTTP eşlemesi')


if __name__ == '__main__':
    build()
