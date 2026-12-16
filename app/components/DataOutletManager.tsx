'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { getOutlets, type ExportRow } from '@/lib/export';
import { uploadOutletData, limitEfektif } from '@/lib/outlets';

const PER_HALAMAN = 50;

const teks = (v: unknown) => (v === null || v === undefined || v === '' ? '' : String(v));
const angka = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const rupiah = (v: unknown) => `Rp ${Math.round(angka(v)).toLocaleString('id-ID')}`;
// Outlet panel (NIO induk + "-angka") memakai saldo & limit induknya: jangan dijumlah dua kali
const isPanel = (o: ExportRow) => /-\d+$/.test(teks(o.nio));
const limitEf = (o: ExportRow) => limitEfektif(angka(o.limit_rupiah), teks(o.hc));
const topTeks = (o: ExportRow) => teks(o.top_label) || (teks(o.top_hari) ? `${teks(o.top_hari)}` : '-');
const hcWarna: Record<string, string> = {
  A: 'bg-green-900/60 text-green-200',
  B: 'bg-yellow-900/60 text-yellow-200',
  C: 'bg-orange-900/60 text-orange-200',
  D: 'bg-red-900/60 text-red-200',
};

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
  const [filterStatus, setFilterStatus] = useState('ON');
  const [filterRayon, setFilterRayon] = useState('');
  const [filterHc, setFilterHc] = useState('');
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

  const daftarRayon = useMemo(
    () => [...new Set(outlets.map((o) => teks(o.rayon)).filter(Boolean))].sort(),
    [outlets]
  );

  const tersaring = useMemo(() => {
    const q = cari.toLowerCase().trim();
    return outlets.filter((o) => {
      if (filterCluster && teks(o.cluster) !== filterCluster) return false;
      if (filterMe && teks(o.me) !== filterMe) return false;
      if (filterStatus === 'ON' && teks(o.status) === 'OFF') return false;
      if (filterStatus === 'OFF' && teks(o.status) !== 'OFF') return false;
      if (filterStatus === 'LM' && angka(o.list_merah) <= 0) return false;
      if (filterRayon && teks(o.rayon) !== filterRayon) return false;
      if (filterHc && teks(o.hc) !== filterHc) return false;
      if (!q) return true;
      return (
        teks(o.nio).toLowerCase().includes(q) ||
        teks(o.name).toLowerCase().includes(q) ||
        teks(o.kelompok).toLowerCase().includes(q) ||
        teks(o.kecamatan).toLowerCase().includes(q)
      );
    });
  }, [outlets, cari, filterCluster, filterMe, filterStatus, filterRayon, filterHc]);

  const ringkasan = useMemo(() => {
    const perCluster: Record<string, number> = {};
    let limit = 0;
    let saldo = 0;
    let lm = 0;
    let outletLm = 0;
    let on = 0;
    let panel = 0;
    for (const o of tersaring) {
      if (isPanel(o)) { panel++; continue; }
      const c = teks(o.cluster) || '-';
      perCluster[c] = (perCluster[c] || 0) + 1;
      limit += limitEf(o);
      saldo += angka(o.current_saldo);
      if (angka(o.list_merah) > 0) { lm += angka(o.list_merah); outletLm++; }
      if (teks(o.status) !== 'OFF') on++;
    }
    return { perCluster, limit, saldo, lm, outletLm, on, panel, induk: tersaring.length - panel };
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
    const header = ['Kecamatan', 'No Outlet', 'Nama Outlet', 'ME', 'Status', 'RY', 'Cluster', 'Kelompok', 'Target',
      'LIMIT', 'TOP', 'HC', 'Data Kurang', 'SALDO', 'MAX.U', 'MAX.D', 'LM'];
    const rp = (v: unknown) => (v == null || v === '' ? '-' : Math.round(angka(v)).toLocaleString('id-ID'));
    const baris = tersaring.map((o) =>
      [
        teks(o.kecamatan),
        teks(o.nio),
        teks(o.name),
        teks(o.me),
        teks(o.status),
        teks(o.rayon),
        teks(o.cluster),
        teks(o.kelompok),
        o.target == null ? '-' : String(Math.round(angka(o.target))),
        o.limit_rupiah == null ? '-' : String(Math.round(angka(o.limit_rupiah))),
        topTeks(o),
        teks(o.hc),
        teks(o.data_kurang) || '-',
        rp(o.current_saldo),
        teks(o.max_u) || '0',
        teks(o.due) || '0',
        rp(o.list_merah),
      ]
        .map(sel)
        .join(';')
    );
    const csv = '﻿' + [header.join(';'), ...baris].join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `MDO_${new Date().toISOString().slice(0, 10)}.csv`;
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
            {loading
              ? 'Memuat…'
              : (() => {
                  const induk = outlets.filter((o) => !isPanel(o));
                  const on = induk.filter((o) => teks(o.status) !== 'OFF').length;
                  return `${induk.length.toLocaleString('id-ID')} outlet · ${on.toLocaleString('id-ID')} ON · ${(induk.length - on).toLocaleString('id-ID')} OFF · ${(outlets.length - induk.length).toLocaleString('id-ID')} panel`;
                })()}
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
          <p>
            Format MDO (pemisah titik koma):{' '}
            <span className="text-gray-200 break-words">
              Kecamatan; No Outlet; Nama Outlet; ME; Status; RY; Cluster; Kelompok; Target; LIMIT; TOP; HC; Data Kurang; SALDO; MAX.U; MAX.D; LM
            </span>
          </p>
          <p>No Outlet wajib & unik. Status ON / OFF. Angka boleh pakai titik ribuan (93.005.813). &quot;-&quot; dan &quot;#N/A&quot; dianggap kosong.</p>
          <p>Limit efektif = LIMIT + 10% bila HC A atau B. LM = nilai faktur yang lewat &gt; 7 hari dari jatuh tempo.</p>
          <p className="text-yellow-400">
            NIO sama diperbarui, NIO baru ditambahkan. Outlet OFF tetap ada & tetap bisa dipilih di Sales Order (diberi label OFF).
            Outlet panel (mis. 16010001-1) otomatis ikut outlet induknya. Outlet yang tidak ada di file dinonaktifkan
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
      <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 mb-4">
        <input
          type="text"
          placeholder="🔍 Cari NIO, nama, kecamatan…"
          value={cari}
          onChange={(e) => { setCari(e.target.value); setHalaman(1); }}
          className={`${inputCls} col-span-2`}
        />
        <select value={filterStatus} onChange={(e) => { setFilterStatus(e.target.value); setHalaman(1); }} className={inputCls}>
          <option value="ON">Status ON</option>
          <option value="OFF">Status OFF</option>
          <option value="LM">Ada List Merah</option>
          <option value="">Semua status</option>
        </select>
        <select value={filterMe} onChange={(e) => { setFilterMe(e.target.value); setHalaman(1); }} className={inputCls}>
          <option value="">Semua ME</option>
          {daftarMe.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
        <select value={filterCluster} onChange={(e) => { setFilterCluster(e.target.value); setHalaman(1); }} className={inputCls}>
          <option value="">Semua cluster</option>
          {daftarCluster.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <div className="grid grid-cols-2 gap-2">
          <select value={filterRayon} onChange={(e) => { setFilterRayon(e.target.value); setHalaman(1); }} className={inputCls}>
            <option value="">RY</option>
            {daftarRayon.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
          <select value={filterHc} onChange={(e) => { setFilterHc(e.target.value); setHalaman(1); }} className={inputCls}>
            <option value="">HC</option>
            {['A', 'B', 'C', 'D'].map((h) => <option key={h} value={h}>{h}</option>)}
          </select>
        </div>
      </div>

      {/* Ringkasan */}
      {!loading && !loadError && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 mb-4">
          <div className="bg-gray-900 border border-gray-800 rounded-lg p-3">
            <p className="text-xs text-gray-400">Outlet</p>
            <p className="text-xl font-bold">{ringkasan.induk.toLocaleString('id-ID')}</p>
            <p className="text-xs text-gray-500">
              {ringkasan.on.toLocaleString('id-ID')} ON{ringkasan.panel > 0 ? ` · + ${ringkasan.panel.toLocaleString('id-ID')} panel` : ''}
            </p>
          </div>
          <div className="bg-gray-900 border border-gray-800 rounded-lg p-3">
            <p className="text-xs text-gray-400">Per cluster</p>
            <p className="text-sm font-semibold mt-1">
              {Object.entries(ringkasan.perCluster).sort().map(([c, n]) => `${c} ${n}`).join(' · ') || '-'}
            </p>
          </div>
          <div className="bg-gray-900 border border-gray-800 rounded-lg p-3">
            <p className="text-xs text-gray-400">Total limit efektif</p>
            <p className="text-sm sm:text-base font-semibold">{rupiah(ringkasan.limit)}</p>
          </div>
          <div className="bg-gray-900 border border-gray-800 rounded-lg p-3">
            <p className="text-xs text-gray-400">Total saldo</p>
            <p className="text-sm sm:text-base font-semibold text-orange-300">{rupiah(ringkasan.saldo)}</p>
          </div>
          <div className="bg-gray-900 border border-red-900 rounded-lg p-3 col-span-2 sm:col-span-1">
            <p className="text-xs text-gray-400">List merah (LM)</p>
            <p className="text-sm sm:text-base font-semibold text-red-300">{rupiah(ringkasan.lm)}</p>
            <p className="text-xs text-gray-500">{ringkasan.outletLm.toLocaleString('id-ID')} outlet</p>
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
              <div
                key={teks(o.id)}
                className={`bg-gray-900 border rounded-lg p-3 ${teks(o.status) === 'OFF' ? 'border-gray-800 opacity-70' : 'border-gray-800'}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="font-semibold leading-snug">{teks(o.name) || '-'}</p>
                  <div className="shrink-0 flex gap-1">
                    {teks(o.status) && (
                      <span className={`text-xs px-2 py-0.5 rounded ${teks(o.status) === 'OFF' ? 'bg-gray-700 text-gray-300' : 'bg-green-900/60 text-green-200'}`}>
                        {teks(o.status)}
                      </span>
                    )}
                    {teks(o.cluster) && (
                      <span className="text-xs px-2 py-0.5 rounded bg-blue-900/60 text-blue-200">{teks(o.cluster)}</span>
                    )}
                  </div>
                </div>
                <p className="text-xs text-gray-400 mt-0.5">
                  NIO {teks(o.nio) || '-'} · {teks(o.me) || '-'}
                  {teks(o.rayon) ? ` · ${teks(o.rayon)}` : ''}
                  {teks(o.kelompok) ? ` · ${teks(o.kelompok)}` : ''}
                </p>
                {teks(o.kecamatan) && <p className="text-xs text-gray-500">📍 {teks(o.kecamatan)}</p>}
                <div className="grid grid-cols-2 gap-x-3 gap-y-1 mt-2 text-xs">
                  <span className="text-gray-400">Limit <span className="text-gray-100">{rupiah(limitEf(o))}</span></span>
                  <span className="text-gray-400">Saldo <span className="text-orange-300">{rupiah(o.current_saldo)}</span></span>
                  <span className="text-gray-400">TOP <span className="text-gray-100">{topTeks(o)}</span></span>
                  <span className="text-gray-400">
                    HC{' '}
                    {teks(o.hc) ? (
                      <span className={`px-1.5 rounded ${hcWarna[teks(o.hc)] || 'text-gray-100'}`}>{teks(o.hc)}</span>
                    ) : (
                      <span className="text-gray-100">-</span>
                    )}
                  </span>
                  <span className="text-gray-400">Usia/Due <span className="text-gray-100">{teks(o.max_u) || '0'} / {teks(o.due) || '0'} hr</span></span>
                  <span className="text-gray-400">Target <span className="text-gray-100">{o.target == null ? '-' : rupiah(o.target)}</span></span>
                </div>
                {angka(o.list_merah) > 0 && (
                  <p className="mt-2 text-xs text-red-300 bg-red-950/50 rounded px-2 py-1">🔴 List merah {rupiah(o.list_merah)}</p>
                )}
                {teks(o.data_kurang) && (
                  <p className="mt-1 text-xs text-yellow-300/80">📄 Kurang: {teks(o.data_kurang)}</p>
                )}
              </div>
            ))}
          </div>

          {/* Laptop: tabel */}
          <div className="hidden sm:block bg-gray-900 border border-gray-800 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm whitespace-nowrap">
                <thead>
                  <tr className="bg-gray-800 text-left text-gray-300">
                    <th className="px-3 py-3 font-medium">NIO</th>
                    <th className="px-3 py-3 font-medium">Nama Outlet</th>
                    <th className="px-3 py-3 font-medium">Status</th>
                    <th className="px-3 py-3 font-medium">ME</th>
                    <th className="px-3 py-3 font-medium">RY</th>
                    <th className="px-3 py-3 font-medium">Cluster</th>
                    <th className="px-3 py-3 font-medium">Kelompok</th>
                    <th className="px-3 py-3 font-medium">Kecamatan</th>
                    <th className="px-3 py-3 font-medium text-right">Target</th>
                    <th className="px-3 py-3 font-medium text-right">Limit efektif</th>
                    <th className="px-3 py-3 font-medium text-right">TOP</th>
                    <th className="px-3 py-3 font-medium">HC</th>
                    <th className="px-3 py-3 font-medium text-right">Saldo</th>
                    <th className="px-3 py-3 font-medium text-right">MAX.U</th>
                    <th className="px-3 py-3 font-medium text-right">MAX.D</th>
                    <th className="px-3 py-3 font-medium text-right">LM</th>
                    <th className="px-3 py-3 font-medium">Data Kurang</th>
                  </tr>
                </thead>
                <tbody>
                  {tampil.map((o) => (
                    <tr
                      key={teks(o.id)}
                      className={`border-t border-gray-800 hover:bg-gray-800/60 ${teks(o.status) === 'OFF' ? 'text-gray-500' : ''}`}
                    >
                      <td className="px-3 py-2.5 font-mono text-gray-300">{teks(o.nio) || '-'}</td>
                      <td className="px-3 py-2.5">{teks(o.name) || '-'}</td>
                      <td className="px-3 py-2.5">
                        {teks(o.status) ? (
                          <span className={`text-xs px-2 py-0.5 rounded ${teks(o.status) === 'OFF' ? 'bg-gray-700 text-gray-300' : 'bg-green-900/60 text-green-200'}`}>
                            {teks(o.status)}
                          </span>
                        ) : '-'}
                      </td>
                      <td className="px-3 py-2.5">{teks(o.me) || '-'}</td>
                      <td className="px-3 py-2.5">{teks(o.rayon) || '-'}</td>
                      <td className="px-3 py-2.5">{teks(o.cluster) || '-'}</td>
                      <td className="px-3 py-2.5 text-gray-300">{teks(o.kelompok) || '-'}</td>
                      <td className="px-3 py-2.5 text-gray-300">{teks(o.kecamatan) || '-'}</td>
                      <td className="px-3 py-2.5 text-right">{o.target == null ? '-' : rupiah(o.target)}</td>
                      <td className="px-3 py-2.5 text-right">{rupiah(limitEf(o))}</td>
                      <td className="px-3 py-2.5 text-right">{topTeks(o)}</td>
                      <td className="px-3 py-2.5">
                        {teks(o.hc) ? <span className={`text-xs px-2 py-0.5 rounded ${hcWarna[teks(o.hc)] || ''}`}>{teks(o.hc)}</span> : '-'}
                      </td>
                      <td className="px-3 py-2.5 text-right text-orange-300">{rupiah(o.current_saldo)}</td>
                      <td className="px-3 py-2.5 text-right">{teks(o.max_u) || '0'}</td>
                      <td className="px-3 py-2.5 text-right">{teks(o.due) || '0'}</td>
                      <td className={`px-3 py-2.5 text-right ${angka(o.list_merah) > 0 ? 'text-red-300 font-semibold' : ''}`}>
                        {angka(o.list_merah) > 0 ? rupiah(o.list_merah) : '-'}
                      </td>
                      <td className="px-3 py-2.5 text-xs text-gray-400 max-w-[220px] truncate" title={teks(o.data_kurang)}>
                        {teks(o.data_kurang) || '-'}
                      </td>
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
