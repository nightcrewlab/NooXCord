# Sessiz güncelleme (render-p2p, 0.9.0)

Temel: render-p2p dalı, commit 4d62a97 (v0.8.8). 86fee52 (v0.8.9) yanlışlıkla eski main kodunu içerdiği için temel alınmadı.

Ne değişti:
- `apps/desktop/src/main/services.ts`: "Yeniden başlat ve kur" artık `quitAndInstall(true, true)`: kurulum `/S` ile ekransız, uygulama kendiliğinden yeniden açılır.
- `apps/desktop/build/installer.nsh`: `preInit` — kurucu `--updated` ile ama `/S` olmadan çalıştırılırsa kendini sessize alır (0.8.8 ve öncesi böyle çağırıyordu).
- `apps/desktop/package.json`: sürüm 0.8.8 → 0.9.0 (0.8.9 zaten yayınlı olduğu için daha yüksek olmalı).
- `paketle.bat`: paketlemeden önce `pnpm install` çalıştırır.
- `tr.json` / `en.json`: güncelleme kartı metni. `CLAUDE.md` §17.18: not.

Paketlemek: `paketle.bat`. Yayınlamak: `release-yukle.bat` (v0.9.0).
