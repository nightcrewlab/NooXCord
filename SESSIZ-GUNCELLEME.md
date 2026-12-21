# Sessiz güncelleme (0.7.3)

Ne değişti:
- `apps/desktop/src/main/services.ts`: "Yeniden başlat ve kur" artık `quitAndInstall(true, true)` çağırıyor. Kurulum `/S` ile, ekran açılmadan yapılır ve uygulama kendiliğinden yeniden açılır. Uygulamayı kapatınca yapılan kurulum zaten sessizdi.
- `apps/desktop/build/installer.nsh`: yeni `preInit` makrosu. Kurucu `--updated` ile çalıştırılıp `/S` verilmemişse kendini sessiz moda alır. 0.7.2 ve öncesi kurucuyu böyle çalıştırdığı için eski sürümlerden 0.7.3'e geçiş de ekransız olur; eski sürüm `--force-run` da verdiği için uygulama kurulumdan sonra yeniden açılır.
- `apps/desktop/package.json`: sürüm 0.7.2 → 0.7.3.
- `tr.json` / `en.json`: güncelleme kartı metni sessiz kurulumu anlatıyor.
- `CLAUDE.md` §17.18: not eklendi.

Elle kurulum (indirilen Setup.exe'ye çift tıklama) eskisi gibi kurulum sihirbazını gösterir.

Paketlemek: `paketle.bat` (önce `pnpm install` çalıştırır, sonra paketler). Yayınlamak: `release-yukle.bat` (v0.7.3).
