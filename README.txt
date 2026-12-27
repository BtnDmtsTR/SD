Sayı Düellosu

Oyun seçenekleri

- Günün bulmacası her UTC gününde herkes için aynı altı haneli sayıyı verir. 12 hak vardır; geçmiş, günlük seri ve paylaşılabilir özet tarayıcıda saklanır.
- Kişisel ilerleme ekranında günlük bulmacalar, antrenman rekorları ve bu sürümde tamamlanan çevrimiçi maçlar yer alır.
- Çevrimiçi maçta son tahmini düzenleyebilir, rakamları temizleyebilir veya ekran tuş takımını kullanabilirsin.

- Tek kişilik antrenmanda tüm hane sayıları süresiz oynanabilir. Sınırsız deneme ve düello kuralları seçenekleri vardır. En iyi derece tarayıcıda saklanır.
- Rakam notlarında olası ve elenen rakamları işaretle. Son tahminler ve en iyi deneme tahtada işaretlenir.
- Çevrimiçi maçta aynı ayarlara uygun açık oda sayısı, kalan tahmin hakkı ve rövanşlar boyunca seri skoru görünür.

- Hızlı eşleşmede aynı ayarları seçen iki oyuncu buluşur. 30 saniyede rakip gelmezse Düello Botu otomatik katılır. Özel odalara bot katılmaz.
- Özel oda oluşturulduğunda 12 karakterli davet kodu üretilir. Rakip katıldığında sayı seçimi otomatik başlar.
- 4, 6, 8 ve 10 hane için sırasıyla 10, 12, 14 ve 16 tahmin hakkı vardır.
- Tahminler süresiz, 30 saniyelik veya 60 saniyelik olabilir. Süre dolunca bir hak harcanır ve sıra rakibe geçer.
- Rakamlar tekrar edebilir. 6, 8 ve 10 haneli modlarda tamamen aynı rakamlar ve ardışık diziler gizli sayı olarak seçilemez.
- 4 haneli mod doğru konumları işaretler. Diğer modlar yalnızca doğru ve yanlış konumdaki eşleşme sayılarını verir.
- Oda sohbetinde iki oyuncu yazılı mesaj ve 100 yüz ifadesi gönderebilir. Son 50 mesaj gösterilir.
- Maç sonunda sonuç ortada görünür. İki oyuncu da onaylarsa aynı kurallarla rövanş başlar.
- Oyuncular aynı sayıda tahmin yapar. Haklar biterse en iyi tahminde önce doğru konum, ardından yanlış konum sayısı karşılaştırılır. Sonuç eşitse düello berabere biter.

Kurulum

1. Supabase SQL Editor'de güncel supabase_duel_v2.sql dosyasını çalıştır. Bu dosya yeni oyun odalarını ayrı bir şemada kurar.
2. index.html, game.js, chat.js, practice.js ve daily.js dosyalarını birlikte Vercel projesinin kök dizinine koy ve yayımla.
3. İki ayrı tarayıcı oturumunda açık eşleşme ve özel oda akışını doğrula.

supabase_opponent_guesses.sql önceki sürüme ait arşiv dosyasıdır.
