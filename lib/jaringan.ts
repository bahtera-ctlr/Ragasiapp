import { supabase } from '@/lib/supabase';

/** Pesan galat karena sambungan putus (Chrome: "Failed to fetch", Safari: "Load failed"). */
export function putusJaringan(pesan: string | null | undefined): boolean {
  return /failed to fetch|load failed|networkerror|network request failed|fetch failed/i.test(pesan ?? '');
}

type Hasil<T> = { data: T | null; error: { message: string } | null };

/**
 * Ulangi permintaan bila sambungan putus. HANYA untuk permintaan yang aman diulang
 * (membaca data, atau menyimpan dengan kunci anti-duplikat) — jangan untuk membuat order.
 */
export async function cobaUlang<T>(minta: () => PromiseLike<Hasil<T>>, kali = 3): Promise<Hasil<T>> {
  let hasil = await minta();
  for (let i = 1; i < kali && hasil.error && putusJaringan(hasil.error.message); i++) {
    await new Promise((r) => setTimeout(r, i * 1000));
    hasil = await minta();
  }
  return hasil;
}

/** Semua permintaan RBK dalam rentang tanggal, per 1000 baris (batas Supabase sekali ambil). */
export async function muatDaftarRbk<T extends { id: string }>(dari: string | null, sampai: string | null): Promise<{ rows: T[]; error: string | null }> {
  const UKURAN = 1000;
  const semua = new Map<string, T>();
  for (let from = 0; ; from += UKURAN) {
    const { data, error } = await cobaUlang<T[]>(() =>
      supabase.rpc('rbk_daftar', { p_dari: dari, p_sampai: sampai })
        .order('created_at', { ascending: false }).order('id')
        .range(from, from + UKURAN - 1));
    if (error) {
      return {
        rows: [],
        error: putusJaringan(error.message) ? 'Sambungan internet terputus. Periksa sinyal, lalu tekan Coba lagi.' : error.message,
      };
    }
    for (const r of data ?? []) semua.set(r.id, r);
    if (!data || data.length < UKURAN) return { rows: [...semua.values()], error: null };
  }
}
