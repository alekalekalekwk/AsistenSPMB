import { source } from '@/lib/source';
import { createFromSource } from 'fumadocs-core/search/server';

// Pencarian memakai bahasa Inggris sebagai tokenizer bawaan Orama; tetap bekerja untuk teks Indonesia.
export const { GET } = createFromSource(source);
