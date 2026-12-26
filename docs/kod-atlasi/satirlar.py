import re
from pathlib import Path
from kurallar import STATUS, MATCH, config, css, field, short, sql


DECL = [
    (r'^(?:(?:public|internal|private|protected|static|abstract|partial|sealed|export|default|readonly|async)\s+)*(class|interface|record|enum|type|function|def)\s+(\w+)', None),
    (r'^(?:public|private|internal|protected)\s+(?:(?:static|async|override|partial|virtual)\s+)*(?:[\w.<>?,\[\]]+|\(.+\)|Task<.+>)\s+(\w+)(?:<\w+>)?\(', 'metot'),
    (r'^(?:export )?const (\w+)\s*=\s*(?:useCallback\()?(?:async )?\([^)]*\)\s*=>', 'işlev'),
    (r'^CREATE (?:OR REPLACE )?(?:UNIQUE )?(?:FUNCTION|TABLE|POLICY|INDEX|SCHEMA) ([\w.]+)', 'SQL'),
]
KINDS = {'class':'sınıf','def':'işlev','function':'işlev','record':'veri kaydı','interface':'arayüz','enum':'sıralama türü','type':'tür'}
STEPS = {
    'try':'Hata oluşursa catch veya except dalına geçilebilecek işlemleri başlatır.',
    'finally':'Sonuç ne olursa olsun temizlik işlemlerini yürütür.',
    'else':'Önceki koşul sağlanmadığında bu dala geçer.', 'catch':'Beklenen işlem başarısız olduğunda hata yoluna girer.',
    'break':'Geçerli döngüden veya seçim bloğundan çıkar.', 'continue':'Bu turu bitirip sıradaki öğeye geçer.',
    'return':'Sonraki adımlara geçmeden bu çağrıdan çıkar.', 'pass':'Bu dalda ek işlem yapmaz.',
    'return null':'İşlevi değer üretmeden null ile bitirir.', 'return false':'Mantıksal sonucun olumsuz olduğunu bildirir.',
    'return true':'Mantıksal sonucun olumlu olduğunu bildirir.', 'return 0':'Başarı kodu olarak sıfır döndürür.',
    'return (':'Çok satıra yayılan dönüş ifadesini başlatır.', 'return () =>':'Etki yeniden kurulurken veya bileşen kaldırılırken çalışacak temizliği tanımlar.',
    '"use client"':'Next.js istemci bileşeni sınırını kurar. React durumu ve tarayıcı olayları kullanılabilir.',
    'return Results.NotFound()':'HTTP 404 döndürür. Kaynak bulunamadı veya erişime açık değil.',
    'return Results.BadRequest()':'Geçersiz istek için HTTP 400 döndürür.',
    'return Results.Forbid()':'Kimliği bilinen kullanıcıya yetersiz izin nedeniyle 403 döndürür.',
    'return Results.Challenge()':'Kimlik doğrulaması gerektiğini bildiren yanıtı başlatır.',
    'return NotReady()':'Hazırlık hatasını 503 not_ready yanıtına çevirir.',
}
SPECIAL = [l.split('|') for l in """BeginTransactionAsync(IsolationLevel.RepeatableRead|Bu işlemdeki birden çok sorgunun aynı veri görüntüsünü okumasını sağlar.
BeginTransactionAsync(IsolationLevel.ReadCommitted|Her sorguda o noktaya kadar kalıcılaşmış kayıtları gören işlem açar.
BeginTransactionAsync(|Bağlantıda işlem açar. Commit yapılmadan kapsam kapanırsa değişiklikler geri alınır.
ExecuteNonQueryAsync(|Satır kümesi beklemeden SQL komutunu yürütür. Etkilenen satır sayısı denetimde kullanılabilir.
ExecuteScalarAsync(|Sorgunun ilk satırındaki ilk değeri alır. Sonuç yoksa null gelebilir.
ExecuteReaderAsync(|Bir veya daha fazla sütunu sırayla okumak üzere sorguyu çalıştırır.
Guid.NewGuid()|Yeni bir UUID oluşturur.
Guid.TryParse(|Metnin geçerli UUID biçimine dönüşüp dönüşmediğini denetler.
decimal.TryParse(|Sayısal metni belirtilen biçimle decimal değere çevirmeyi dener.
decimal.Round(|Ondalık değeri belirtilen hassasiyete yuvarlar.
CultureInfo.InvariantCulture|Makinenin bölgesel ayarlarının sayı veya zaman biçimini değiştirmesini önler.
clock.GetUtcNow()|Yapılandırılmış saatten UTC anını okur. Testte saat değiştirilebilir.
CancellationTokenSource.CreateLinkedTokenSource|Üst iptal sinyalini yerel iptal yönetimine bağlar.
.RequestAborted|HTTP bağlantısı kapanırsa alttaki işlemin iptal edilebilmesi için sinyali iletir.
JsonSerializer.Serialize|Nesneyi saklama veya aktarım için JSON biçimine çevirir.
JsonSerializer.Deserialize|JSON verisini C# nesnesine dönüştürür.
JSON.stringify(|Veriyi JSON metnine çevirir.
JSON.parse(|JSON metnini JavaScript değerine dönüştürür.
.json()|Yanıt gövdesini JSON olarak ayrıştırır.
AbortSignal.timeout(|Ağ isteğinin süresini milisaniye cinsinden sınırlar.
.abort()|Devam eden işlem için iptal sinyali yollar.
.clearInterval(|Tekrarlanan zamanlayıcıyı durdurur.
.clearTimeout(|Henüz çalışmamış tek seferlik zamanlayıcıyı kaldırır.
.removeEventListener(|Bileşen artık dinlemesin diye daha önce kaydedilen olayı ayırır.
.addEventListener(|Tarayıcı olayını karşılayacak işlevi kaydeder.
.setInterval(|Belirtilen milisaniye aralığında işlemi tekrarlar.
.setTimeout(|Gecikmeden sonra bir kez çalışacak işlem planlar.
performance.now()|Yerel geçen süreyi duvar saatindeki değişikliklerden bağımsız ölçer.
encodeURIComponent(|Dinamik değeri URL parçasına güvenle yerleştirilecek biçime kodlar.
useRef|Yeniden çizimler arasında korunan ve değişince tek başına çizim başlatmayan bir referans tutar.
useCallback(|Bağımlılıklar aynı kaldıkça işlev başvurusunu korur.
useMemo(|Hesaplanan sonucu bağımlılıklar değişene kadar yeniden kullanır.
crypto.randomUUID()|Tekrar gönderimlerde aynı isteği tanımlayabilmek için bir UUID üretir.
response.ok|HTTP başarı aralığına göre sonraki yolu belirler.
panelApiRequest(|İsteği panel sunucusundan kimlik bilgisiyle API'ye iletir.
proxyPanelResponse(|API sonucunu panel tarayıcısına aktarılacak yanıta dönüştürür.
newContext(|Test çerezlerini ve tarayıcı durumunu ayrı bir bağlamda tutar.
.newPage()|Bu test bağlamında yeni sekme açar.
.screenshot(|Mevcut görünümü görsel kanıt olarak kaydeder.
.click(|Hedefe kullanıcı tıklaması gönderir.
.fill(|Form alanını verilen değerle doldurur.
.press(|Odaktaki öğeye tuş olayı gönderir.
.selectOption(|Açılır listede istenen seçimi yapar.
.waitFor(|Öğe beklenen duruma gelene kadar bekler.
.goto(|Test sekmesini seçilen adrese götürür.
.getByRole(|Öğeyi erişilebilir rolü ve varsa adıyla bulur.
.getByLabel(|Form denetimini bağlı etiket metninden bulur.
.getByText(|Görünen metinle eşleşen öğeyi bulur.
page.evaluate(|İfadeyi tarayıcının sayfa bağlamında çalıştırır.
page.route(|Test için ağ isteğini kesip denetimli bir yanıt vermeye olanak tanır.
subprocess.run(|Alt komutu çalıştırıp tamamlanmasını bekler.
subprocess.Popen(|Alt süreci başlatır, izlenebilmesi için süreç nesnesi verir.
uuid4()|Yapay kayıt veya istek için benzersiz bir kimlik oluşturur.
db.migrate(|Senaryonun istediği veritabanı geçişlerini uygular.
db.sql(|Test veritabanına doğrudan SQL gönderir.
json.dumps(|Python değerini JSON metnine dönüştürür.
json.loads(|JSON metnini Python veri yapısına çevirir.
.write_text(|Metni seçilen dosyaya yazar.
.read_text(|Dosya içeriğini metin olarak okur.
.append(|Koleksiyonun sonuna yeni öğe ekler.
.push(|Dizinin sonuna yeni öğe ekler.
.Add(|Koleksiyona yeni kayıt ekler.
.Where(|Koleksiyonu koşulu sağlayan kayıtlarla sınırlar.
.Select(|Her öğeyi yeni bir temsile dönüştürür.
.filter(|Koşulu sağlayan öğelerden yeni dizi oluşturur.
.map(|Dizi elemanlarını tek tek yeni değerlere dönüştürür.
.reduce(|Öğeleri sırayla birikimli sonuca katar.
.find(|Koşula uyan ilk öğeyi arar.""".splitlines()]


