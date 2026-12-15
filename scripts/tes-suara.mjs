// Tes teks suara telepon: node scripts/tes-suara.mjs
// - speechText (widget.js) mengubah angka, uang, jam, tanggal, dan nomor telepon jadi kata.
// - Salinan speechText dan aturan telepon di widget.js, playground.html, dan lib/sigi-v1.mjs tetap sama.
// - System prompt telepon di server memasang aturan telepon sebelum KONTEKS, tanpa aturan Markdown.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { buildServerSystemPrompt } from '../lib/sigi-v1.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (file) => readFileSync(`${root}${file}`, 'utf8');
const widget = read('widget.js');
const playground = read('playground.html');
const server = read('lib/sigi-v1.mjs');

const dedent = (code) => code.split('\n').map((line) => line.replace(/^ {2}/, '')).join('\n');
const between = (source, start, end) => {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Tidak ketemu: ${start}`);
  return source.slice(from, to + end.length);
};
const fn = (source, name) => between(source, `function ${name}(`, '\n  }\n');

let failed = 0;
const check = (name, run) => {
  try {
    run();
    console.log(`ok    ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`GAGAL ${name}\n      ${error.message.split('\n').join('\n      ')}`);
  }
};

const widgetSpeech = dedent(between(widget, '  /* SPEECH_TEXT_START', '/* SPEECH_TEXT_END */'));
const playgroundSpeech = between(playground, '/* SPEECH_TEXT_START', '/* SPEECH_TEXT_END */');
check('speechText di playground.html sama dengan widget.js', () => assert.equal(playgroundSpeech, widgetSpeech));

const stripMarkdown = dedent(fn(widget, 'stripMarkdown'));
// eslint-disable-next-line no-new-func
const speechText = new Function(`${stripMarkdown}\n${widgetSpeech}\nreturn speechText;`)();

const cases = [
  ['Biayanya Rp9.500.000,- per tahun.', 'Biayanya sembilan juta lima ratus ribu rupiah per tahun.'],
  ['Uang gedung Rp 2,5 juta.', 'Uang gedung dua koma lima juta rupiah.'],
  ['SPP Rp350.000 per bulan', 'SPP tiga ratus lima puluh ribu rupiah per bulan.'],
  ['Harga Rp1.250.000,00 saja.', 'Harga satu juta dua ratus lima puluh ribu rupiah saja.'],
  ['Hubungi 0819-0924-2411 ya.', 'Hubungi nol delapan satu sembilan, nol sembilan dua empat, dua empat satu satu ya.'],
  ['WA +62 812-3456-7890.', 'WA plus enam dua, delapan satu dua tiga, empat lima enam tujuh, delapan sembilan nol.'],
  ['Telepon (0251) 8242411.', 'Telepon nol dua lima satu, delapan dua empat dua, empat satu satu.'],
  ['Buka pukul 08.00-15.00 WIB.', 'Buka pukul delapan sampai lima belas waktu Indonesia barat.'],
  ['Mulai jam 07:30 pagi.', 'Mulai jam tujuh tiga puluh pagi.'],
  ['Pendaftaran 01/07/2027.', 'Pendaftaran satu Juli dua ribu dua puluh tujuh.'],
  ['Tahun ajaran 2027/2028.', 'Tahun ajaran dua ribu dua puluh tujuh dua ribu dua puluh delapan.'],
  ['Diskon 15% untuk gelombang ke-1.', 'Diskon lima belas persen untuk gelombang pertama.'],
  ['Kuota 1.200 siswa di 11 jurusan.', 'Kuota seribu dua ratus siswa di sebelas jurusan.'],
  ['Gelombang 1-3 dibuka.', 'Gelombang satu sampai tiga dibuka.'],
  ['Daftar di https://spmb.smkwikrama.sch.id atau email spmb@smkwikrama.sch.id', 'Daftar di website sekolah atau email email sekolah.'],
  ['**Syarat:**\n- Fotokopi rapor\n- Pas foto 3x4', 'Syarat: Fotokopi rapor. Pas foto tiga kali empat.'],
  ['Alamatnya Jl. Raya Wangun No. 21, Bogor.', 'Alamatnya Jalan Raya Wangun nomor dua puluh satu, Bogor.'],
  ['Jadi gitu ya Kak, ada yang mau ditanya lagi?', 'Jadi gitu ya Kak, ada yang mau ditanya lagi?'],
];
for (const [input, expected] of cases) {
  check(`speechText: ${JSON.stringify(input)}`, () => assert.equal(speechText(input), expected));
}

check('speechText tidak menyisakan angka di contoh jawaban', () => {
  const sample = 'Biaya masuk Rp 4.750.000, bisa dicicil 3 kali. Info: 0812 1111 2222, buka 07.00-16.00.';
  assert.doesNotMatch(speechText(sample), /\d/);
});

// Aturan telepon: isi array dibandingkan setelah dievaluasi (widget memakai `Namamu ${AGENT_NAME}.`).
const rulesOf = (source) => {
  const block = between(source, 'const CALL_RULES = [', "].join('\\n');");
  const reminder = source.match(/const CALL_REMINDER = ('[^\n]*');/)[1];
  // eslint-disable-next-line no-new-func
  return new Function('AGENT_NAME', `${block}\nreturn { rules: CALL_RULES, reminder: ${reminder} };`)('Sigi');
};
const widgetRules = rulesOf(widget);
check('aturan telepon server sama dengan widget', () => assert.deepEqual(rulesOf(server), widgetRules));
check('aturan telepon playground sama dengan widget', () => assert.deepEqual(rulesOf(playground), widgetRules));
const linesOf = (source) => ['CHECKING_LINES', 'STILL_CHECKING_LINE', 'THANKS_FOR_WAITING_LINES']
  .map((name) => source.match(new RegExp(`const ${name} = ([^\\n]*);`))[1]);
check('kalimat jeda playground sama dengan widget', () => assert.deepEqual(linesOf(playground), linesOf(widget)));

const school = { name: 'SMK Contoh', pages: [{ title: 'Biaya', body: 'Biaya pendaftaran adalah sebesar Rp 250.000.' }], documents: [] };
check('prompt telepon server: aturan telepon sebelum KONTEKS, pengingat di akhir, tanpa Markdown', () => {
  const prompt = buildServerSystemPrompt(school, { forCall: true });
  const rulesAt = prompt.indexOf(widgetRules.rules);
  const contextAt = prompt.indexOf('KONTEKS:\n');
  assert.ok(rulesAt >= 0 && rulesAt < contextAt, 'aturan telepon harus sebelum KONTEKS');
  assert.ok(prompt.endsWith(widgetRules.reminder), 'pengingat harus di akhir');
  assert.doesNotMatch(prompt, /Boleh memakai Markdown/);
  assert.match(prompt, /Rp 250\.000/);
});
check('prompt chat server tidak berubah: masih boleh Markdown, tanpa aturan telepon', () => {
  const prompt = buildServerSystemPrompt(school);
  assert.match(prompt, /Boleh memakai Markdown/);
  assert.doesNotMatch(prompt, /menelepon|PENGINGAT/);
});

console.log(failed ? `\n${failed} tes gagal.` : '\nSemua tes lulus.');
process.exit(failed ? 1 : 0);
