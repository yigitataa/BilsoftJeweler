import re
from pathlib import Path


def short(text, limit=84):
    return text if len(text) <= limit else text[:limit-1] + '…'


def pairs(text):
    return dict(row.split('=', 1) for row in text.split(','))


FIELDS = pairs("branchid=şube kimliği,businessid=işletme kimliği,subject=oturum öznesi,actorsubject=işlemi yapan kullanıcı,sku=ürün kodu,barcode=tekil parça barkodu,productid=ürün kartı,pieceid=fiziksel parça,fineness=milyem,physicalgrams=brüt ağırlık,metalgrams=metal ağırlığı,finegrams=has altın miktarı,unit=ölçü birimi,salepricetry=karttaki TL satış fiyatı,observedat=kaynak zamanı,receivedat=teslim anı,freshuntil=güncellik sonu,publicationversion=yayın sırası,ruleversion=makas sürümü,amounttry=TL karşılığı,amount=tutar,spread=makas oranı,symbol=piyasa kalemi,direction=işlem yönü,requestid=tekrarları ayırt eden istek kimliği,revision=düzenleme sürümü,version=sürüm,expectedversion=istemcinin son gördüğü sürüm,sourceid=kaynak işlem,partyid=cari kart,customerid=müşteri,supplierid=tedarikçi,saleid=satış kaydı,dayid=kasa günü,kind=kayıt türü,businessdate=iş günü,status=durum,occurredat=olay zamanı,createdat=oluşturma anı,reason=gerekçe,quantity=miktar,cashamount=nakit tutarı,due=açık bakiye,commission=komisyon,installments=taksit sayısı,rate=kur,slug=kamu şube adresi,enabled=etkinlik,sellable=satılabilirlik,price=fiyat,total=toplam,balance=bakiye,branch=şube,permissions=izinler,lines=işlem satırları,source=kaynak,actor=işlemi yapan kullanıcı,servertime=sunucu saati,prices=fiyat satırları,receiptid=alım kaydı,agreedamount=anlaşılan bedel,saleamount=satış bedeli,expectedamount=beklenen tutar")


def field(name):
    label = FIELDS.get(name.lower().replace('_', ''))
    return name + (' (' + label + ')' if label else '')


CSS = pairs("display=yerleşim,grid-template-columns=sütun ölçüleri,grid-template-rows=satır ölçüleri,grid-column=kaplanan sütunlar,grid-row=kaplanan satırlar,gap=öğeler arası boşluk,margin=dış boşluk,padding=iç boşluk,color=yazı rengi,background=arka plan,background-color=zemin,font-size=yazı boyutu,font-weight=yazı kalınlığı,font-family=yazı tipi,line-height=satır yüksekliği,border=kenarlık,border-radius=köşe yarıçapı,box-shadow=gölge,overflow=taşma,overflow-x=yatay taşma,width=genişlik,height=yükseklik,min-width=en dar ölçü,max-width=en geniş ölçü,min-height=alt yükseklik sınırı,max-height=üst yükseklik sınırı,position=konumlandırma,align-items=çapraz eksen hizası,justify-content=ana eksen dağılımı,flex-wrap=satır kaydırma,flex=esneme,flex-direction=dizilim yönü,text-align=metin hizası,white-space=boşluk ve satır davranışı,transform=görsel dönüşüm,transition=geçiş,animation=hareket,opacity=opaklık,cursor=imleç,z-index=katman sırası,letter-spacing=harf aralığı,object-fit=görsel sığdırma,box-sizing=kutu ölçümü")


def css(s):
    if s.startswith('@media'): return 'İçteki stilleri yalnız bu ekran veya baskı koşulunda uygular.'
    if s.startswith('@keyframes'): return 'Animasyonun ara kare tanımına başlar.'
    if s.startswith('@font-face'): return 'Yazı tipi dosyasını tarayıcıya tanıtır.'
    sel, sep, body = s.partition('{')
    props = re.findall(r'([\w-]+):\s*([^;}]+)', body if sep else s)
    if not props: return short(sel) + ' seçicisine uygulanacak stil grubunu açar veya sürdürür.'
    values = [CSS.get(k, k) + ' → ' + v.strip() for k, v in props]
    return (sel.strip() + ' için ' if sep else 'Geçerli seçicide ') + ', '.join(values) + '.'


