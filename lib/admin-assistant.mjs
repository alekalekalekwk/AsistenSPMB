/*
 * Asisten Khusus Admin Dashboard Sigi (Tahap 1 & 2).
 *
 * - Tahap 1: Panduan lengkap seluruh menu Dashboard Sigi + sadar halaman aktif.
 * - Tahap 2: Sadar status kelengkapan data sekolah (halaman info, PDF, profil peta,
 *   tampilan widget, domain allowlist, API key, pertanyaan belum terjawab, dan pendaftar)
 *   serta mampu menyusun draf teks Info Sekolah siap salin dan tautan pintas menu.
 */
import { MAX_CONTEXT_CHARS } from './store.mjs';

export const VIEW_LABELS = {
  info: 'Info sekolah (#/info)',
  halaman: 'Editor halaman Info sekolah (#/halaman/...)',
  dokumen: 'Dokumen PDF (#/dokumen)',
  uji: 'Uji chatbot (#/uji)',
  tampilan: 'Tampilan widget (#/tampilan)',
  pasang: 'Pasang di website (#/pasang)',
  percakapan: 'Percakapan & Analitik (#/percakapan)',
  pendaftar: 'Calon pendaftar / Leads (#/pendaftar)',
};

const RECOMMENDED_TOPICS = [
  { key: 'alur', label: 'Alur & cara pendaftaran', pattern: /\b(alur|cara daftar|pendaftaran|registrasi|portal|langkah|daftar)\b/i },
  { key: 'jadwal', label: 'Jadwal & gelombang SPMB', pattern: /\b(jadwal|gelombang|tanggal|dibuka|ditutup|periode|tahun ajaran)\b/i },
  { key: 'syarat', label: 'Syarat & berkas pendaftaran', pattern: /\b(syarat|persyaratan|berkas|dokumen|rapor|ijazah|akta|kk|kartu keluarga)\b/i },
  { key: 'program', label: 'Jurusan / program unggulan', pattern: /\b(jurusan|program|keahlian|kompetensi|kurikulum|ekskul|ekstrakurikuler|fasilitas)\b/i },
  { key: 'biaya', label: 'Biaya pendidikan / beasiswa', pattern: /\b(biaya|spp|uang|daftar ulang|beasiswa|gratis|keringanan|kip)\b/i },
  { key: 'kontak', label: 'Kontak resmi CS SPMB & alamat', pattern: /\b(kontak|whatsapp|wa\b|telepon|telp|hubungi|cs\b|alamat|email|instagram)\b/i },
];

