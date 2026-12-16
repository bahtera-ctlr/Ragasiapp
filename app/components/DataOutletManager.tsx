'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { getOutlets, type ExportRow } from '@/lib/export';
import { uploadOutletData } from '@/lib/outlets';

const PER_HALAMAN = 50;

const teks = (v: unknown) => (v === null || v === undefined || v === '' ? '' : String(v));
const angka = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const rupiah = (v: unknown) => `Rp ${Math.round(angka(v)).toLocaleString('id-ID')}`;

export default function DataOutletManager() {
  const [outlets, setOutlets] = useState<ExportRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);

  const [cari, setCari] = useState('');
  const [filterCluster, setFilterCluster] = useState('');
  const [filterMe, setFilterMe] = useState('');
  const [halaman, setHalaman] = useState(1);

  const muat = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    const res = await getOutlets();
    if (res.error) setLoadError(res.error);
    else setOutlets(res.data || []);
    setLoading(false);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    muat();
  }, [muat]);

  const daftarCluster = useMemo(
    () => [...new Set(outlets.map((o) => teks(o.cluster)).filter(Boolean))].sort(),
    [outlets]
  );
  const daftarMe = useMemo(
    () => [...new Set(outlets.map((o) => teks(o.me)).filter(Boolean))].sort(),
    [outlets]
  );

  const tersaring = useMemo(() => {
    const q = cari.toLowerCase().trim();
    return outlets.filter((o) => {
      if (filterCluster && teks(o.cluster) !== filterCluster) return false;
      if (filterMe && teks(o.me) !== filterMe) return false;
      if (!q) return true;
      return (
        teks(o.nio).toLowerCase().includes(q) ||
        teks(o.name).toLowerCase().includes(q) ||
        teks(o.kelompok).toLowerCase().includes(q)
      );
    });
  }, [outlets, cari, filterCluster, filterMe]);

  const ringkasan = useMemo(() => {
    const perCluster: Record<string, number> = {};
    let limit = 0;
    let saldo = 0;
    for (const o of tersaring) {
      const c = teks(o.cluster) || '-';
      perCluster[c] = (perCluster[c] || 0) + 1;
      limit += angka(o.limit_rupiah);
      saldo += angka(o.current_saldo);
    }
    return { perCluster, limit, saldo };
  }, [tersaring]);

  const totalHalaman = Math.max(1, Math.ceil(tersaring.length / PER_HALAMAN));
  const halamanAman = Math.min(halaman, totalHalaman);
  const tampil = tersaring.slice((halamanAman - 1) * PER_HALAMAN, halamanAman * PER_HALAMAN);

  const handleUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setUploadError(null);
    setUploadSuccess(null);
    try {
      const text = await file.text();
      const result = await uploadOutletData(text);
      setUploadSuccess(`✓ Upload berhasil — ${result.message}`);
      await muat();
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : String(error));
    } finally {
      setUploading(false);
      event.target.value = '';
    }
  };

  // Export dalam format yang sama dengan upload, jadi bisa langsung diupload ulang
  const handleExport = () => {
    if (tersaring.length === 0) return;
    const sel = (v: string) => (/[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const header = ['NIO', 'NAMA OUTLET', 'ME', 'CLUSTER', 'KELOMPOK', 'LIMIT', 'TOP', 'DUE', 'SALDO'];
    const baris = tersaring.map((o) =>
      [
        teks(o.nio),
        teks(o.name),
        teks(o.me),
        teks(o.cluster),
        teks(o.kelompok),
        o.limit_rupiah == null ? '' : String(Math.round(angka(o.limit_rupiah))),
        teks(o.top_hari),
        teks(o.due),
        o.current_saldo == null ? '' : String(Math.round(angka(o.current_saldo))),
      ]
        .map(sel)
        .join(';')
    );
    const csv = '﻿' + [header.join(';'), ...baris].join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `data-outlet_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const inputCls =
    'w-full px-3 py-2.5 bg-gray-800 border border-gray-700 rounded-lg text-white text-base sm:text-sm placeholder-gray-500 focus:outline-none focus:border-blue-500';

  return (
    <div className="text-white">
      {/* Judul + tombol */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3 mb-5">
        <div>
          <h2 className="text-2xl font-bold">Data Outlet</h2>
          <p className="text-sm text-gray-400 mt-1">
            {loading ? 'Memuat…' : `${outlets.length.toLocaleString('id-ID')} outlet aktif`}
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex">
          <label className="block">
            <input type="file" accept=".csv,.txt" onChange={handleUpload} disabled={uploading} className="hidden" />
            <span
              className={`block text-center px-4 py-2.5 rounded-lg font-semibold cursor-pointer transition-colors ${
                uploading ? 'bg-gray-600 text-gray-400 cursor-not-allowed' : 'bg-blue-600 hover:bg-blue-700 text-white'
              }`}
            >
              {uploading ? '⏳ Mengupload…' : '📤 Upload CSV'}
            </span>
          </label>
          <button
            onClick={handleExport}
            disabled={loading || tersaring.length === 0}
            className="px-4 py-2.5 rounded-lg font-semibold bg-green-600 hover:bg-green-700 disabled:bg-gray-600 disabled:text-gray-400 text-white transition-colors"
          >
            ⬇️ Export CSV
          </button>
        </div>
      </div>

      {/* Petunjuk format */}
      <details className="bg-gray-900 border border-gray-800 rounded-lg mb-4 text-sm">
        <summary className="cursor-pointer px-4 py-3 text-gray-300 font-medium">ℹ️ Format file CSV & cara kerja upload</summary>
        <div className="px-4 pb-4 text-gray-400 space-y-2">
          <p>Kolom: <span className="text-gray-200">NIO, NAMA OUTLET, ME, CLUSTER, KELOMPOK, LIMIT, TOP, DUE, SALDO</span> (pemisah koma, titik koma, atau tab).</p>
          <p>NIO wajib dan unik. LIMIT & SALDO dalam rupiah (1000000 atau 1.000.000). TOP & DUE dalam hari.</p>
          <p className="text-yellow-400">
            Outlet dengan NIO yang sama diperbarui, NIO baru ditambahkan, outlet yang tidak ada di file dinonaktifkan
            (tidak dihapus — order, invoice & riwayatnya tetap aman).
          </p>
          <p>Tips: Export CSV menghasilkan format yang sama, jadi bisa diedit lalu diupload ulang.</p>
        </div>
      </details>

      {uploadError && (
        <div className="bg-red-900/60 border border-red-700 text-red-200 px-4 py-3 rounded-lg mb-4 text-sm">❌ {uploadError}</div>
      )}
      {uploadSuccess && (
        <div className="bg-green-900/60 border border-green-700 text-green-200 px-4 py-3 rounded-lg mb-4 text-sm">{uploadSuccess}</div>
      )}

      {/* Filter */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-4">
        <input
          type="text"
          placeholder="🔍 Cari NIO, nama outlet, kelompok…"
          value={cari}
          onChange={(e) => { setCari(e.target.value); setHalaman(1); }}
          className={`${inputCls} col-span-2`}
        />
        <select value={filterCluster} onChange={(e) => { setFilterCluster(e.target.value); setHalaman(1); }} className={inputCls}>
          <option value="">Semua cluster</option>
          {daftarCluster.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select value={filterMe} onChange={(e) => { setFilterMe(e.target.value); setHalaman(1); }} className={inputCls}>
          <option value="">Semua ME</option>
          {daftarMe.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
      </div>

      {/* Ringkasan */}
      {!loading && !loadError && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-4">
          <div className="bg-gray-900 border border-gray-800 rounded-lg p-3">
            <p className="text-xs text-gray-400">Outlet</p>
            <p className="text-xl font-bold">{tersaring.length.toLocaleString('id-ID')}</p>
          </div>
          <div className="bg-gray-900 border border-gray-800 rounded-lg p-3">
            <p className="text-xs text-gray-400">Per cluster</p>
            <p className="text-sm font-semibold mt-1">
              {Object.entries(ringkasan.perCluster).sort().map(([c, n]) => `${c} ${n}`).join(' · ') || '-'}
            </p>
          </div>
          <div className="bg-gray-900 border border-gray-800 rounded-lg p-3">
            <p className="text-xs text-gray-400">Total limit</p>
            <p className="text-sm sm:text-base font-semibold">{rupiah(ringkasan.limit)}</p>
          </div>
          <div className="bg-gray-900 border border-gray-800 rounded-lg p-3">
            <p className="text-xs text-gray-400">Total saldo</p>
            <p className="text-sm sm:text-base font-semibold text-orange-300">{rupiah(ringkasan.saldo)}</p>
          </div>
        </div>
      )}

      {/* Daftar */}
      {loading ? (
        <div className="text-center py-10 text-gray-400">Memuat data outlet…</div>
      ) : loadError ? (
        <div className="text-center py-10 text-red-300">Gagal memuat: {loadError}</div>
      ) : tersaring.length === 0 ? (
        <div className="text-center py-10 text-gray-400">
          {outlets.length === 0 ? 'Belum ada data outlet' : 'Tidak ada outlet yang cocok'}
        </div>
      ) : (
        <>
          {/* HP: kartu */}
          <div className="sm:hidden space-y-2">
            {tampil.map((o) => (
              <div key={teks(o.id)} className="bg-gray-900 border border-gray-800 rounded-lg p-3">
                <div className="flex items-start justify-between gap-2">
                  <p className="font-semibold leading-snug">{teks(o.name) || '-'}</p>
                  {teks(o.cluster) && (
                    <span className="shrink-0 text-xs px-2 py-0.5 rounded bg-blue-900/60 text-blue-200">{teks(o.cluster)}</span>
                  )}
                </div>
                <p className="text-xs text-gray-400 mt-0.5">
                  NIO {teks(o.nio) || '-'} · {teks(o.me) || '-'}{teks(o.kelompok) ? ` · ${teks(o.kelompok)}` : ''}
                </p>
                <div className="grid grid-cols-2 gap-x-3 gap-y-1 mt-2 text-xs">
                  <span className="text-gray-400">Limit <span className="text-gray-100">{rupiah(o.limit_rupiah)}</span></span>
                  <span className="text-gray-400">Saldo <span className="text-orange-300">{rupiah(o.current_saldo)}</span></span>
                  <span className="text-gray-400">TOP <span className="text-gray-100">{teks(o.top_hari) || '-'} hari</span></span>
                  <span className="text-gray-400">DUE <span className="text-gray-100">{teks(o.due) || '-'} hari</span></span>
                </div>
              </div>
            ))}
          </div>

          {/* Laptop: tabel */}
          <div className="hidden sm:block bg-gray-900 border border-gray-800 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm whitespace-nowrap">
                <thead>
                  <tr className="bg-gray-800 text-left text-gray-300">
                    <th className="px-4 py-3 font-medium">NIO</th>
                    <th className="px-4 py-3 font-medium">Nama Outlet</th>
                    <th className="px-4 py-3 font-medium">ME</th>
                    <th className="px-4 py-3 font-medium">Cluster</th>
                    <th className="px-4 py-3 font-medium">Kelompok</th>
                    <th className="px-4 py-3 font-medium text-right">TOP</th>
                    <th className="px-4 py-3 font-medium text-right">DUE</th>
                    <th className="px-4 py-3 font-medium text-right">Limit</th>
                    <th className="px-4 py-3 font-medium text-right">Saldo</th>
                  </tr>
                </thead>
                <tbody>
                  {tampil.map((o) => (
                    <tr key={teks(o.id)} className="border-t border-gray-800 hover:bg-gray-800/60">
                      <td className="px-4 py-2.5 font-mono text-gray-300">{teks(o.nio) || '-'}</td>
                      <td className="px-4 py-2.5">{teks(o.name) || '-'}</td>
                      <td className="px-4 py-2.5">{teks(o.me) || '-'}</td>
                      <td className="px-4 py-2.5">{teks(o.cluster) || '-'}</td>
                      <td className="px-4 py-2.5 text-gray-300">{teks(o.kelompok) || '-'}</td>
                      <td className="px-4 py-2.5 text-right">{teks(o.top_hari) || '-'}</td>
                      <td className="px-4 py-2.5 text-right">{teks(o.due) || '-'}</td>
                      <td className="px-4 py-2.5 text-right">{rupiah(o.limit_rupiah)}</td>
                      <td className="px-4 py-2.5 text-right text-orange-300">{rupiah(o.current_saldo)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Halaman */}
          {totalHalaman > 1 && (
            <div className="flex items-center justify-between gap-2 mt-4">
              <button
                onClick={() => setHalaman(Math.max(1, halamanAman - 1))}
                disabled={halamanAman === 1}
                className="px-4 py-2.5 rounded-lg bg-gray-800 hover:bg-gray-700 disabled:opacity-40"
              >
                ← Sebelumnya
              </button>
              <span className="text-sm text-gray-400">Halaman {halamanAman} / {totalHalaman}</span>
              <button
                onClick={() => setHalaman(Math.min(totalHalaman, halamanAman + 1))}
                disabled={halamanAman === totalHalaman}
                className="px-4 py-2.5 rounded-lg bg-gray-800 hover:bg-gray-700 disabled:opacity-40"
              >
                Berikutnya →
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
