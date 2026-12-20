# B-.media

B Media, tarayıcıda çalışan kısa video sosyal medya uygulaması prototipidir.

## Çalıştırma

```bash
npm start
```

Ardından `http://localhost:8080` adresini açın.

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