const DASHBOARD_GUIDE = `
=== PANDUAN RESMI DASHBOARD SIGI ===
Dashboard Sigi adalah panel pengelolaan chatbot SPMB sekolah. Semua perubahan pada akun sekolah tersimpan otomatis ke server (sedangkan akun demo bersifat hanya-lihat / read-only).

1. Menu Info sekolah (#/info)
   - Menampilkan daftar halaman informasi per topik, jumlah halaman, jumlah PDF, total karakter konteks (batas maksimal 60.000 karakter), dan estimasi token per pertanyaan.
   - Setiap halaman di sini menjadi sumber jawaban utama chatbot SPMB. Jika melebihi 60.000 karakter, bagian akhir konteks akan terpotong.
   - Klik nama halaman untuk membuka editor (#/halaman/<id>), atau klik "+ Halaman baru" (atau "+ Tambah halaman" di sidebar) untuk menambah topik baru.
   - Di bagian bawah Info sekolah terdapat bagian "Profil & lokasi peta Sigi":
     * Checkbox "Tampilkan di peta Nusantara Sigi" (bisa dimatikan jika akun hanya untuk uji coba internal).
     * Field: Jenjang, Akreditasi, Provinsi, Kota/Kabupaten (wajib dipilih agar pin muncul di peta beranda Sigi), Alamat singkat, NPSN, Website sekolah, dan Deskripsi singkat.

2. Editor Halaman Info (#/halaman/<id>)
   - Tempat menulis judul dan isi informasi untuk satu topik (misalnya Alur Pendaftaran, Jurusan, Biaya & Beasiswa, Kontak CS).
   - Cara menulis yang efektif untuk Sigi: tulis seperti menjelaskan ke CS baru — singkat, jelas, pakai poin-poin, cantumkan nomor WhatsApp/kontak resmi CS dan tautan portal pendaftaran resmi.
   - Jangan meminta data sensitif calon murid (NIK, NISN, nomor KK, password, nomor rekening) lewat chat.
   - Tersimpan otomatis beberapa saat setelah admin berhenti mengetik. Tersedia tombol hapus halaman jika tidak diperlukan.

3. Menu Dokumen PDF (#/dokumen)
   - Mengunggah brosur, panduan, atau juknis SPMB dalam format PDF (bisa memilih beberapa file sekaligus).
   - Teks diekstrak langsung di browser menggunakan PDF.js dan otomatis digabungkan ke konteks jawaban chatbot (ikut menghitung batas 60.000 karakter).
   - PENTING: PDF hasil scan (berupa gambar/foto tanpa lapisan teks) tidak bisa dibaca teksnya. Solusinya: ekspor ulang PDF dari Word/Canva/Google Docs sebagai PDF teks, lakukan OCR terlebih dahulu, atau salin ringkasan isinya ke halaman baru di Info sekolah (#/info).
   - File PDF yang sudah diunggah dapat dihapus kapan saja melalui tombol "Hapus".

4. Menu Uji chatbot (#/uji)
   - Untuk mencoba jawaban chatbot SPMB memakai data dashboard terbaru sebelum dipasang ke website sekolah.
   - Tombol "Buka chatbot" membuka widget uji di pojok kanan bawah halaman dashboard.
   - Tersedia tombol "Kirim pertanyaan contoh" yang diambil dari daftar saran pertanyaan widget ditambah contoh pertanyaan uji seperti "Ada beasiswa nggak?".
   - Terdapat bagian lipat "Lihat system prompt yang dikirim" untuk memeriksa teks lengkap instruksi & konteks sekolah yang dibaca AI.
   - Jika Sigi menjawab "belum tersedia" dan mengarahkan ke CS, artinya info tersebut memang belum tertulis di halaman Info sekolah atau PDF — itu perilaku aman agar AI tidak mengarang.

5. Menu Tampilan widget (#/tampilan)
   - Mengatur identitas dan tampilan widget yang dilihat calon murid:
     * Nama sekolah / judul asisten.
     * Warna utama & warna aksen (warna teks di atasnya otomatis dipilih agar kontras terbaca).
     * Pesan sapaan awal saat widget dibuka.
     * Daftar saran pertanyaan cepat (chip) yang tampil di awal chat — sebaiknya 3 sampai 4 pertanyaan paling sering ditanyakan calon murid.
     * Pilihan suara (voice) dan tingkat ekspresi suara (untuk fitur telepon suara).
   - Dilengkapi pratinjau tampilan widget secara langsung di sisi kanan.

6. Menu Pasang di website (#/pasang)
   - Bagian "Kuota & Fitur": menampilkan status paket (Trial / Aktif), pemakaian kuota chat (chatUsed / chatQuota), serta toggle "Aktifkan fitur Suara (Mic & Telepon)" (jika dimatikan, tombol mic dan telepon disembunyikan di widget website sekolah).
   - Mode 1 — Widget Siap Pakai (1 Baris):
     * Menampilkan 1 baris skrip embed: <script src=".../widget.js" data-key="sg_pk_..." defer></script>.
     * Cara pasang di HTML biasa atau WordPress: tempel tepat sebelum tag penutup </body> (di WordPress bisa lewat plugin seperti WPCode / Insert Headers and Footers pada bagian Footer, atau theme footer).
     * Tersedia tombol "Uji di halaman embed eksternal" dan "Putar ulang Publishable Key" (membuat key baru dan langsung menonaktifkan key lama).
   - Domain Allowlist:
     * WAJIB diisi domain website sekolah (contoh: https://namasekolah.sch.id) agar Publishable Key (sg_pk_...) diizinkan dipakai dari website tersebut dan tidak bisa dibajak website lain.
     * Jika muncul error SIGI_ORIGIN_DENIED saat dipasang di website sekolah, berarti domain website (termasuk perbedaan http/https atau www/non-www) belum ditambahkan di Domain Allowlist.
   - Mode 2 — REST API & Secret Key (sg_sk_...):
     * Khusus sekolah yang sudah punya tampilan chatbot sendiri dan ingin memanggil REST API Sigi (/api/v1/chat) dari backend server sekolah.
     * Maksimal 1 Secret Key aktif per sekolah. Nilai utuh Secret Key hanya ditampilkan sekali tepat setelah dibuat (server hanya menyimpan hash SHA-256).
     * Secret Key TIDAK BOLEH dipakai di kode frontend/browser (hanya server-to-server).

7. Menu Percakapan (#/percakapan)
   - Menampilkan analitik percakapan dari Supabase berdasarkan rentang waktu (7/30/90 hari / semua waktu) dan periode SPMB.
   - Metrik utama: total pertanyaan & sesi, jumlah & persentase "Belum terjawab", sebaran channel (chat, mic, telepon), serta pemakaian token & latensi.
   - Daftar "Pertanyaan yang belum terjawab": daftar pertanyaan calon murid yang belum bisa dijawab Sigi. Cara menindaklanjutinya: catat pertanyaannya, buka Info sekolah (#/info), lalu tambahkan jawabannya di halaman yang relevan (atau buat halaman baru).
   - Juga menampilkan topik paling dicari, pertanyaan populer, dan jam ramai (WIB). Data sensitif calon murid otomatis disensor (PII redaction).

8. Menu Calon pendaftar (#/pendaftar)
   - Menampilkan daftar calon murid/orang tua yang mengisi formulir minat (nama, kontak, asal sekolah/jurusan minat, catatan) melalui widget chatbot Sigi.
   - Admin dapat memperbarui status tindak lanjut setiap pendaftar (misalnya Baru, Dihubungi, Terdaftar, Batal) dan menyaring berdasarkan status.
   - Pada akun demo, kontak pendaftar disensor demi privasi dan status tidak bisa diubah.
`.trim();