CONFIG = pairs("TargetFramework=Derleme hedefi,Nullable=Null olabilen başvuru denetimi,ImplicitUsings=SDK tarafından eklenen ad alanları,PackageReference=NuGet bağımlılığı,ProjectReference=Diğer projeye başvuru,InternalsVisibleTo=Testlere iç üye erişimi,RestorePackagesWithLockFile=NuGet kilit dosyası kullanımı,run=Çalıştırılacak kabuk komutu,uses=Çağrılacak GitHub eylemi,if=Adımın çalışması için gereken koşul,on=İş akışını başlatan olaylar,runs-on=Koşucu işletim sistemi,timeout-minutes=İş süresi sınırı,contents=Depo içerik izinleri,path=Kanıt dizini,resolved=Çözümlenen paket kaynağı veya sürümü,version=Kullanılan sürüm,integrity=Paketin beklenen bütünlük özeti,license=Paket lisansı,contentHash=NuGet içerik özeti,requested=İstenen sürüm aralığı,dependencies=Gereken paketler,devDependencies=Geliştirme ve test paketleri,optionalDependencies=İsteğe bağlı paketler,optional=Kurulumun isteğe bağlı olması,engines=Desteklenen araç sürümleri,cpu=Desteklenen işlemci mimarileri,os=Desteklenen işletim sistemleri,scripts=npm komutları,strict=TypeScript katı denetimi,noEmit=JS çıktısı üretimini engelleme ayarı,include=Derlemeye katılan yollar,exclude=Derleme dışında kalan yollar,PollIntervalSeconds=İki kaynak okuması arasındaki bekleme,MaxRequestsPerRun=Tek çalıştırmadaki deneme sınırı,Approved=Ziynet türetme onayı,BuyDiscountTry=Alışta adet başına TL iskontosu,SellPremiumTry=Satışta adet başına TL primi,Authority=JWT kimlik sağlayıcısı,Audience=Belirtecin hedef API bilgisi")


def config(s,path,context):
    if path == '.gitignore':
        return 'Git bu kalıpla eşleşen izlenmeyen yolları dışarıda bırakır.' if not s.startswith('!') else 'Örnek dosyayı dışlamadan muaf tutar.'
    if path.endswith('rc'): return 'Web araçlarının kurulumda uyması gereken sürüm koşulunu bildirir.'
    if s.startswith('</'): return 'MSBuild öğesini veya ayar grubunu kapatır.'
    if path == '.env.example':
        k = s.split('=')[0]
        return CONFIG.get(k.split('__')[-1], k + ' ortam değişkeni') + '. Değer rehberde gizlenir.'
    m = re.match(r'"([^"]*)":\s*(.*)', s)
    if m:
        k, v = m.groups()
        prefix = context + ' · ' if context else ''
        return prefix + CONFIG.get(k, k or 'Kök proje') + (' için alt ayarları açar.' if v in ('{','[') else ' → ' + short(v.rstrip(',')))
    if path.endswith('.json'): return f'{context} listesine {short(s)} değerini ekler.'
    k = re.split(r'[: >]',s.lstrip('- <'))[0]
    return CONFIG.get(k,'Derleme veya doğrulama ayarı') + ' → ' + short(s)


