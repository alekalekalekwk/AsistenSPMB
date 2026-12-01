import Link from 'next/link';

export default function HomePage() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center px-6 py-16">
      <h1 className="text-4xl font-bold tracking-tight">Dokumentasi Sigi</h1>
      <p className="mt-4 text-lg text-fd-muted-foreground">
        Panduan memakai Sigi, asisten SPMB untuk website sekolah: dari mengisi info sekolah sampai memasang
        widget dan memanggil API.
      </p>
      <div className="mt-8 flex flex-col gap-3 sm:flex-row">
        <Link href="/docs" className="rounded-lg bg-fd-primary px-4 py-2.5 text-center font-semibold text-fd-primary-foreground">
          Mulai membaca
        </Link>
        <Link href="/docs/developer/instalasi-api" className="rounded-lg border px-4 py-2.5 text-center font-semibold">
          Pasang lewat API
        </Link>
      </div>
    </main>
  );
}
