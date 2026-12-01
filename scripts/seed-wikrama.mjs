/*
 * Membuat akun admin SMK Wikrama Bogor yang bisa mengedit, berisi data demo kita.
 * Berbeda dengan akun demo publik (hanya-lihat), password akun ini hanya diketahui pemiliknya.
 *
 *   node scripts/seed-wikrama.mjs                 -> tanya email dan password, lalu buat akun
 *   node scripts/seed-wikrama.mjs --ganti-info    -> sekalian timpa info sekolah dengan data demo
 *
 * Butuh SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY di .env (atau di environment), dan
 * supabase/schema.sql sudah dijalankan di SQL Editor Supabase.
 * Password diketik sendiri di Terminal: tidak ditampilkan, tidak dicatat, dan tidak disimpan di file.
 */
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENV_FILE = process.env.SIGI_ENV_FILE || join(ROOT, '.env');
const PUBLIC_DEMO_EMAIL = 'admin@wikrama.demo'; // akun hanya-lihat, jangan dipakai di sini
const MIN_PASSWORD = 10;

/* .env: environment lebih dulu, lalu file .env */

async function readEnv(name) {
  if (process.env[name]) return process.env[name].trim();
  let text = '';
  try {
    text = await readFile(ENV_FILE, 'utf8');
  } catch {
    // tidak ada .env
  }
  let value = '';
  for (const line of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const match = line.match(new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=(.*)$`));
    const found = match?.[1].replace(/(^|\s)#.*$/, '').trim().replace(/^["']|["']$/g, '');
    if (found) value = found;
  }
  return value;
}

/* Tanya di Terminal. hidden: yang diketik tidak ditampilkan (untuk password). */

// Satu pembaca untuk semua pertanyaan, supaya jawaban yang sudah diketik lebih dulu tidak hilang.
const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
const lines = [];
const waiting = [];
let muted = false;
let closed = false;
rl._writeToOutput = (text) => {
  if (!muted) rl.output.write(text);
};
rl.on('line', (line) => (waiting.length ? waiting.shift()(line) : lines.push(line)));
rl.on('close', () => {
  closed = true;
  while (waiting.length) waiting.shift()('');
});

function ask(question, { hidden = false } = {}) {
  process.stdout.write(question);
  muted = hidden;
  return new Promise((resolve) => {
    const done = (answer) => {
      muted = false;
      if (hidden) process.stdout.write('\n');
      resolve(answer);
    };
    if (lines.length) done(lines.shift());
    else if (closed) done('');
    else waiting.push(done);
  });
}

/* Supabase lewat REST, memakai service role key (hanya di laptop ini) */

function supabase(url, key) {
  async function call(path, { method = 'GET', body, prefer } = {}) {
    const response = await fetch(`${url}${path}`, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
      headers: {
        apikey: key,
        // Key baru sb_secret_... cukup di header apikey; Bearer hanya untuk key lama berbentuk JWT.
        ...(key.split('.').length === 3 ? { Authorization: `Bearer ${key}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(prefer ? { Prefer: prefer } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      // bukan JSON
    }
    if (!response.ok) {
      const detail = data?.msg || data?.message || data?.error_description || data?.error || text.slice(0, 200);
      const error = new Error(`${response.status}: ${detail}`.replaceAll(key, '[key]'));
      error.status = response.status;
      error.code = data?.code || data?.error_code;
      throw error;
    }
    return data;
  }
  return {
    auth: (path, options) => call(`/auth/v1${path}`, options),
    rest: (path, options) => call(`/rest/v1${path}`, options),
  };
}

async function findUser(db, email) {
  for (let page = 1; page <= 20; page += 1) {
    const data = await db.auth(`/admin/users?page=${page}&per_page=100`);
    const users = data?.users ?? [];
    const found = users.find((user) => (user.email || '').toLowerCase() === email);
    if (found || users.length < 100) return found ?? null;
  }
  return null;
}

// Data demo yang sama dengan halaman demo-wikrama.html (sekolah/wikrama.js).
async function demoPages() {
  const window = {};
  runInNewContext(await readFile(join(ROOT, 'sekolah', 'wikrama.js'), 'utf8'), { window });
  const pages = (window.Sigi || window.AsistenSPMB)?.pages ?? [];
  return pages
    .filter((page) => page.title && typeof page.body === 'string')
    .map((page, index) => ({ title: page.title, body: page.body.trim(), sort_order: index + 1 }));
}

async function main() {
  const replaceInfo = process.argv.includes('--ganti-info');
  const url = (await readEnv('SUPABASE_URL')).replace(/\/+$/, '');
  const key = await readEnv('SUPABASE_SERVICE_ROLE_KEY');
  if (!/^https:\/\/\S+$/.test(url) && !/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) {
    throw new Error('SUPABASE_URL belum diisi atau bukan alamat https. Isi di .env dulu.');
  }
  if (!key) throw new Error('SUPABASE_SERVICE_ROLE_KEY belum diisi. Isi di .env dulu.');
  const db = supabase(url, key);

  const school = (await db.rest('/schools?slug=eq.wikrama&select=id,name&limit=1'))?.[0];
  if (!school) throw new Error('Sekolah SMK Wikrama belum ada. Jalankan supabase/schema.sql di SQL Editor Supabase dulu.');

  const email = (await ask('Email admin SMK Wikrama: ')).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Email tidak valid.');
  if (email === PUBLIC_DEMO_EMAIL) throw new Error(`${PUBLIC_DEMO_EMAIL} adalah akun demo publik. Pakai email lain.`);

  let user = await findUser(db, email);
  if (user) {
    console.log('Akun dengan email ini sudah ada. Password-nya tidak diubah.');
  } else {
    const password = await ask(`Password baru (minimal ${MIN_PASSWORD} karakter, tidak ditampilkan): `, { hidden: true });
    if (password.length < MIN_PASSWORD) throw new Error(`Password minimal ${MIN_PASSWORD} karakter.`);
    if ((await ask('Ulangi password: ', { hidden: true })) !== password) throw new Error('Password tidak sama.');
    user = await db.auth('/admin/users', {
      method: 'POST',
      body: { email, password, email_confirm: true, user_metadata: { name: 'Admin SMK Wikrama Bogor' } },
    });
    console.log('Akun dibuat.');
  }

  // Jadikan owner SMK Wikrama. Kalau sudah anggota, perannya dinaikkan ke owner.
  await db.rest('/school_members?on_conflict=school_id,user_id', {
    method: 'POST',
    prefer: 'resolution=merge-duplicates,return=minimal',
    body: { school_id: school.id, user_id: user.id, role: 'owner' },
  });
  console.log(`Akun ini sekarang owner ${school.name}.`);

  // Info sekolah: diisi dari data demo kalau masih kosong, atau ditimpa kalau diminta.
  const existing = await db.rest(`/school_pages?school_id=eq.${school.id}&select=id`);
  if (existing.length > 0 && !replaceInfo) {
    console.log(`Info sekolah sudah berisi ${existing.length} bagian, tidak diubah. Pakai --ganti-info untuk menimpanya dengan data demo.`);
  } else {
    const pages = await demoPages();
    if (pages.length === 0) throw new Error('Data demo di sekolah/wikrama.js tidak terbaca.');
    if (existing.length > 0) await db.rest(`/school_pages?school_id=eq.${school.id}`, { method: 'DELETE', prefer: 'return=minimal' });
    await db.rest('/school_pages', {
      method: 'POST',
      prefer: 'return=minimal',
      body: pages.map((page) => ({ ...page, school_id: school.id })),
    });
    console.log(`Info sekolah diisi ${pages.length} bagian dari data demo.`);
  }

  console.log(`Selesai. Masuk di halaman login Sigi pakai ${email}.`);
  rl.close();
}

main().catch((error) => {
  console.error(`Gagal: ${error.message}`);
  rl.close();
  process.exit(1);
});