def sql(s,table):
    u = s.upper()
    if u.startswith('\\SET'): return 'psql yorumlayıcısını ayarlar. ON_ERROR_STOP ilk hatada devamı keser.'
    if u in ('BEGIN;', 'COMMIT;', 'ROLLBACK;', 'BEGIN', 'END;', '$$;'):
        return {'BEGIN;':'Değişiklikleri tek bir işlem altında başlatır.', 'COMMIT;':'İşlemdeki değişiklikleri birlikte kalıcılaştırır.', 'ROLLBACK;':'Değişiklikleri geri alır.', 'BEGIN':'Yordamın gövdesini açar.', 'END;':'Yordam bloğunu bitirir.', '$$;':'SQL işlevinin gövdesini kapatır.'}[u]
    if 'ENABLE ROW LEVEL SECURITY' in u: return 'Tabloda satır düzeyi güvenliği açar. Rol ve politika koşulları uygulanır.'
    if 'SECURITY DEFINER' in u: return 'İşlevi sahibinin izinleriyle çalıştırır. search_path ad çözümlemesini belirler.'
    if 'GENERATED ALWAYS AS' in u: return field(s.split()[0]) + ' değerini PostgreSQL otomatik üretir.'
    if 'ROW_SECURITY_ACTIVE(' in u:
        return 'Uygulama rolüne bu tablo için satır güvenliği uygulanıyor mu diye denetler → ' + s.split("'")[1]
    if 'HAS_' in u and '_PRIVILEGE(' in u:
        return 'Hazırlık yoklamasında uygulama rolünün gerekli iznini doğrular → ' + ' · '.join(s.split("'")[1::2])
    if 'CURRENT_SETTING(' in u and 'PRICING.' in u: return 'İşlemdeki ' + ('aktörle kullanıcının' if 'AUTH_SUBJECT' in u else 'şubeyle kaydın') + ' eşleşmesini erişim koşulunda sınar.'
    for k, text in SQL_START:
        if u.startswith(k):
            value = s[len(k):].strip(' ;(')
            return text + (' → ' + short(value) if value else '.')
    col = re.match(r'(\w+)\s+(bigint|int\w*|smallint|text|varchar|decimal|numeric|boolean|uuid|timestamptz|date|jsonb|bytea|timestamp)(\b[^\s]*)', s, re.I)
    if col:
        note = f'{table} · {field(col[1])} alanını {col[2]+col[3].rstrip(",")} türünde tanımlar.'
        if 'NOT NULL' in u: note += ' Boş bırakılamaz.'
        if 'CHECK' in u: note += ' Kısıt → ' + short(s.split('CHECK')[-1].rstrip(','))
        if 'REFERENCES' in u: note += ' Başvurulan kayıt mevcut olmalı.'
        return note
    if 'COALESCE(' in u: return 'Soldan başlayarak null olmayan ilk değeri seçer → ' + short(s)
    if re.search(r'\$\d',s): return 'Sıra numarasına göre SQL parametrelerini alanlara bağlar → ' + short(s)
    return 'SQL ifadesini ' + (table + ' kapsamında ' if table else '') + 'bu alan veya koşullarla sürdürür → ' + short(s)


