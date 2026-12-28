import { supabase } from './supabase';

/** Satu baris rekap Monitoring Faktur LM (per outlet). */
export interface BarisLM {
  no_outlet: string;
  nama_outlet: string | null;
  me: string | null;
  saldo_awal: number;
  saldo_kini: number;
  jumlah_lm: number;
  max_usia: number;
  max_due: number;
  bayar: number;
}

export interface CatatanLM {
  id: string;
  no_outlet: string;
  catatan: string;
  dibuat_oleh_nama: string | null;
  created_at: string;
}

/** Faktur dihitung LM bila sudah lewat jatuh tempo lebih dari sekian hari. */
export const BATAS_LM_HARI = 7;

/** Simpan foto saldo Cek Faktur hari ini. Gagal = diam (fitur monitoring saja). */
export async function simpanSnapshotAging(): Promise<void> {
  try {
    await supabase.rpc('simpan_snapshot_aging');
  } catch {
    /* abaikan */
  }
}

export async function daftarSnapshot(): Promise<{ tanggal: string; jumlah_faktur: number }[]> {
  const { data, error } = await supabase.rpc('daftar_snapshot_aging');
  if (error) throw new Error(error.message);
  return (data || []) as { tanggal: string; jumlah_faktur: number }[];
}

export async function ambilMonitoringLM(tanggalAwal: string, batas = BATAS_LM_HARI): Promise<BarisLM[]> {
  const { data, error } = await supabase.rpc('monitoring_lm', { p_awal: tanggalAwal, p_batas: batas });
  if (error) throw new Error(error.message);
  return ((data || []) as BarisLM[]).map((b) => ({
    ...b,
    saldo_awal: Number(b.saldo_awal || 0),
    saldo_kini: Number(b.saldo_kini || 0),
    bayar: Number(b.bayar || 0),
  }));
}

/** Catatan terbaru per outlet (plus riwayatnya), untuk outlet-outlet yang diminta. */
export async function ambilCatatanLM(noOutlet: string[]): Promise<Record<string, CatatanLM[]>> {
  const hasil: Record<string, CatatanLM[]> = {};
  for (let i = 0; i < noOutlet.length; i += 200) {
    const potong = noOutlet.slice(i, i + 200);
    const { data, error } = await supabase
      .from('lm_catatan')
      .select('id,no_outlet,catatan,dibuat_oleh_nama,created_at')
      .in('no_outlet', potong)
      .order('created_at', { ascending: false })
      .limit(1000);
    if (error) throw new Error(error.message);
    for (const c of (data || []) as CatatanLM[]) (hasil[c.no_outlet] ||= []).push(c);
  }
  return hasil;
}

export async function simpanCatatanLM(noOutlet: string, catatan: string, nama: string): Promise<void> {
  const { error } = await supabase.from('lm_catatan').insert({ no_outlet: noOutlet, catatan, dibuat_oleh_nama: nama || null });
  if (error) throw new Error(error.message);
}
