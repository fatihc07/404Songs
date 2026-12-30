# 404Songs — Repertuvar & Prova Takibi

Üniversite müzik grubu için sade, karanlık temalı şarkı süreç takip paneli.

## Özellikler
- **YouTube Link Ekleme:** Link yapıştırıldığında tıklanabilir önizleme kartı, kapak görseli ve video ID otomatik gelir; başlık içinden **şarkıcı** ve **şarkı adı** otomatik ayrıştırılır.
- **Kategoriler:** Varsayılan aşamalar (*Yeniler*, *Bakılacak*, *Çalışılıyor*, *Yarım*, *Sahne Hazır*) + sınırsız özel kategori ekleme / yeniden adlandırma / silme.
- **Vokalsiz MP3 (Backing Track) Oynatıcı:**
  - Bilgisayardan sürükle-bırak ile MP3/WAV/M4A yükleme (tarayıcı içinde `IndexedDB`'ye kaydedilir).
  - Veya doğrudan link / Google Drive linki / repo içi `./audio/sarki.mp3` yolu ekleme.
  - `0.75x / 0.85x / 1.0x / 1.15x` oynatma hızı, döngü ve alt mini oynatıcı.
- **Prova Modu:** YouTube oynatıcı, vokalsiz MP3 çalar, BPM, Ton, 3 kişilik hazırlık onayları ve otomatik kaydedilen prova notları tek pencerede.
- **Paylaşım & Senkron:** URL paylaşım linki üretme ve `data/songs.json` dışa/içe aktarma.

## Öğrencilerle Aynı Listeyi Paylaşma (GitHub Pages)
1. Panelden **Senkron / Paylaş → songs.json İndir** butonuna basın.
2. İndirdiğiniz dosyayı bu repodaki `data/songs.json` dosyasının üzerine koyun.
3. Vokalsiz MP3'lerin herkes tarafından doğrudan dinlenmesi için `audio/` klasörüne ekleyip şarkıdaki ses linkine `./audio/dosya.mp3` yazabilirsiniz.