SQL_START = [l.split('|') for l in """CREATE TABLE |Tabloyu ve sütunlarını tanımlar
CREATE SCHEMA |Veritabanı nesneleri için ad alanı açar
CREATE ROLE |Erişim rolünü oluşturur
CREATE OR REPLACE FUNCTION |İşlevi kurar veya aynı imzalı tanımı yeniler
CREATE FUNCTION |Veritabanı işlevini tanımlar
CREATE UNIQUE INDEX |Tekillik kuralı uygulayan dizin kurar
CREATE INDEX |Aramayı hızlandıracak dizin oluşturur
CREATE POLICY |Rolün satır erişim koşulunu tanımlar
ALTER TABLE |Mevcut tablonun şemasını veya erişim davranışını değiştirir
ADD COLUMN |Tabloya yeni alan ekler
ADD CONSTRAINT |Yeni bütünlük kuralını ekler
DROP CONSTRAINT |Eski bütünlük kuralını kaldırır
DROP |Veritabanı nesnesini kaldırır
PRIMARY KEY|Satırın tekil ve boş olamayan anahtarını belirler
FOREIGN KEY|Alanların karşı tabloda birlikte var olmasını şart koşar
UNIQUE|Aynı anahtar birleşiminin tekrarını sınırlar
CHECK|Yazılan satırda ihlal edilemeyecek koşulu tanımlar
CONSTRAINT |Bütünlük kuralını adlandırır
REFERENCES |Başvurunun hedefini belirler
GRANT |Rolün kullanabileceği işlemleri açar
REVOKE |Erişim hakkını geri alır
USING |Görülebilecek satırları sınırlar
WITH CHECK|Yeni veya değişen satır için izin koşulunu uygular
INSERT INTO |Yeni kayıtları bu hedefe ekler
VALUES|Sütunlarla aynı sırada yazılacak değerleri verir
ON CONFLICT|Tekillik çakışmasında uygulanacak yazımı seçer
RETURNING |Yazılan satırdan dönecek alanları seçer
UPDATE |Güncellenecek tabloyu seçer
SET |Yeni alan değerini veya oturum ayarını belirler
DELETE FROM |Koşula uyan satırları silmek için tablo seçer
SELECT COUNT(|Eşleşen satırları sayar
SELECT COALESCE(|Boş sonuç için yedek değer içeren ifadeyi seçer
SELECT DISTINCT|Tekrarları ayıklayarak alanları okur
SELECT |Sorgunun sonuç alanlarını seçer
FROM |Sorgunun satır kaynağını belirler
LEFT JOIN |Sağda eşleşme yoksa da soldaki kaydı korur
JOIN |Koşulla eşleşen ilişkili kayıtları bağlar
CROSS JOIN LATERAL|Soldaki her satır için ona bağlı alt sorguyu çalıştırır
WHERE |İşleme girecek satırları bu koşulla süzer
AND |Önceki koşula ek bir zorunluluk getirir
OR |Alternatif kabul yolu açar
GROUP BY |Toplamları bu alanlara göre ayrı hesaplar
ORDER BY |Sonuç sırasını belirler
LIMIT |Döndürülecek kayıt sayısını sınırlar
FOR UPDATE|Satırları eşzamanlı güncellemelere karşı kilitler
CASE WHEN |Koşula göre sonuç değerini seçer
WHEN |Koşullu ifadenin bir dalını seçer
THEN |Koşul doğruysa bu sonucu uygular
ELSE |Diğer durumlar için sonucu belirler
WITH |Ara sorgu sonucunu adlandırır
UNION ALL|Sonuçları tekrarları koruyarak birleştirir
PERFORM |İşlevi dönüş değerini kullanmadan çalıştırır
RETURNS |SQL işlevinin dönüş türünü bildirir
RETURN |Yordamın sonucunu döndürür
IF |Koşul sağlanırsa yordam dalına girer
RAISE EXCEPTION |Hata üretip işlem akışını keser
END IF|Yordam koşulunu kapatır
DECLARE|Yerel değişken bildirimlerini başlatır""".splitlines()]


MATCH = [row.rsplit('|', 1) for row in (Path(__file__).parent / 'notlar.txt').read_text().splitlines()]


STATUS = {
    'not_found':'Aranan kayıt bulunamadı veya bu kapsamda görünmüyor',
    'forbidden':'Gerekli işlem izni bulunmadığından akışı durdurur',
    'invalid_request':'Geçersiz girdiyi kayda dönüştürmeden reddeder',
    'replayed':'Aynı işlem daha önce tamamlandığı için önceki sonucu kullanır',
    'piece_unavailable':'Parçanın mevcut durumu bu işleme izin vermiyor',
    'price_changed':'Kayıtlı fiyat kullanıcıya sunulan tutarla uyuşmuyor',
    'insufficient_cash':'Nakit bakiyesi gereken çıkışı karşılamıyor',
    'insufficient_currency':'Döviz bakiyesi gereken çıkışı karşılamıyor',
    'overpayment':'Ödeme satırları toplamı satış bedelini aşıyor',
    'amount_exceeds_due':'Kapatılacak tutar kaynak kaydın açık bakiyesini aşıyor',
    'payment_quote_changed':'Ödeme teklifinin yeniden onaylanmasını gerektiren değişiklik bildirir',
    'rate_changed':'Beklenen kur ile yürürlükteki kurun ayrıştığını bildirir',
    'conflict':'İstekteki sürüm kayıtlı durumla uyuşmadığından yazımı durdurur',
    'no_fresh_rate':'Güncel dayanak olmadığından makas değişikliğini reddeder',
    'rule_missing':'Şube fiyat kuralı olmadan yayın üretilemeyeceğini bildirir',
    'unchanged':'İstenen değer zaten kayıtlı olduğu için güncelleme yapmaz',
    'invalid_transition':'Mevcut durumdan istenen aşamaya geçişe izin vermez',
    'preview_changed':'Önizleme ile son durum artık uyuşmuyor. Aktarımı durdurur',
}