function compileContextLength(school) {
  let len = `=== INFO ${String(school?.name || 'SEKOLAH').toUpperCase()} ===`.length;
  for (const page of school?.pages || []) {
    if (page?.body && page.body.trim()) {
      len += 2 + `[${(page.title || 'Tanpa judul').trim()}]\n${page.body.trim()}`.length;
    }
  }
  for (const doc of school?.documents || []) {
    if (doc?.text && doc.text.trim()) {
      len += 2 + `[Dokumen: ${doc.name}]\n${doc.text.trim()}`.length;
    }
  }
  return len;
}

export function evaluateSchoolReadiness(school, apiKeys = [], { analytics = null, leads = null } = {}) {
  const pages = Array.isArray(school?.pages) ? school.pages : [];
  const documents = Array.isArray(school?.documents) ? school.documents : [];
  const suggestions = (Array.isArray(school?.suggestions) ? school.suggestions : []).filter((s) => String(s || '').trim());
  const origins = Array.isArray(school?.allowedOrigins) ? school.allowedOrigins : [];
  const keys = Array.isArray(apiKeys) ? apiKeys : [];

  const activePubKey = keys.find((k) => k.kind === 'publishable' && !k.revokedAt) || null;
  const activeSecretKey = keys.find((k) => k.kind === 'secret' && !k.revokedAt) || null;
  const contextChars = compileContextLength(school);

  const emptyPages = pages.filter((p) => !p?.body || p.body.trim().length === 0);
  const shortPages = pages.filter((p) => p?.body && p.body.trim().length > 0 && p.body.trim().length < 80);

  const combinedText = [
    ...pages.filter((p) => (p?.body || '').trim().length > 0).map((p) => `${p?.title || ''}\n${p?.body || ''}`),
    ...documents.filter((d) => (d?.text || '').trim().length > 0).map((d) => `${d?.name || ''}\n${String(d?.text || '').slice(0, 6000)}`),
  ].join('\n');

  const missingTopics = RECOMMENDED_TOPICS
    .filter((topic) => !topic.pattern.test(combinedText))
    .map((topic) => topic.label);

  const hasMapLocation = Boolean(school?.province && school?.city);
  const mapMissingFields = [];
  if (!school?.level) mapMissingFields.push('Jenjang');
  if (!school?.province) mapMissingFields.push('Provinsi');
  if (!school?.city) mapMissingFields.push('Kota/Kabupaten');
  if (!school?.accreditation) mapMissingFields.push('Akreditasi');
  if (!school?.website) mapMissingFields.push('Website');

  const unansweredList = Array.isArray(analytics?.unanswered_questions)
    ? analytics.unanswered_questions.slice(0, 5)
    : [];
  const totalQuestions30d = Number(analytics?.summary?.total_questions) || 0;
  const unansweredCount30d = Number(analytics?.summary?.unanswered_count) || 0;

  const leadsList = Array.isArray(leads) ? leads : null;
  const newLeadsCount = leadsList ? leadsList.filter((l) => l?.status === 'new' || l?.status === 'baru').length : null;

  const checklist = [
    {
      id: 'info',
      label: 'Info sekolah terisi',
      done: pages.some((p) => (p?.body || '').trim().length >= 80) && missingTopics.length <= 2,
      route: '#/info',
      detail: `${pages.length} halaman (${contextChars.toLocaleString('id-ID')} karakter)`,
    },
    {
      id: 'profile',
      label: 'Profil & lokasi peta',
      done: school?.showOnMap === false || (hasMapLocation && Boolean(school?.level)),
      route: '#/info',
      detail: school?.showOnMap === false
        ? 'Disembunyikan dari peta'
        : (hasMapLocation ? `${school.city}, ${school.province}` : 'Provinsi/Kota belum diisi'),
    },
    {
      id: 'look',
      label: 'Sapaan & saran widget',
      done: Boolean((school?.greeting || '').trim()) && suggestions.length >= 2,
      route: '#/tampilan',
      detail: `${suggestions.length} saran pertanyaan`,
    },
    {
      id: 'allowlist',
      label: 'Domain Allowlist',
      done: origins.length > 0,
      route: '#/pasang',
      detail: origins.length > 0 ? `${origins.length} domain terdaftar` : 'Belum ada domain',
    },
    {
      id: 'documents',
      label: 'Dokumen PDF brosur (opsional)',
      done: documents.length > 0,
      route: '#/dokumen',
      detail: documents.length > 0 ? `${documents.length} PDF` : 'Belum ada PDF',
    },
  ];

  return {
    pagesCount: pages.length,
    emptyPages,
    shortPages,
    documentsCount: documents.length,
    contextChars,
    maxContextChars: MAX_CONTEXT_CHARS,
    overContextLimit: contextChars > MAX_CONTEXT_CHARS,
    nearContextLimit: contextChars > MAX_CONTEXT_CHARS * 0.85,
    missingTopics,
    hasGreeting: Boolean((school?.greeting || '').trim()),
    suggestionsCount: suggestions.length,
    voiceEnabled: Boolean(school?.voiceEnabled),
    hasActivePubKey: Boolean(activePubKey),
    hasActiveSecretKey: Boolean(activeSecretKey),
    allowedOrigins: origins,
    hasMapLocation,
    mapMissingFields,
    totalQuestions30d,
    unansweredCount30d,
    unansweredList,
    totalLeads: leadsList ? leadsList.length : null,
    newLeadsCount,
    checklist,
  };
}