def statement(s, before, scope, path):
    if s.startswith('return () => {') and len(s)>14:
        return 'Bileşen kapanırken veya etki yenilenirken çalıştırılacak temizlik → ' + short(s[14:])
    if s.startswith(('}, cancel)', '}, cancellationToken)')):
        return 'İşlem gövdesini kapatır ve iptal sinyalini dış çağrıya iletir.'
    if s.startswith('</'):
        return 'İçeriği tamamlanan öğeleri kapatır → ' + ', '.join(re.findall(r'</([\w.]*)',s)) .strip(', ') if not re.search(r'<[A-Za-z]',s) and s!='</>' else 'İç içe görünümün bir kısmını bitirir → ' + short(s)
    if s.startswith('finally {'): return 'Başarıda ve hatada işlem durumunu temizler → ' + short(s[9:])
    if s.startswith('@'): return 'Sonraki işlevin çağrılma biçimini belirleyen dekoratör → ' + s
    if re.match(r'^["\x27][A-Z][\w-]*\[.+?\]["\x27]:',s): return 'Parametreli testin kimliğini ve beklenen davranışını kaydeder → ' + short(s,145)
    if re.match(r'^\w+(?:, \w+)+ = ',s): return 'Dönen değerleri sırasıyla şu değişkenlere dağıtır → ' + s.split(' = ')[0]
    if s.startswith(('await using (','using (')):
        return 'Kaynağı bu blokla sınırlar ve çıkışta serbest bırakır → ' + short(s.split('(',1)[1])
    if s.startswith('await ') and s.endswith(';') and '(' not in s:
        return 'Daha önce başlatılmış işlemin tamamlanmasını bekler → ' + s[6:].rstrip(';')
    if s.startswith('lambda '): return 'Bu senaryo için kısa bir çağrı işlevi tanımlar → ' + short(s[7:])
    if '.focus(' in s: return 'Klavye odağını ilgili denetime taşır → ' + short(s.split('.focus(')[0])
    if s.startswith('] as const'): return 'Sabit dizinin öğelerini dar ve salt okunur türlerle korur.'
    if s.startswith('if __name__'): return 'Dosya doğrudan program olarak başlatıldığında ana akışa girer.'
    if s.startswith(('(', '[')) and ',' in s and path.endswith(('.py','.mjs')):
        return 'Bu testte birlikte kullanılan değerleri sırasıyla gruplar → ' + short(s)
    if path.endswith('.mjs') and not s.startswith(('assert.', 'if ')):
        for key,explain in [('.click(', 'Tıklar'),('.fill(', 'Form alanına değer girer'),('.press(', 'Tuş gönderir'),('.waitFor(', 'Öğenin istenen duruma geçmesini bekler')]:
            if key in s: return explain + ' → ' + short(s.removeprefix('await '),110)
    if path.endswith(('.tsx','.ts')):
        m = re.match(r'(set[A-Z]\w+)\((.*)\);$',s)
        if m:
            key=m[1][3:]
            return field(key[:1].lower()+key[1:]) + ' durumunu günceller → ' + short(m[2])
    simple = s.strip('}; :{')
    if simple in STEPS:
        if simple == 'return null' and path.endswith('PriceCalculator.cs'):
            return 'Bu durumda geçerli satış fiyatı üretilemez. Çağırana null döndürür.'
        return STEPS[simple]
    if s.startswith(('using ', 'import ', 'from ')) and not s.startswith(('using var','using (')):
        if s.startswith('using '): return s[6:].rstrip(';') + ' içindeki adları kısa biçimde kullanıma açar.'
        module = re.search(r'from [\'"]([^\'"]+)', s)
        return (module[1] + ' modülünden ' if module else '') + 'Bağımlılıkları bu dosyaya alır → ' + short(s.split(' from ')[0].removeprefix('import '))
    if s.startswith('namespace '): return 'Tipleri ' + s[10:].rstrip(';') + ' ad alanında toplar.'
    if s.startswith('"""') and s.endswith('"""') and len(s)>6: return 'Bu betiğin veya işlevin amacını açıklayan Python belge metnidir.'
    if s.startswith('"""'): return 'Çok satırlı metni kapatır.' + (' Devamında konumsal parametreler verilir.' if ',' in s else '')
    if s.startswith(('useEffect(', 'useLayoutEffect(')): return 'React çizimiyle bağlantılı yan etkiyi kurar. Yeniden çalışma koşulları kapanıştaki bağımlılıklardır.'
    if s.startswith('}, ['): return 'Bağımlılıkları belirler → ' + s[3:].rstrip(');') + (' . Boş liste ilk kurulumla sınırlıdır.' if '[]' in s else '.')
    m = re.match(r'const \[(\w+), (\w+)\] = useState(.*)', s)
    if m: return f'{field(m[1])} için React durumu açar. {m[2]} çağrısı yeni değerle ekranı günceller.'
    m = re.search(r'\.Map(Get|Post|Put|Delete|Patch|Group)\(([^,]*)', s)
    if m: return ('Ortak HTTP önekini ve grup kurallarını tanımlar' if m[1]=='Group' else m[1].upper() + ' isteğini karşılayacak işleyiciyi bağlar') + ' → ' + m[2]
    m = re.search(r'Services\.(?:Try)?Add(\w+?)(?:<([^>]+)>)?\(',s)
    if m: return (m[2] or short(s[s.index('(')+1:].strip(');'))) + ' için servis kaydı yapar. ' + {'Singleton':'Uygulama ömründe aynı örnek paylaşılır.', 'HostedService':'Arka planda çalışır.', 'Authorization':'İzin denetimini kurar.'}.get(m[1],m[1])
    if 'CommitAsync(' in s: return ('Koşul sağlandığında ' if s.startswith('if') else '') + f'{scope} işlemindeki yazımları birlikte kalıcılaştırır.'
    if s.startswith(('if ', 'if(', '} else if', 'else if', 'elif ')):
        cond, sep, act = re.split(r'( return\b| throw\b| break;| continue;)',s,maxsplit=1) if re.search(r' return\b| throw\b| break;| continue;',s) else (s,'','')
        cond = re.sub(r'^(?:} )?(?:else )?(?:el)?if\s*','',cond).strip(' {:')
        return ('Koşulu sınar → ' + short(cond) + ('. Sağlanırsa ' + {'return':'döner', 'throw':'hata üretir', 'break;':'döngüyü keser','continue;':'sonraki tura geçer'}[sep.strip()] + (' → ' + short(act.strip(' ;')) if act.strip(' ;') else '.') if sep else ''))
    if s.startswith(('for ', 'foreach ', 'while ')): return 'Döngünün öğelerini veya devam koşulunu belirler → ' + short(s.split(' ',1)[1])
    if s.startswith(('catch ', 'except ')): return 'Bu hatayı yakalayıp ilgili kurtarma yoluna geçer → ' + short(s.split(' ',1)[1].rstrip(':{'))
    if s.startswith(('raise ','throw ')): return 'Normal akışı hata ile keser → ' + short(s.split(' ',1)[1])
    if s.startswith(('switch ', 'switch(')): return 'Değere göre aşağıdaki dallardan birini seçer → ' + short(s[6:])
    if s.startswith(('case ', 'default:')): return 'Eşleşen seçimde yürütülecek dal → ' + short(s)
    if s.startswith(('with ', 'async with ')): return 'Geçici kaynak veya test ortamı açar. Blok bitiminde temizliği çalışır → ' + short(s)
    m = re.match(r'Case\("([^"]+)", "([^"]+)"',s)
    if m: return f'{m[1]} için beklenen davranışı koşucuya kaydeder → {m[2]}'
    if re.match(r'(?:await )?(?:assert\b|[eE]qual\b|check\(|expect\(|verify\()',s):
        return 'Testte karşılaştırır. Uyuşmazlık senaryonun hata vermesine yol açar → ' + short(s,125)
    if s.startswith(('console.log(', 'print(', 'Console.', 'logger.')): return 'Çalışma sonucunu veya tanı bilgisini yazar → ' + short(s)
    if s.startswith(('?', ':')): return ('Koşul doğruysa ' if s[0]=='?' else 'Alternatif dalda ') + 'bu değeri seçer → ' + short(s[1:].strip())
    if s.startswith(('&&', '||', 'and ', 'or ')) or s.endswith(('&&','||')): return 'Çok satırlı koşulun devamını sınar → ' + short(s)
    if s.startswith(('</','</>')) and s.count('<')==1: return 'İçeriği tamamlanan öğeyi kapatır → ' + s.split('>')[0][2:]
    tag = re.search(r'<([A-Za-z][\w.]*)[\s/>]',s)
    if tag and (s.startswith(('<','{','return <')) or '&& <' in s):
        tags = list(dict.fromkeys(re.findall(r'<([a-zA-Z][\w.]*)[\s/>]',s)))
        effect = {'button':'Eylem düğmesi sunar','input':'Kullanıcıdan alan değeri alır','form':'Form girdilerini gönderim olayına bağlar',
                  'label':'Alanı okunabilir bir etiketle tanıtır','option':'Listeye seçim ekler','Link':'Sayfalar arası geçiş verir',
                  'tr':'Tablo satırını oluşturur','td':'Veriyi tablo hücresine yerleştirir','th':'Tablo başlığını tanımlar',
                  'path':'SVG şeklinin izini çizer','svg':'Vektör çizim alanı açar','img':'Görseli yükler','dialog':'İletişim penceresini hazırlar'}.get(tag[1],'Ekran öğelerini oluşturur')
        label = re.findall(r'>([^<>{}]+)<',s)
        events = re.findall(r'(on[A-Z]\w+)=',s)
        return effect + ' → ' + ', '.join(tags) + (' · ' + short(' '.join(label).strip()) if ''.join(label).strip() else '') + (' · Olay ' + ', '.join(events) if events else '')
    m = re.match(r'([a-zA-Z-]+)=["{]',s)
    if m: return f'Öğenin {m[1]} özelliğini bağlar → ' + short(s.split('=',1)[1])
    m = re.match(r'(?:export )?(?:(?:await )?using )?(?:var |const |let |(?:public |internal |private )?(?:static |readonly |const )*[\w<>,.?\[\]]+ )?([\w.]+|\{[^}]+\}|\[[^]]+\])\s*(?:\:\s+[^=]+)?\s*=(?![=>])\s*(.*)',s)
    prefix = (field(m[1]) + ' · ') if m else ('Dönüş · ' if s.startswith('return ') else '')
    if s.startswith('return new("'):
        return 'İşlemin durumunu çağırana bildirir → ' + s.split('"')[1] + (' · ' + short(s.split('"',2)[2].lstrip(', ').rstrip(';)')) if s.split('"',2)[2].startswith(',') else '')
    if 'fetch(' in s: return prefix + 'HTTP isteğini başlatır → ' + short(s.split('fetch(')[1].split(',')[0])
    if 'Results.' in s:
        return 'İşlem sonucunu HTTP yanıtına eşler → ' + short(s)
    cols = re.findall(r'(?:row|reader|rows)\.Get(\w+)(?:<[^>]+>)?\((\d+)\)',s)
    if cols: return prefix + 'Sıfırdan sayılan sorgu sütunlarını okur → ' + ', '.join(idx+' ('+kind+')' for kind,idx in cols)
    for key, explanation in SPECIAL:
        if key in s:
            return prefix + explanation + (' ' + short(s[s.index(key):],65) if key in ('.Add(', '.append(', '.push(', '.fill(', '.click(', '.getByRole(', '.getByText(', '.getByLabel(', '.press(', '.goto(') else '')
    if m:
        return field(m[1]) + (' değerini hazırlar → ' + short(m[2].rstrip(';')) if m[2] else ' için aşağıdaki ifadeyi hesaplamaya başlar.')
    if s.startswith('return '): return 'Çağırana şu sonucu döndürür → ' + short(s[7:].rstrip(';'))
    if s.startswith('...'): return 'Önceki öğe veya alanları yeni yapıya açar → ' + short(s[3:])
    pair = re.match(r'["\x27]?([\w-]+)["\x27]?\??:\s+(.+)',s)
    if pair: return field(pair[1]) + ' alanının türünü veya karşılığını tanımlar → ' + short(pair[2])
    if '=>' in s: return 'Girdi ile sonuç ifadesini eşler → ' + short(s)
    call = re.match(r'(?:await |void |new )*([\w.]+)(?:<[^>]+>)?\((.*)',s)
    if call:
        return ('Tamamlanmasını bekler · ' if 'await ' in s else '') + f'{call[1]} çağrısını yapar' + (' → ' + short(call[2].strip(');')) if call[2].strip(');') else '.')
    if s.startswith('[') and s.endswith(']') and path.endswith('.cs'): return 'Sonraki bildirime derleyici veya serileştirme üst verisi ekler → ' + short(s)
    if s.startswith(('public ','private ','internal ','protected ')): return 'Üyenin erişim düzeyini, türünü ve adını belirler → ' + short(s)
    if re.match(r'^(?:string|long|int|Guid|decimal|bool|DateTimeOffset|CancellationToken|[A-Z]\w+)\??\s+\w+',s):
        return 'İmzadaki veya kayıttaki alanları türleriyle belirtir → ' + short(s)
    if s.startswith('{') and '&&' in s:
        return 'Koşul doğruysa içeriği gösterir → ' + short(s.split('&&')[0][1:])
    if ' ? ' in s and ' : ' in s:
        return 'Koşula göre iki değer arasından seçim yapar → ' + short(s)
    if '&&' in s or '||' in s:
        return 'Önceki denetimi mantıksal koşulla tamamlar → ' + short(s)
    if re.search(r' [+-]= ',s):
        return 'Birikmiş değeri sağdaki miktar kadar değiştirir → ' + short(s)
    if ',' in s and path.endswith('.cs'):
        return 'Çok satırlı ifadeye sıradaki alan veya bağımsız değişkenleri verir → ' + short(s)
    if s.startswith(('}',')',']')): return 'İç içe ifadeyi sonlandırıp dış çağrıya döner → ' + short(s)
    return f'{scope} içinde {short(before,42)} ifadesini tamamlayan bölüm → ' + short(s)


