// Daftar NSKU tetap (barang baru yang belum ada di Data Barang).
import { supabase } from '@/lib/supabase';

export type Nsku = { id: string; nama: string; nomor_barang: string | null; permintaan: number; outlet: number };

/** Sama dengan fungsi SQL nsku_norm: huruf kecil, selain huruf/angka jadi spasi. */
export function normNsku(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export async function muatNsku(): Promise<{ list: Nsku[]; alias: Map<string, string> }> {
  const [l, a] = await Promise.all([supabase.rpc('nsku_list'), supabase.rpc('nsku_alias_list')]);
  const list = !l.error && Array.isArray(l.data) ? (l.data as Nsku[]) : [];
  const alias = new Map<string, string>(
    !a.error && Array.isArray(a.data) ? (a.data as { alias_norm: string; nsku_id: string }[]).map((x) => [x.alias_norm, x.nsku_id]) : []
  );
  return { list, alias };
}

/** Pilih NSKU yang ada atau buat baru, lalu ingat tulisan pesanan → NSKU. Mengembalikan NSKU terpilih. */
export async function pakaiNsku(
  tulisan: string,
  pilihan: { id: string } | { namaBaru: string }
): Promise<{ id: string; nama: string }> {
  let id: string;
  let nama: string;
  if ('id' in pilihan) {
    id = pilihan.id;
    nama = '';
  } else {
    const { data, error } = await supabase.rpc('nsku_buat', { p_nama: pilihan.namaBaru });
    if (error) throw new Error(error.message.includes('nsku_buat') ? 'Fitur NSKU belum aktif: jalankan database/rbk-nsku-master.sql' : error.message);
    id = String(data);
    nama = pilihan.namaBaru.trim().replace(/\s+/g, ' ').toUpperCase();
  }
  if (normNsku(tulisan)) {
    const { error } = await supabase.rpc('nsku_alias_simpan', { p_alias_text: tulisan, p_nsku_id: id });
    if (error) throw new Error(error.message);
  }
  return { id, nama };
}