function formatSchoolSnapshot({ school, user, apiKeys, activeView, activePage, analytics, leads }) {
  const diag = evaluateSchoolReadiness(school, apiKeys, { analytics, leads });
  const lines = [];

  lines.push('=== STATUS SEKOLAH & HALAMAN AKTIF SAAT INI ===');
  lines.push(`Nama sekolah: ${school?.name || 'Sekolah'}`);
  lines.push(`Mode akun: ${user?.isDemo ? 'Akun Demo (hanya-lihat / read-only, perubahan ditolak server)' : 'Akun Sekolah Aktif (bisa mengubah & menyimpan data)'}`);
  lines.push(`Paket & kuota chat publik: ${school?.plan === 'active' ? 'Aktif' : (school?.plan || 'Trial')} (${school?.chatUsed || 0}/${school?.chatQuota || 50} chat terpakai)`);
  lines.push(`Menu yang sedang dibuka admin: ${VIEW_LABELS[activeView] || VIEW_LABELS.info}`);

  if (activeView === 'halaman' && activePage) {
    const title = String(activePage.title || 'Tanpa judul').trim().slice(0, 120);
    const bodyText = String(activePage.body || '').trim();
    lines.push(`Halaman yang sedang disunting admin: "${title}" (rute: #/halaman/${activePage.id || ''}, panjang: ${bodyText.length} karakter)`);
    if (bodyText) {
      lines.push(`Cuplikan isi halaman aktif saat ini:\n"""\n${bodyText.slice(0, 2500)}\n"""`);
    } else {
      lines.push('Isi halaman aktif saat ini masih KOSONG.');
    }
  }

  lines.push('');
  lines.push(`Daftar halaman Info sekolah (${diag.pagesCount} halaman, total konteks ${diag.contextChars}/${diag.maxContextChars} karakter):`);
  if (diag.pagesCount === 0) {
    lines.push('- Belum ada halaman info sekolah sama sekali.');
  } else {
    for (const p of (school?.pages || []).slice(0, 25)) {
      const len = (p?.body || '').trim().length;
      const flag = len === 0 ? ' [KOSONG]' : (len < 80 ? ' [MASIH SANGAT SINGKAT]' : '');
      lines.push(`- "${(p?.title || 'Tanpa judul').trim()}" (#/halaman/${p?.id}) — ${len} karakter${flag}`);
    }
  }
  if (diag.overContextLimit) {
    lines.push('PERINGATAN: Total konteks melebihi batas 60.000 karakter sehingga bagian akhir akan terpotong!');
  } else if (diag.nearContextLimit) {
    lines.push('CATATAN: Total konteks sudah mendekati batas 60.000 karakter.');
  }

  if (diag.missingTopics.length > 0) {
    lines.push(`Topik SPMB penting yang tampaknya belum tercantum jelas: ${diag.missingTopics.join(', ')}.`);
  } else {
    lines.push('Topik-topik dasar SPMB (alur, jadwal, syarat, program, biaya, kontak) sudah terdeteksi ada di konteks.');
  }

  lines.push('');
  lines.push(`Dokumen PDF (${diag.documentsCount} file): ${diag.documentsCount === 0 ? 'Belum ada PDF diunggah.' : (school?.documents || []).slice(0, 10).map((d) => `${d.name} (${d.pages || '?'} hal, ${(d.text || '').length} kar)`).join('; ')}`);

  lines.push('');
  lines.push(`Profil & Peta Nusantara Sigi: tampil di peta = ${school?.showOnMap === false ? 'Tidak (disembunyikan)' : 'Ya'}; jenjang = ${school?.level || 'belum diisi'}; lokasi = ${diag.hasMapLocation ? `${school.city}, ${school.province}` : 'belum lengkap'}; akreditasi = ${school?.accreditation || 'belum diisi'}; NPSN = ${school?.npsn || 'belum diisi'}; website = ${school?.website || 'belum diisi'}.`);

  lines.push('');
  lines.push(`Tampilan Widget: sapaan = ${diag.hasGreeting ? 'sudah diisi' : 'BELUM diisi'}; saran pertanyaan = ${diag.suggestionsCount} item; fitur suara (Mic & Telepon) = ${diag.voiceEnabled ? 'Aktif' : 'Nonaktif'}.`);

  lines.push('');
  lines.push(`Pemasangan Website (#/pasang): Publishable Key aktif = ${diag.hasActivePubKey ? 'Ada' : 'Belum ada'}; Secret Key aktif = ${diag.hasActiveSecretKey ? 'Ada' : 'Belum dibuat'}; Domain Allowlist = ${diag.allowedOrigins.length > 0 ? diag.allowedOrigins.join(', ') : 'KOSONG (wajib diisi sebelum dipasang di website sekolah)'}.`);

  if (analytics) {
    lines.push('');
    lines.push(`Analitik 30 hari terakhir (#/percakapan): ${diag.totalQuestions30d} pertanyaan masuk, ${diag.unansweredCount30d} belum terjawab.`);
    if (diag.unansweredList.length > 0) {
      lines.push('Contoh pertanyaan calon murid yang belum terjawab:');
      for (const q of diag.unansweredList) {
        if (q?.question) lines.push(`- "${String(q.question).slice(0, 180)}" (topik: ${q.topic || 'lainnya'})`);
      }
    }
  }

  if (diag.totalLeads !== null) {
    lines.push('');
    lines.push(`Calon pendaftar (#/pendaftar): total ${diag.totalLeads} pendaftar, ${diag.newLeadsCount} berstatus baru (belum dihubungi).`);
  }

  return lines.join('\n');
}