def describe(path, lines):
    suffix = Path(path).suffix
    symbols, notes, context = [], [], []
    scope, table, before = Path(path).stem, '', ''
    raw = style = False
    for n, line in enumerate(lines, 1):
        s = line.strip()
        indent = len(line) - len(line.lstrip())
        if '<style>' in s: style = True
        if '</style>' in s: style = False
        is_sql = suffix == '.sql' or raw
        if s.count('"""') % 2:
            raw = not raw
        if suffix == '.json':
            while context and context[-1][0] >= indent:
                context.pop()
        decl = None
        for pattern, label in DECL:
            match = re.match(pattern, s)
            if match:
                decl = (label or KINDS.get(match[1], match[1]), match[1] if label else match[2])
                break
        if decl:
            kind, scope = decl
            symbols.append([n, scope])
            if kind == 'SQL':
                table = scope
        if not s:
            note = 'Okuma aralığı. Çalıştırılan ifade yok.'
        elif s.startswith(('//','-- ', '#','<!--','/*','; ')) and suffix != '.css':
            note = 'Geliştirici notu. ' + ('Sonraki adım → ' + short(lines[n].strip(),60) if n<len(lines) and lines[n].strip() else 'Çalışma akışına katılmaz.')
        elif re.fullmatch(r'[\[\]{}();,]+', s):
            if s in ('{','[','('):
                note = ('Bloğu' if s=='{' else 'Çok satırlı yapıyı') + ' açar → ' + short(before,65)
            else:
                note = 'Açılan ' + ('bloğu' if '}' in s else 'listeyi' if ']' in s else 'ifadeyi') + ' kapatır.'
        elif suffix == '.css' or (style and '<style>' not in s):
            note = css(s)
        elif suffix == '.csv':
            note = 'Ayrıştırıcının beklediği başlıkları bildirir.' if n==1 else 'Açılış örneği · ' + ', '.join(a+' = '+b for a,b in zip(lines[0].split(';'),s.split(';')))
            if 'hatali' in path and n == 3: note += '. Metal ağırlığı fiziksel ağırlığı aştığı için geçersizdir.'
        elif suffix in ('.json','.yml','.csproj') or Path(path).name.startswith('.'):
            note = config(s,path,' / '.join(c[1] for c in context[-2:]))
            if suffix=='.json' and s.endswith(('{','[')) and '"' in s:
                context.append((indent,s.split('"')[1]))
        elif decl and decl[0]!='SQL':
            note = f'{scope} adlı {kind} tanımını başlatır.'
            if kind in ('metot','işlev') and '(' in s:
                args = s.split('(',1)[1].split(')')[0]
                if args: note += ' Girdi → ' + short(args)
                if '=>' in s: note += ' İşlem → ' + short(s.split('=>',1)[1].strip())
            elif kind in ('veri kaydı','tür','arayüz'):
                note += ' Birlikte taşınacak alanları veya izin verilen değerleri bildirir.'
        elif path.endswith('code128.ts') and re.match(r'^"\d{6}"',s):
            start = (n-3)*10
            note = f'{start}–{start+s.count(chr(34))//2-1} kodları için çizgi ve boşluk genişliklerini sırayla saklar.'
        else:
            note = next((note for key,note in MATCH if key in s), None)
            if not note:
                if s.startswith('return new("') and s.split('"')[1] in STATUS:
                    note = STATUS[s.split('"')[1]] + ' · ' + s.split('"')[1]
                elif is_sql and not s.startswith('"""'):
                    note = sql(s,table)
                else:
                    note = statement(s,before,scope,path)
        notes.append(note)
        if s: before = s
    return notes, symbols
