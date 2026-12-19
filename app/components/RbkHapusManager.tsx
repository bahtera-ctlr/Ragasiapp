'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { muatDaftarRbk } from '@/lib/jaringan';
import { supabase } from '@/lib/supabase';

type Row = {
  id: string;
  created_at: string;
  outlet_name: string | null;
  outlet_nio: string | null;
  me_outlet: string | null;
  marketing_name: string | null;
  nomor_barang: string | null;
  nama_barang: string | null;
  input_name: string | null;
  qty_input: number | null;
  satuan_input: string | null;
  match_status: string | null;
  status: string;
};

const STATUS: Record<string, string> = {
  menunggu: 'Menunggu',
  ditawarkan: 'Sudah ditawarkan',
  berhasil: 'Berhasil order',
  tidak_jadi: 'Tidak jadi',
  ditutup: 'Ditutup',
};
const BATAS = 3000; // batas baris dari rbk_daftar

const tgl = (iso: string) => new Date(iso).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });

export default function RbkHapusManager() {
  const [dari, setDari] = useState('');
  const [sampai, setSampai] = useState('');
  const [cari, setCari] = useState('');
  const [fStatus, setFStatus] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pesan, setPesan] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const muat = useCallback(async () => {
    setLoading(true);
    setError(null);
    const { rows: hasil, error } = await muatDaftarRbk<Row>(dari || '2000-01-01', sampai || null);
    if (error) setError(error);
    else setRows(hasil);
    setLoading(false);
  }, [dari, sampai]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    muat();
  }, [muat]);

  const tampil = useMemo(() => {
    const q = cari.toLowerCase().trim();
    return rows.filter((r) => {
      if (fStatus && r.status !== fStatus) return false;
      if (!q) return true;
      return [r.outlet_name, r.outlet_nio, r.nama_barang, r.input_name, r.nomor_barang, r.me_outlet, r.marketing_name]
        .some((v) => (v ?? '').toLowerCase().includes(q));
    });
  }, [rows, cari, fStatus]);

  function backupCsv(list: Row[]) {
    const sel = (v: unknown) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = ['Tanggal', 'Outlet', 'NIO', 'ME', 'Marketing', 'NB', 'Nama Barang', 'Nama di Pesanan', 'Qty', 'Satuan', 'Jenis', 'Status'];
    const isi = list.map((r) =>
      [tgl(r.created_at), r.outlet_name, r.outlet_nio, r.me_outlet, r.marketing_name, r.nomor_barang, r.nama_barang, r.input_name,
        r.qty_input, r.satuan_input, r.match_status, STATUS[r.status] ?? r.status].map(sel).join(';')
    );
    const url = URL.createObjectURL(new Blob(['﻿' + [header.join(';'), ...isi].join('\n')], { type: 'text/csv;charset=utf-8;' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `backup-rbk_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function hapus(ids: string[]) {
    setBusy(true);
    setPesan(null);
    setError(null);
    let total = 0;
    try {
      for (let i = 0; i < ids.length; i += 1000) {
        const { data, error } = await supabase.rpc('rbk_hapus', { p_ids: ids.slice(i, i + 1000) });
        if (error) throw new Error(error.message.includes('rbk_hapus') ? 'Fungsi rbk_hapus belum ada. Jalankan database/rbk-hapus.sql di Supabase dulu.' : error.message);
        total += Number((data as { dihapus?: number })?.dihapus ?? 0);
      }
      setPesan(`✓ ${total} permintaan RBK dihapus beserta riwayatnya`);
      await muat();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function hapusSatu(r: Row) {
    if (!confirm(`Hapus permintaan RBK ini?\n\n${r.outlet_name} — ${r.nama_barang ?? r.input_name}\n${r.qty_input ?? ''} ${r.satuan_input ?? ''} · ${tgl(r.created_at)}\n\nTidak bisa dibatalkan.`)) return;
    hapus([r.id]);
  }

  function hapusSemua(backup: boolean) {
    if (tampil.length === 0) return;
    const ketik = prompt(
      `Akan MENGHAPUS ${tampil.length} permintaan RBK yang tampil (sesuai filter) beserta riwayatnya.\n` +
        (backup ? 'File backup CSV diunduh dulu.\n' : 'TANPA backup.\n') +
        `Tidak bisa dibatalkan.\n\nKetik HAPUS untuk melanjutkan:`
    );
    if (ketik?.trim().toUpperCase() !== 'HAPUS') return;
    if (backup) backupCsv(tampil);
    hapus(tampil.map((r) => r.id));
  }

  const inputCls = 'bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white text-base sm:text-sm focus:outline-none focus:border-red-500';

  return (
    <div className="text-white">
      <div className="bg-gray-900 border border-gray-800 rounded-xl p-4 mb-4 space-y-3">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <input value={cari} onChange={(e) => setCari(e.target.value)} placeholder="Cari outlet, barang, NB, ME…" className={`${inputCls} col-span-2`} />
          <label className="text-xs text-gray-400">Dari
            <input type="date" value={dari} onChange={(e) => setDari(e.target.value)} className={`${inputCls} w-full block mt-1`} />
          </label>
          <label className="text-xs text-gray-400">Sampai
            <input type="date" value={sampai} onChange={(e) => setSampai(e.target.value)} className={`${inputCls} w-full block mt-1`} />
          </label>
          <select value={fStatus} onChange={(e) => setFStatus(e.target.value)} className={`${inputCls} col-span-2 sm:col-span-1`}>
            <option value="">Semua status</option>
            {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
        <p className="text-xs text-gray-500">Kosongkan tanggal untuk menampilkan semua periode.</p>
        <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2">
          <button onClick={muat} className="bg-gray-700 hover:bg-gray-600 text-white text-sm px-4 py-2.5 rounded-lg">🔄 Refresh</button>
          <button onClick={() => backupCsv(tampil)} disabled={tampil.length === 0}
            className="bg-gray-700 hover:bg-gray-600 disabled:opacity-50 text-white text-sm px-4 py-2.5 rounded-lg">⬇️ Backup CSV</button>
          <button onClick={() => hapusSemua(true)} disabled={busy || tampil.length === 0}
            className="bg-green-800 hover:bg-green-700 disabled:bg-gray-700 text-green-200 text-sm font-medium px-4 py-2.5 rounded-lg">
            💾 Backup & Hapus ({tampil.length})
          </button>
          <button onClick={() => hapusSemua(false)} disabled={busy || tampil.length === 0}
            className="bg-red-800 hover:bg-red-700 disabled:bg-gray-700 text-red-200 text-sm font-medium px-4 py-2.5 rounded-lg">
            🗑️ Hapus ({tampil.length}) tanpa backup
          </button>
        </div>
      </div>

      {pesan && <div className="bg-green-900/60 border border-green-700 text-green-200 px-4 py-3 rounded-lg mb-3 text-sm">{pesan}</div>}
      {error && <div className="bg-red-900/60 border border-red-700 text-red-200 px-4 py-3 rounded-lg mb-3 text-sm">❌ {error}</div>}
      {rows.length >= BATAS && (
        <div className="bg-yellow-900/40 border border-yellow-700 text-yellow-200 px-4 py-3 rounded-lg mb-3 text-sm">
          Hanya {BATAS} permintaan terbaru yang dimuat. Persempit tanggal untuk menghapus data yang lebih lama.
        </div>
      )}

      {loading ? (
        <div className="text-center py-12 text-gray-400">Memuat data…</div>
      ) : tampil.length === 0 ? (
        <div className="text-center py-12 text-gray-400">Tidak ada data RBK</div>
      ) : (
        <div className="space-y-2">
          <p className="text-xs text-gray-400">{tampil.length} permintaan</p>
          {tampil.slice(0, 300).map((r) => (
            <div key={r.id} className="bg-gray-900 border border-gray-800 rounded-lg px-4 py-3 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-medium truncate">{r.nama_barang ?? `"${r.input_name ?? '-'}"`}</p>
                <p className="text-xs text-gray-500 mt-0.5">
                  {tgl(r.created_at)} · {r.outlet_name ?? '-'} · {r.me_outlet ?? '-'} · {r.qty_input ?? ''} {r.satuan_input ?? ''} · {STATUS[r.status] ?? r.status}
                </p>
              </div>
              <button onClick={() => hapusSatu(r)} disabled={busy}
                className="shrink-0 bg-red-900 hover:bg-red-700 disabled:bg-gray-700 text-red-200 text-xs font-medium px-3 py-2 rounded-lg">Hapus</button>
            </div>
          ))}
          {tampil.length > 300 && (
            <p className="text-center text-xs text-gray-500">Menampilkan 300 dari {tampil.length}. Tombol hapus massal tetap menghapus semua {tampil.length}.</p>
          )}
        </div>
      )}
    </div>
  );
}
