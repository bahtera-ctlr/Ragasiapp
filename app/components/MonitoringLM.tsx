'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ambilCatatanLM, ambilMonitoringLM, daftarSnapshot, simpanCatatanLM, ambilBayarManual, simpanBayarManual,
  BATAS_LM_HARI, BarisLM, CatatanLM, BayarManual,
} from '@/lib/monitoring-lm';
import { downloadCSV } from '@/lib/invoice-report';

const angka = (n: number) => Math.round(n).toLocaleString('id-ID');
const rp = (n: number) => `Rp ${angka(n)}`;
const BULAN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
/** 2026-12-25 → 25/12/26 */
const tglPendek = (iso: string) => { const [y, m, d] = iso.split('-'); return `${d}/${m}/${y.slice(2)}`; };
/** 2026-12-25 → 25 Des 2026 */
const tglPanjang = (iso: string) => { const [y, m, d] = iso.split('-'); return `${Number(d)} ${BULAN[Number(m) - 1]} ${y}`; };
const waktu = (iso: string) => new Date(iso).toLocaleString('id-ID', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/** Monitoring Faktur LM: outlet yang punya faktur lewat jatuh tempo > 7 hari, beserta catatan kunjungan/collection ME. */
export default function MonitoringLM({ namaPengguna }: { namaPengguna: string }) {
  const [tanggalList, setTanggalList] = useState<string[]>([]);
  const [awal, setAwal] = useState('');
  const [baris, setBaris] = useState<BarisLM[]>([]);
  const [catatan, setCatatan] = useState<Record<string, CatatanLM[]>>({});
  const [filterMe, setFilterMe] = useState('');
  const [cari, setCari] = useState('');
  const [memuat, setMemuat] = useState(true);
  const [galat, setGalat] = useState('');
  const [edit, setEdit] = useState<{ outlet: string; teks: string } | null>(null);
  const [menyimpan, setMenyimpan] = useState(false);
  const [riwayat, setRiwayat] = useState<string | null>(null);
  const [manual, setManual] = useState<Record<string, BayarManual>>({});
  const [editBayar, setEditBayar] = useState<{ outlet: string; teks: string } | null>(null);

  // Tanggal foto terbaru = kondisi "sekarang" (upload Cek Faktur terakhir)
  const kini = tanggalList[0] || '';

  useEffect(() => {
    daftarSnapshot()
      .then((d) => {
        const t = d.map((x) => x.tanggal);
        setTanggalList(t);
        // Default pembanding: foto ±7 hari lalu bila ada, kalau tidak foto paling lama yang tersedia
        const batas = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
        setAwal(t.find((x) => x <= batas) || t[t.length - 1] || '');
        if (t.length === 0) setMemuat(false);
      })
      .catch((e) => { setGalat(`Gagal memuat: ${e.message}. Pastikan SQL monitoring-lm.sql sudah dijalankan.`); setMemuat(false); });
  }, []);

  const muat = useCallback(async (tgl: string) => {
    if (!tgl) return;
    setMemuat(true); setGalat('');
    try {
      const data = await ambilMonitoringLM(tgl);
      setCatatan(await ambilCatatanLM(data.map((b) => b.no_outlet)));
      let m: Record<string, BayarManual> = {};
      try { m = await ambilBayarManual(tgl); } catch { /* tabel manual belum dibuat → pakai otomatis */ }
      setManual(m);
      setBaris(data);
    } catch (e) {
      setGalat(`Gagal memuat: ${(e as Error).message}`);
    } finally {
      setMemuat(false);
    }
  }, []);

  useEffect(() => { muat(awal); }, [awal, muat]);

  const bayarDari = useCallback((b: BarisLM) => manual[b.no_outlet]?.jumlah ?? b.bayar, [manual]);

  const daftarMe = useMemo(() => [...new Set(baris.map((b) => b.me || '-'))].sort(), [baris]);
  const tampil = useMemo(() => {
    const q = cari.trim().toLowerCase();
    return baris.filter((b) =>
      (!filterMe || (b.me || '-') === filterMe) &&
      (!q || `${b.no_outlet} ${b.nama_outlet}`.toLowerCase().includes(q)));
  }, [baris, filterMe, cari]);

  const total = useMemo(() => tampil.reduce((s, b) => ({
    awal: s.awal + b.saldo_awal, kini: s.kini + b.saldo_kini, bayar: s.bayar + bayarDari(b),
    lunas: s.lunas + (b.saldo_kini <= 0 ? 1 : 0),
  }), { awal: 0, kini: 0, bayar: 0, lunas: 0 }), [tampil, bayarDari]);

  const simpanBayar = async () => {
    if (!editBayar) return;
    const bersih = editBayar.teks.replace(/[^\d]/g, '');
    const jumlah = bersih === '' ? null : Number(bersih);
    setMenyimpan(true);
    try {
      await simpanBayarManual(editBayar.outlet, awal, jumlah, namaPengguna);
      setManual(await ambilBayarManual(awal));
      setEditBayar(null);
    } catch (e) {
      alert(`Gagal menyimpan pembayaran: ${(e as Error).message}`);
    } finally {
      setMenyimpan(false);
    }
  };

  const simpan = async () => {
    if (!edit || !edit.teks.trim()) return;
    setMenyimpan(true);
    try {
      await simpanCatatanLM(edit.outlet, edit.teks.trim(), namaPengguna);
      setCatatan(await ambilCatatanLM(baris.map((b) => b.no_outlet)));
      setEdit(null);
    } catch (e) {
      alert(`Gagal menyimpan catatan: ${(e as Error).message}`);
    } finally {
      setMenyimpan(false);
    }
  };

  const periode = awal && kini ? `${tglPanjang(awal)} - ${tglPanjang(kini)}` : '';

  const unduh = () => {
    const sel = (v: string) => (/[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const kepala = ['NO OUTLET', 'Nama Outlet', 'ME', tglPendek(awal), tglPendek(kini), 'jumlah faktur LM', 'max USIA', 'Max DUE', 'NOTE', ` total pembayaran dari tgl ${periode} `];
    const isi = tampil.map((b) => [
      b.no_outlet, b.nama_outlet || '', b.me || '',
      ` ${angka(b.saldo_awal)} `, b.saldo_kini <= 0 ? ' LUNAS ' : ` ${angka(b.saldo_kini)} `,
      String(b.jumlah_lm), String(b.max_usia), String(b.max_due),
      (catatan[b.no_outlet]?.[0]?.catatan || '').replace(/\s*\n\s*/g, ' '),
      bayarDari(b) > 0 ? ` ${angka(bayarDari(b))} ` : ` TIDAK ADA pembayaran dari tgl ${periode} `,
    ].map(sel).join(';'));
    downloadCSV('\uFEFF' + [kepala.map(sel).join(';'), ...isi].join('\n'), `KLM ${tglPendek(kini).split('/').reverse().join('')}.csv`);
  };

  return (
    <div>
      <div className="bg-gray-900 border border-gray-800 rounded-lg p-4 mb-4 text-sm text-gray-300">
        Outlet yang punya faktur <b>lewat jatuh tempo lebih dari {BATAS_LM_HARI} hari</b>, dihitung dari data Cek Faktur.
        Sistem menyimpan foto saldo setiap kali Cek Faktur di-upload; <b>pembayaran</b> = turunnya saldo semua faktur outlet
        sejak tanggal pembanding sampai upload terakhir ({kini ? tglPanjang(kini) : '-'}).
      </div>

      <div className="flex flex-wrap items-end gap-3 mb-4">
        <label className="text-sm">
          <span className="block text-gray-400 mb-1">Tanggal pembanding (data LM per tanggal)</span>
          <select value={awal} onChange={(e) => setAwal(e.target.value)} className="bg-gray-800 border border-gray-700 rounded px-3 py-2">
            {tanggalList.map((t) => <option key={t} value={t}>{tglPanjang(t)}</option>)}
          </select>
        </label>
        <label className="text-sm">
          <span className="block text-gray-400 mb-1">ME</span>
          <select value={filterMe} onChange={(e) => setFilterMe(e.target.value)} className="bg-gray-800 border border-gray-700 rounded px-3 py-2">
            <option value="">Semua ME</option>
            {daftarMe.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>
        <label className="text-sm flex-1 min-w-[180px]">
          <span className="block text-gray-400 mb-1">Cari outlet</span>
          <input value={cari} onChange={(e) => setCari(e.target.value)} placeholder="Nama / no outlet"
            className="w-full bg-gray-800 border border-gray-700 rounded px-3 py-2" />
        </label>
        <button onClick={unduh} disabled={tampil.length === 0}
          className="bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white font-medium py-2 px-4 rounded-lg">
          📥 Download CSV
        </button>
      </div>

      {galat && <div className="bg-red-900 border border-red-700 text-red-200 px-4 py-3 rounded mb-4 text-sm">{galat}</div>}

      {awal && awal === kini && !memuat && (
        <div className="bg-yellow-900/40 border border-yellow-700 text-yellow-200 px-4 py-3 rounded mb-4 text-sm">
          Tanggal pembanding sama dengan upload terakhir, jadi pembayaran masih 0. Angka pembayaran muncul setelah
          Cek Faktur di-upload lagi di hari berikutnya.
        </div>
      )}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
        <Kartu judul="Outlet LM" nilai={`${tampil.length}`} sub={`${total.lunas} sudah lunas`} />
        <Kartu judul={`Saldo LM ${awal ? tglPendek(awal) : ''}`} nilai={rp(total.awal)} />
        <Kartu judul={`Sisa ${kini ? tglPendek(kini) : ''}`} nilai={rp(total.kini)} />
        <Kartu judul="Total pembayaran" nilai={rp(total.bayar)} />
      </div>

      {memuat ? (
        <div className="text-center text-gray-400 py-12">Memuat data...</div>
      ) : tanggalList.length === 0 ? (
        <div className="text-center text-gray-400 py-12">Belum ada foto saldo. Upload Cek Faktur dulu.</div>
      ) : (
        <div className="bg-gray-900 border border-gray-800 rounded-lg overflow-hidden">
          <div className="overflow-auto max-h-[70vh]">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-700 text-left whitespace-nowrap">
                  {['No Outlet', 'Nama Outlet', 'ME', tglPendek(awal), kini ? tglPendek(kini) : '-', 'Faktur LM', 'Max Usia', 'Max Due', 'Note', 'Pembayaran'].map((h, i) => (
                    <th key={i} className={`sticky top-0 z-10 bg-gray-800 px-3 py-3 font-medium ${i >= 3 && i <= 7 ? 'text-right' : ''} ${i === 9 ? 'text-right' : ''}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {tampil.map((b) => {
                  const cat = catatan[b.no_outlet] || [];
                  const sedangEdit = edit?.outlet === b.no_outlet;
                  return (
                    <tr key={b.no_outlet} className="border-b border-gray-800 align-top hover:bg-gray-800/50">
                      <td className="px-3 py-2 whitespace-nowrap text-gray-400">{b.no_outlet}</td>
                      <td className="px-3 py-2 font-medium min-w-[160px]">{b.nama_outlet}</td>
                      <td className="px-3 py-2">{b.me || '-'}</td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">{angka(b.saldo_awal)}</td>
                      <td className={`px-3 py-2 text-right whitespace-nowrap font-semibold ${b.saldo_kini <= 0 ? 'text-green-400' : ''}`}>
                        {b.saldo_kini <= 0 ? 'LUNAS' : angka(b.saldo_kini)}
                      </td>
                      <td className="px-3 py-2 text-right">{b.jumlah_lm}</td>
                      <td className="px-3 py-2 text-right">{b.max_usia}</td>
                      <td className={`px-3 py-2 text-right font-semibold ${b.max_due > 30 ? 'text-red-400' : b.max_due > 14 ? 'text-orange-300' : 'text-yellow-300'}`}>{b.max_due}</td>
                      <td className="px-3 py-2 min-w-[260px] max-w-[380px]">
                        {sedangEdit ? (
                          <div>
                            <textarea autoFocus rows={3} value={edit.teks} onChange={(e) => setEdit({ outlet: b.no_outlet, teks: e.target.value })}
                              placeholder="Hasil kunjungan / follow up / janji bayar…"
                              className="w-full bg-gray-800 border border-gray-600 rounded px-2 py-1" />
                            <div className="flex gap-2 mt-1">
                              <button onClick={simpan} disabled={menyimpan || !edit.teks.trim()}
                                className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-3 py-1 rounded text-xs">{menyimpan ? 'Menyimpan…' : 'Simpan'}</button>
                              <button onClick={() => setEdit(null)} className="bg-gray-700 hover:bg-gray-600 px-3 py-1 rounded text-xs">Batal</button>
                            </div>
                          </div>
                        ) : (
                          <div>
                            {cat[0] ? (
                              <>
                                <p className="whitespace-pre-wrap">{cat[0].catatan}</p>
                                <p className="text-xs text-gray-500 mt-1">
                                  {waktu(cat[0].created_at)}{cat[0].dibuat_oleh_nama ? ` · ${cat[0].dibuat_oleh_nama}` : ''}
                                  {cat.length > 1 && (
                                    <button onClick={() => setRiwayat(riwayat === b.no_outlet ? null : b.no_outlet)} className="ml-2 text-blue-400 hover:underline">
                                      {riwayat === b.no_outlet ? 'tutup riwayat' : `riwayat (${cat.length - 1})`}
                                    </button>
                                  )}
                                </p>
                                {riwayat === b.no_outlet && cat.slice(1).map((c) => (
                                  <div key={c.id} className="mt-2 pl-2 border-l border-gray-700 text-gray-400">
                                    <p className="whitespace-pre-wrap">{c.catatan}</p>
                                    <p className="text-xs text-gray-500">{waktu(c.created_at)}{c.dibuat_oleh_nama ? ` · ${c.dibuat_oleh_nama}` : ''}</p>
                                  </div>
                                ))}
                              </>
                            ) : <p className="text-gray-500 italic">Belum ada catatan</p>}
                            <button onClick={() => setEdit({ outlet: b.no_outlet, teks: cat[0]?.catatan || '' })}
                              className="mt-1 text-xs text-blue-400 hover:underline">✏️ {cat[0] ? 'Ubah / tambah catatan' : 'Isi catatan'}</button>
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        {editBayar?.outlet === b.no_outlet ? (
                          <div className="flex flex-col items-end gap-1">
                            <input autoFocus inputMode="numeric" value={editBayar.teks}
                              onChange={(e) => setEditBayar({ outlet: b.no_outlet, teks: e.target.value })}
                              onKeyDown={(e) => { if (e.key === 'Enter') simpanBayar(); if (e.key === 'Escape') setEditBayar(null); }}
                              placeholder="kosong = otomatis"
                              className="w-36 bg-gray-800 border border-gray-600 rounded px-2 py-1 text-right" />
                            <div className="flex gap-2">
                              <button onClick={simpanBayar} disabled={menyimpan}
                                className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-3 py-1 rounded text-xs">{menyimpan ? '…' : 'Simpan'}</button>
                              <button onClick={() => setEditBayar(null)} className="bg-gray-700 hover:bg-gray-600 px-3 py-1 rounded text-xs">Batal</button>
                            </div>
                            <span className="text-[11px] text-gray-500">otomatis: {b.bayar > 0 ? angka(b.bayar) : '0'}</span>
                          </div>
                        ) : (
                          <div>
                            <span className={bayarDari(b) > 0 ? 'text-green-400 font-semibold' : 'text-gray-500 text-xs'}>
                              {bayarDari(b) > 0 ? angka(bayarDari(b)) : 'Tidak ada pembayaran'}
                            </span>
                            {manual[b.no_outlet] && (
                              <p className="text-[11px] text-amber-300 mt-1">
                                ✍️ manual{manual[b.no_outlet].dibuat_oleh_nama ? ` · ${manual[b.no_outlet].dibuat_oleh_nama}` : ''} · {waktu(manual[b.no_outlet].updated_at)}
                              </p>
                            )}
                            <button onClick={() => setEditBayar({ outlet: b.no_outlet, teks: manual[b.no_outlet] ? angka(manual[b.no_outlet].jumlah) : '' })}
                              className="block ml-auto mt-1 text-xs text-blue-400 hover:underline">✏️ {manual[b.no_outlet] ? 'Ubah' : 'Isi manual'}</button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {tampil.length === 0 && (
                  <tr><td colSpan={10} className="px-4 py-8 text-center text-gray-500">Tidak ada outlet LM.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function Kartu({ judul, nilai, sub }: { judul: string; nilai: string; sub?: string }) {
  return (
    <div className="bg-gray-900 border border-gray-800 rounded-lg p-3">
      <p className="text-xs text-gray-400">{judul}</p>
      <p className="text-lg font-bold mt-1">{nilai}</p>
      {sub && <p className="text-xs text-gray-500">{sub}</p>}
    </div>
  );
}