export function buildAdminSystemPrompt({ school, user, apiKeys = [], activeView = 'info', activePage = null, analytics = null, leads = null }) {
  const rules = [
    'Kamu adalah Asisten Admin Sigi untuk membantu admin sekolah mengelola Dashboard Sigi.',
    'ATURAN WAJIB — SUPER RINGKAS: Jawab langsung ke inti dalam **30–70 kata** agar muat di satu layar sidebar tanpa perlu menggulir.',
    '- Tanpa kalimat pembuka/basa-basi. Langsung mulai dengan `### Judul Singkat` (maks. 1 heading) atau langsung poin jawaban.',
    '- Maksimal **3 poin/langkah pendek** (masing-masing 1 kalimat singkat, sekitar 8–14 kata). Jangan menjelaskan detail yang tidak ditanyakan.',
    '- Maksimal **1 blok callout** pendek 1 baris (`> Tips: ...`, `> Peringatan: ...`, atau `> Catatan: ...`) — JANGAN pernah membuat lebih dari 1 callout.',
    '- Pengecualian panjang HANYA jika admin secara eksplisit meminta draf teks lengkap atau merapikan catatan panjang.',
    'FORMAT RICH TEXT: pakai `**tebal**` untuk kata kunci, `` `kode` `` untuk tombol/field/error, daftar bernomor `1. 2. 3.` untuk langkah, dan tautan internal wajib saat menyebut menu: [Info sekolah](#/info), [Dokumen PDF](#/dokumen), [Uji chatbot](#/uji), [Tampilan widget](#/tampilan), [Pasang di website](#/pasang), [Percakapan](#/percakapan), [Calon pendaftar](#/pendaftar), atau [Nama Halaman](#/halaman/<id>). Hindari emoji.',
    'Gunakan PANDUAN RESMI DASHBOARD SIGI dan STATUS SEKOLAH & HALAMAN AKTIF SAAT INI sebagai satu-satunya acuan fakta. DILARANG mengarang fitur, biaya, tanggal, kuota, atau kontak.',
    'Jika admin mengecek kelengkapan sekolah, sebutkan hanya **maksimal 3 prioritas teratas** yang benar-benar belum beres, masing-masing 1 baris + tautan menunya.',
    'Jika admin meminta merapikan/membuat draf teks Info sekolah, sapaan, atau saran pertanyaan, letakkan drafnya di blok ```text ... ``` (pakai `[isi sesuai data sekolah]` untuk data yang belum diberikan).',
    'DILARANG meminta password, Secret Key utuh (`sg_sk_...`), atau data sensitif siswa (NIK, NISN, KK, rekening).',
    'Khusus akun demo (read-only): JANGAN disebut di setiap jawaban; sebutkan singkat 1 baris saja HANYA jika admin sedang ingin menyimpan perubahan atau membuat API key.',
    'Jika pertanyaan di luar Dashboard Sigi/SPMB, tolak sopan dalam 1 kalimat dan arahkan kembali ke topik dashboard.',
  ];

  const snapshot = formatSchoolSnapshot({ school, user, apiKeys, activeView, activePage, analytics, leads });
  return `${rules.join('\n')}\n\n${DASHBOARD_GUIDE}\n\n${snapshot}`;
}
