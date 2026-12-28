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

export interface BayarManual {
  no_outlet: string;
  jumlah: number;
  dibuat_oleh_nama: string | null;
  updated_at: string;
}

/** Pembayaran yang diisi manual Keuangan untuk satu tanggal pembanding (per outlet). */
export async function ambilBayarManual(tanggalAwal: string): Promise<Record<string, BayarManual>> {
  const { data, error } = await supabase
    .from('lm_bayar_manual')
    .select('no_outlet,jumlah,dibuat_oleh_nama,updated_at')
    .eq('tanggal_awal', tanggalAwal)
    .limit(5000);
  if (error) throw new Error(error.message);
  const hasil: Record<string, BayarManual> = {};
  for (const b of (data || []) as BayarManual[]) hasil[b.no_outlet] = { ...b, jumlah: Number(b.jumlah) };
  return hasil;
}

/** Simpan angka manual; jumlah null = hapus (kembali ke angka otomatis). */
export async function simpanBayarManual(noOutlet: string, tanggalAwal: string, jumlah: number | null, nama: string): Promise<void> {
  if (jumlah === null) {
    const { error } = await supabase.from('lm_bayar_manual').delete().eq('no_outlet', noOutlet).eq('tanggal_awal', tanggalAwal);
    if (error) throw new Error(error.message);
    return;
  }
  const { error } = await supabase.from('lm_bayar_manual').upsert(
    { no_outlet: noOutlet, tanggal_awal: tanggalAwal, jumlah, dibuat_oleh_nama: nama || null, updated_at: new Date().toISOString() },
    { onConflict: 'no_outlet,tanggal_awal' },
  );
  if (error) throw new Error(error.message);
}
