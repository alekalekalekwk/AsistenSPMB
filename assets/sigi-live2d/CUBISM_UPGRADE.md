# Panduan Hybrid Live2D Rigging Maskot Sigi

Maskot Sigi saat ini berjalan dengan **arsitektur Hybrid**:

1. **Mode Aktif Sekarang (`png-rig`)**: Menggunakan **2.5D Live2D-Style Rigging Engine** (`sigi-rig-engine.js`) langsung dari 29 layer PNG di folder `sigiAssets/` — tanpa perlu build step maupun library eksternal, dengan fitur:
   - Pemotongan tekstur ketat saat load (hemat RAM ~90% dari ukuran mentah 2048×2048)
   - Hirarki tulang (Root → Torso → Leher → Kepala → Telinga/Tanduk/Headset/Mata/Moncong/Mulut + 2 Lengan 3-segmen)
   - Parallax 2.5D berbasis proyeksi bola (`ParamAngleX`, `ParamAngleY`, `ParamAngleZ`)
   - Fisika pegas (Live2D Physics3-style) pada telinga, tanduk, syal kuning, emblem S, dan follow-through tangan
   - Real-time Lip-Sync 5 viseme (`Senyum`, `A`, `E/I`, `O`, `U`) dari Web Audio FFT (`sigi:audio`) + fallback fonem teks Indonesia (`sigi:say`)
   - Tracking kursor smooth, kedip natural, dan reaksi klik/usap kepala

2. **Mode Upgrade Opsional (`cubism`)**: Jika suatu saat kamu juga melakukan rigging dan export model biner `.moc3` + `.model3.json` dari aplikasi desktop **Live2D Cubism Editor**, kamu tidak perlu mengubah kode aplikasi sama sekali.

## Cara Upgrade ke `.model3.json` Live2D Cubism

1. Gabungkan 29 PNG di `sigiAssets/` menjadi satu file `.psd` (semua layer sudah sejajar di kanvas 2048×2048).
2. Import `.psd` ke **Live2D Cubism Editor** dan ikat deformer ke nama parameter standar Cubism berikut (sudah cocok 1-ke-1 dengan `rig-config.json`):
   - `ParamAngleX`, `ParamAngleY`, `ParamAngleZ`
   - `ParamBodyAngleX`, `ParamBodyAngleY`, `ParamBodyAngleZ`
   - `ParamEyeLOpen`, `ParamEyeROpen`, `ParamEyeBallX`, `ParamEyeBallY`
   - `ParamMouthOpenY`, `ParamMouthForm`
   - `ParamBreath`
3. Export untuk Embedded / Web (`sigi.model3.json`, `sigi.moc3`, `sigi.physics3.json`, dan folder tekstur) ke `assets/sigi-live2d/cubism/`.
4. Muat Cubism Core + PIXI + `pixi-live2d-display` di halaman HTML, lalu pasang atribut `data-cubism-model="assets/sigi-live2d/cubism/sigi.model3.json"` pada container maskot (atau oper `cubismModelUrl` ke `mountSigiMascot`).

Adaptor di `sigi-mascot.js` akan otomatis mendeteksi model Cubism dan memakai API yang sama persis (`setState`, `connectAudio`, `setParam`, `lookAt`, `triggerWave`). Jika file tidak ditemukan, sistem otomatis fallback ke `png-rig`.
