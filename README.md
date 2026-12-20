# B-.media

B Media, tarayıcıda çalışan kısa video sosyal medya uygulaması prototipidir.

## Çalıştırma

```bash
npm start
```

Ardından `http://localhost:8080` adresini açın.

## Vercel'e dağıtım

Uygulamanın API'si Node.js sunucusudur; Vercel'de çalışması için `api/` Function'ı,
Neon veritabanı ve Vercel Blob depolaması birlikte kullanılır. Repodaki
`vercel.json` yapılandırması ön yüzü `public/` klasörüne derler ve API isteklerini
Function'a yönlendirir.

1. Vercel projesini bu Git deposuna bağlayın; Root Directory depo kökü olmalı.
2. Vercel Storage/Marketplace üzerinden bir Neon veritabanı ve bir Blob store
   oluşturup projeye bağlayın. Neon'un pooled bağlantı adresini `DATABASE_URL`
   olarak tanımlayın; Blob entegrasyonu `BLOB_READ_WRITE_TOKEN` eklemelidir.
3. Vercel Project Settings → Environment Variables bölümüne `BMEDIA_SESSION_SECRET`
   ekleyin. Güçlü, rastgele bir değer üretin (ör. `openssl rand -base64 32`).
   PayTR kullanıyorsanız `PAYTR_MERCHANT_ID`, `PAYTR_MERCHANT_KEY`,
   `PAYTR_MERCHANT_SALT` ve `PAYTR_TEST_MODE` değişkenlerini de ekleyin.
4. Değişkenleri Production ve Preview ortamları için seçip yeni bir deployment
   başlatın. Build komutu `npm run build`, çıktı klasörü `public` olmalıdır.
5. Dağıtım sonrası `/api/health` adresinde `databaseConfigured` ve
   `sessionConfigured` değerlerinin `true` olduğunu doğrulayın. PayTR mağaza
   panelindeki Bildirim URL'sini `https://<alan-adınız>/api/paytr/callback`
   olarak ayarlayın. Ödeme testleri için önce `PAYTR_TEST_MODE=1` kullanın.

İlk API isteğinde Neon'da `bmedia_app_state` tablosu otomatik oluşturulur.
Kullanıcılar, videolar ve ödeme durumu bu tabloda kalıcı tutulur; video dosyaları
Blob'a doğrudan tarayıcıdan yüklenir. Bu sürüm uygulama durumunu tek JSONB satırında
kilitleyerek güncellediğinden düşük trafikli prototipler için uygundur. Vercel
deploy'ı yerel `data/database.json` dosyasını içe aktarmaz; mevcut kullanıcı ve
videoları kullanmaya devam etmek için önce veriyi ayrıca taşımanız gerekir.

Özellikler:
- E-posta ve şifre ile kayıt/giriş
- İlk hesap için gün/izlenme hedefi yönetimi
- Gerçek video dosyası yükleme
- Beğeni, yorum, kaydetme ve paylaşma
- Takip ve arkadaş akışı
- Arama
- Jeton paketleri ve canlı yayın hediyeleri
- Telefon ve masaüstü PWA desteği
- Kamera veya ekran paylaşımıyla canlı yayın önizleme
- PayTR güvenli ödeme iframe altyapısı
- Dosya yükleme veya kamera kaydıyla video oluşturma
- Ses/müzik dosyası ve orijinal ses etiketi
- Video akışında canlı yayın bağlantısı
- Kayıtlı hesaplar arasında yerel mesajlaşma ve sticker/dürtme
- Her iki tarafın da mesaj attığı üç ardışık günde başlayan sohbet serisi

## Ortak kullanıcı ve içerik sunucusu

Kayıtlar, paylaşılan videolar, takipler, beğeniler, yorumlar ve kaydetmeler sunucunun
`data/database.json` dosyasında; video dosyaları `data/uploads/` dizininde tutulur.
`data/` yedeklenmelidir ve Git'e dahil edilmez. Birden fazla uygulama örneği
kullanılacaksa hepsi aynı `BMEDIA_DATA_DIR` diskini kullanmalıdır.

Yalnızca `alimertbasegmez@gmail.com` e-posta adresiyle kayıt olan kullanıcıya
sunucu tarafından `producer` rolü atanır. Yapımcı panelindeki video izlenme,
gün ve izlenme hedefleri değişiklikleri API tarafında da rol kontrolünden geçer.

## PayTR üretim ayarları

Hesap anahtarlarını proje kökündeki `.env` dosyasına ekleyin:

```bash
PAYTR_MERCHANT_ID=...
PAYTR_MERCHANT_KEY=...
PAYTR_MERCHANT_SALT=...
PAYTR_TEST_MODE=1
```

Anahtarlar yokken ödeme ekranı kart bilgisi istemeden yapılandırma hatasını gösterir.
PayTR iframe'i kart bilgilerini kendi güvenli ekranında toplar.
