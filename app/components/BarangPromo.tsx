'use client';

import { useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { diskonPromo, LABEL_PROMO, teksPenawaranPromo, type JenisPromo } from '@/lib/promo';

type OutletRingkas = { id: string; name: string; nio: string | null; cluster: string | null; me: string | null };

type BarangOutlet = {
  id: string;
  nomor_barang: string | null;
  nama_barang: string;
  golongan_barang: string | null;
  program: string | null;
  satuan: string | null;
  harga_jual_ragasi: number;
  stok: number;
  frekuensi: number;
  qty: number;
  sat: string | null;
  nilai: number;
  terakhir: string;
};

type HasilOutlet = {
  outlet: { id: string; nama: string; nio: string | null; cluster: string | null; me: string | null };
  periode: { mulai: string; akhir: string; faktur_zahir_terakhir: string | null };
  jumlah_promo: number;
  barang: BarangOutlet[];
};

type ProdukPromo = {
  id: string;
  nomor_barang: string | null;
  nama_barang: string;
  golongan_barang: string | null;
  program: string | null;
  satuan: string | null;
  harga_jual_ragasi: number;
  stok: number;
};

type OutletPembeli = {
  outlet_id: string | null;
  nio: string;
  nama: string;
  me: string | null;
  cluster: string | null;
  frekuensi: number;
  qty: number;
  sat: string | null;
  nilai: number;
  terakhir: string;
};

const KOLOM_PROMO: Record<JenisPromo, string> = { TP: 'program', FL: 'flash_sale', BF: 'barang_fokus' };
const rp = (n: number) => `Rp ${Math.round(n).toLocaleString('id-ID')}`;
const tgl = (s: string | null | undefined) =>
  s ? new Date(s + 'T00:00:00').toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }) : '-';

function pesanGalat(msg: string) {
  return /promo_outlet|promo_barang|flash_sale|Could not find the function|schema cache/i.test(msg)
    ? 'Fitur belum aktif di database: jalankan file database/barang-promo.sql di Supabase SQL Editor.'
    : msg;
}

function salin(teks: string, onSelesai: (pesan: string) => void) {
  navigator.clipboard.writeText(teks).then(
    () => onSelesai('✓ Penawaran disalin, tinggal tempel di WhatsApp'),
    () => onSelesai('Gagal menyalin teks')
  );
}

export default function BarangPromo() {
  const [jenis, setJenis] = useState<JenisPromo>('TP');
  const [mode, setMode] = useState<'outlet' | 'barang'>('outlet');
  const [info, setInfo] = useState<string | null>(null);

  // ---- Per outlet ----
  const [cariOutlet, setCariOutlet] = useState('');
  const [hasilCariOutlet, setHasilCariOutlet] = useState<OutletRingkas[]>([]);
  const [outletDipilih, setOutletDipilih] = useState<OutletRingkas | null>(null);
  const [hasilOutlet, setHasilOutlet] = useState<HasilOutlet | null>(null);
  const [dipilih, setDipilih] = useState<Set<string>>(new Set());
  const [memuatOutlet, setMemuatOutlet] = useState(false);
  const [galatOutlet, setGalatOutlet] = useState<string | null>(null);

  // ---- Per barang ----
  const [produk, setProduk] = useState<ProdukPromo[]>([]);
  const [memuatProduk, setMemuatProduk] = useState(false);
  const [cariProduk, setCariProduk] = useState('');
  const [produkDipilih, setProdukDipilih] = useState<ProdukPromo | null>(null);
  const [pembeli, setPembeli] = useState<OutletPembeli[]>([]);
  const [memuatPembeli, setMemuatPembeli] = useState(false);
  const [galatBarang, setGalatBarang] = useState<string | null>(null);
  const [filterMe, setFilterMe] = useState('');

  const tampilInfo = (pesan: string) => {
    setInfo(pesan);
    setTimeout(() => setInfo(null), 2500);
  };

  // Cari outlet (nama atau NIO)
  useEffect(() => {
    const q = cariOutlet.trim().replace(/[%_,()]/g, '');
    if (q.length < 2 || outletDipilih?.name === cariOutlet) return;
    const t = setTimeout(async () => {
      const { data } = await supabase
        .from('outlets')
        .select('id, name, nio, cluster, me')
        .or(`name.ilike.%${q}%,nio.ilike.${q}%`)
        .order('name')
        .limit(20);
      setHasilCariOutlet((data ?? []) as OutletRingkas[]);
    }, 300);
    return () => clearTimeout(t);
  }, [cariOutlet, outletDipilih]);

  // Muat barang promo yang pernah dibeli outlet terpilih
  useEffect(() => {
    if (!outletDipilih) return;
    let batal = false;
    (async () => {
      setMemuatOutlet(true);
      setGalatOutlet(null);
      const { data, error } = await supabase.rpc('promo_outlet', { p_outlet_id: outletDipilih.id, p_jenis: jenis });
      if (batal) return;
      setMemuatOutlet(false);
      if (error) {
        setHasilOutlet(null);
        setGalatOutlet(pesanGalat(error.message));
        return;
      }
      const hasil = data as HasilOutlet;
      setHasilOutlet(hasil);
      setDipilih(new Set(hasil.barang.map((b) => b.id)));
    })();
    return () => { batal = true; };
  }, [outletDipilih, jenis]);

  // Daftar barang promo (untuk mode per barang)
  useEffect(() => {
    if (mode !== 'barang') return;
    let batal = false;
    (async () => {
      setMemuatProduk(true);
      setGalatBarang(null);
      const { data, error } = await supabase
        .from('products')
        .select('id, nomor_barang, nama_barang, golongan_barang, program, satuan, harga_jual_ragasi, stok')
        .ilike(KOLOM_PROMO[jenis], jenis)
        .gt('harga_jual_ragasi', 0)
        .order('nama_barang')
        .limit(1000);
      if (batal) return;
      setMemuatProduk(false);
      if (error) {
        setProduk([]);
        setGalatBarang(pesanGalat(error.message));
        return;
      }
      setProduk((data ?? []) as ProdukPromo[]);
    })();
    return () => { batal = true; };
  }, [mode, jenis]);

  // Outlet yang pernah membeli barang promo terpilih
  useEffect(() => {
    if (!produkDipilih) return;
    let batal = false;
    (async () => {
      setMemuatPembeli(true);
      setGalatBarang(null);
      const { data, error } = await supabase.rpc('promo_barang', { p_product_id: produkDipilih.id });
      if (batal) return;
      setMemuatPembeli(false);
      if (error) {
        setPembeli([]);
        setGalatBarang(pesanGalat(error.message));
        return;
      }
      setPembeli(((data as { outlet: OutletPembeli[] }).outlet) ?? []);
    })();
    return () => { batal = true; };
  }, [produkDipilih]);

  const gantiJenis = (j: JenisPromo) => {
    setJenis(j);
    setProdukDipilih(null);
    setPembeli([]);
    setCariProduk('');
    setFilterMe('');
  };

  const pilihOutlet = (o: OutletRingkas) => {
    setOutletDipilih(o);
    setCariOutlet(o.name);
    setHasilCariOutlet([]);
  };

  const produkTersaring = useMemo(() => {
    const kata = cariProduk.toLowerCase().split(/\s+/).filter(Boolean);
    return produk.filter((p) => kata.every((k) => `${p.nama_barang} ${p.nomor_barang ?? ''}`.toLowerCase().includes(k)));
  }, [produk, cariProduk]);

  const daftarMe = useMemo(() => [...new Set(pembeli.map((o) => o.me).filter((x): x is string => !!x))].sort(), [pembeli]);
  const pembeliTersaring = filterMe ? pembeli.filter((o) => o.me === filterMe) : pembeli;

  const hargaBarang = (b: { golongan_barang: string | null; program: string | null; harga_jual_ragasi: number }, cluster: string | null) => {
    const diskon = diskonPromo(jenis, cluster, b.golongan_barang, b.program);
    return { diskon, net: b.harga_jual_ragasi * (1 - diskon / 100) };
  };

  const copyOutlet = () => {
    if (!hasilOutlet) return;
    const barang = hasilOutlet.barang.filter((b) => dipilih.has(b.id)).map((b) => ({
      nama: b.nama_barang,
      hjr: b.harga_jual_ragasi,
      diskon: hargaBarang(b, hasilOutlet.outlet.cluster).diskon,
      satuan: b.satuan,
    }));
    if (barang.length === 0) return;
    salin(teksPenawaranPromo(jenis, hasilOutlet.outlet.nama, barang), tampilInfo);
  };

  const copyPembeli = (o: OutletPembeli) => {
    if (!produkDipilih) return;
    salin(teksPenawaranPromo(jenis, o.nama, [{
      nama: produkDipilih.nama_barang,
      hjr: produkDipilih.harga_jual_ragasi,
      diskon: hargaBarang(produkDipilih, o.cluster).diskon,
      satuan: produkDipilih.satuan,
    }]), tampilInfo);
  };

  const bukaOutlet = (o: OutletPembeli) => {
    if (!o.outlet_id) return;
    setMode('outlet');
    pilihOutlet({ id: o.outlet_id, name: o.nama, nio: o.nio, cluster: o.cluster, me: o.me });
  };

  const tombolSub = (aktif: boolean) =>
    `min-h-11 px-4 rounded-lg text-sm font-semibold transition-colors ${aktif ? 'bg-blue-600 text-white' : 'bg-white border border-gray-300 text-gray-700 hover:bg-gray-100'}`;

  return (
    <div className="space-y-4 text-gray-900">
      <div>
        <h2 className="text-xl font-bold text-gray-800">🏷️ Barang Promo</h2>
        <p className="text-sm text-gray-600">
          Penawaran barang promo berdasarkan historis pembelian outlet 6 bulan terakhir. Harga TP &amp; FL: F1 25% · F2 22,5% · F3 20% · F4 15% (CG/ED tetap); BF: sesuai cluster outlet.
        </p>
      </div>

      {/* Sub menu TP / FL / BF */}
      <div className="grid grid-cols-3 gap-2 sm:flex">
        {(['TP', 'FL', 'BF'] as JenisPromo[]).map((j) => (
          <button key={j} type="button" onClick={() => gantiJenis(j)} className={tombolSub(jenis === j)}>
            {LABEL_PROMO[j]}
          </button>
        ))}
      </div>

      <div className="flex gap-2 border-b border-gray-300">
        {([['outlet', '🏪 Per Outlet'], ['barang', '💊 Per Barang']] as const).map(([k, label]) => (
          <button key={k} type="button" onClick={() => setMode(k)}
            className={`min-h-11 px-4 -mb-px border-b-2 text-sm font-semibold ${mode === k ? 'border-blue-600 text-blue-700' : 'border-transparent text-gray-600 hover:text-gray-900'}`}>
            {label}
          </button>
        ))}
      </div>

      {info && <div className="rounded-lg bg-green-100 border border-green-300 px-3 py-2 text-sm text-green-800" role="status">{info}</div>}

      {/* ================= PER OUTLET ================= */}
      {mode === 'outlet' && (
        <div className="space-y-3">
          <div>
            <label htmlFor="promo-outlet" className="block text-sm font-semibold mb-1">Outlet</label>
            <input
              id="promo-outlet"
              type="search"
              value={cariOutlet}
              onChange={(e) => { setCariOutlet(e.target.value); if (outletDipilih) { setOutletDipilih(null); setHasilOutlet(null); } }}
              placeholder="Ketik nama outlet atau NIO..."
              className="w-full min-h-11 border border-gray-300 rounded-lg px-3 text-base bg-white"
            />
            {!outletDipilih && hasilCariOutlet.length > 0 && cariOutlet.trim().length >= 2 && (
              <div className="mt-1 max-h-64 overflow-y-auto rounded-lg border border-gray-300 bg-white divide-y">
                {hasilCariOutlet.map((o) => (
                  <button key={o.id} type="button" onClick={() => pilihOutlet(o)} className="block w-full text-left px-3 py-2 hover:bg-blue-50">
                    <span className="block text-sm font-semibold">{o.name}</span>
                    <span className="block text-xs text-gray-500">NIO {o.nio || '-'} · {o.me || '-'} · Cluster {o.cluster || '-'}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {memuatOutlet && <div className="text-sm text-gray-500">Memuat historis pembelian...</div>}
          {galatOutlet && <div className="rounded-lg bg-red-50 border border-red-300 px-3 py-2 text-sm text-red-800">{galatOutlet}</div>}

          {hasilOutlet && !memuatOutlet && (
            <div className="rounded-xl border border-gray-300 bg-white overflow-hidden">
              <div className="px-3 py-3 bg-gray-50 border-b border-gray-200">
                <div className="font-bold">{hasilOutlet.outlet.nama}</div>
                <div className="text-sm text-gray-600">
                  NIO {hasilOutlet.outlet.nio || '-'} · {hasilOutlet.outlet.me || '-'} · Cluster {hasilOutlet.outlet.cluster || '-'}
                </div>
                <div className="text-xs text-gray-500 mt-1">
                  {hasilOutlet.barang.length} dari {hasilOutlet.jumlah_promo} barang {jenis} (stok ready) pernah dibeli
                  {' '}· historis {tgl(hasilOutlet.periode.mulai)} – {tgl(hasilOutlet.periode.akhir)}
                  {hasilOutlet.periode.faktur_zahir_terakhir && ` · data Zahir s/d ${tgl(hasilOutlet.periode.faktur_zahir_terakhir)}`}
                </div>
                {hasilOutlet.barang.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button type="button" onClick={copyOutlet} disabled={dipilih.size === 0}
                      className="min-h-11 px-4 rounded-lg bg-green-700 text-white text-sm font-semibold hover:bg-green-800 disabled:opacity-50">
                      📋 Copy penawaran ({dipilih.size} barang)
                    </button>
                    <button type="button"
                      onClick={() => setDipilih(dipilih.size === hasilOutlet.barang.length ? new Set() : new Set(hasilOutlet.barang.map((b) => b.id)))}
                      className="min-h-11 px-3 rounded-lg border border-gray-300 bg-white text-sm text-gray-700 hover:bg-gray-100">
                      {dipilih.size === hasilOutlet.barang.length ? 'Kosongkan pilihan' : 'Pilih semua'}
                    </button>
                  </div>
                )}
              </div>
              {hasilOutlet.barang.length === 0 ? (
                <div className="px-3 py-4 text-sm text-gray-600">
                  Outlet ini belum pernah membeli barang {jenis} yang sedang stok ready dalam 6 bulan terakhir.
                  {jenis === 'FL' && hasilOutlet.jumlah_promo === 0 && ' Belum ada barang berkode FL — upload Data Barang dengan kolom FL.'}
                </div>
              ) : (
                <ul className="divide-y divide-gray-200">
                  {hasilOutlet.barang.map((b) => {
                    const { diskon, net } = hargaBarang(b, hasilOutlet.outlet.cluster);
                    const aktif = dipilih.has(b.id);
                    return (
                      <li key={b.id}>
                        <label className={`flex gap-3 px-3 py-2.5 cursor-pointer ${aktif ? '' : 'opacity-60'}`}>
                          <input type="checkbox" checked={aktif} className="mt-1 w-5 h-5 shrink-0"
                            onChange={() => setDipilih((prev) => { const s = new Set(prev); if (s.has(b.id)) s.delete(b.id); else s.add(b.id); return s; })} />
                          <span className="flex-1 min-w-0">
                            <span className="block text-sm font-semibold break-words">{b.nama_barang}</span>
                            <span className="block text-xs text-gray-600">
                              {b.frekuensi}× beli · terakhir {tgl(b.terakhir)} · {Number(b.qty).toLocaleString('id-ID')} {b.sat || ''} · {rp(b.nilai)}
                            </span>
                            <span className="block text-xs text-gray-500">NB {b.nomor_barang || '-'} · Gol {b.golongan_barang || '-'} · stok {Number(b.stok).toLocaleString('id-ID')}</span>
                          </span>
                          <span className="text-right shrink-0">
                            <span className="block text-sm font-bold text-green-800">{rp(net)}{b.satuan ? `/${b.satuan}` : ''}</span>
                            {diskon > 0 && <span className="block text-xs text-gray-500"><s>{rp(b.harga_jual_ragasi)}</s> −{diskon.toLocaleString('id-ID')}%</span>}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </div>
      )}

      {/* ================= PER BARANG ================= */}
      {mode === 'barang' && (
        <div className="space-y-3">
          {galatBarang && <div className="rounded-lg bg-red-50 border border-red-300 px-3 py-2 text-sm text-red-800">{galatBarang}</div>}

          {!produkDipilih ? (
            <>
              <input
                type="search"
                value={cariProduk}
                onChange={(e) => setCariProduk(e.target.value)}
                placeholder={`Cari barang ${jenis}...`}
                aria-label={`Cari barang ${jenis}`}
                className="w-full min-h-11 border border-gray-300 rounded-lg px-3 text-base bg-white"
              />
              {memuatProduk ? (
                <div className="text-sm text-gray-500">Memuat barang {jenis}...</div>
              ) : produk.length === 0 && !galatBarang ? (
                <div className="text-sm text-gray-600">
                  Belum ada barang berkode {jenis} di Data Barang.{jenis === 'FL' && ' Upload Data Barang dengan kolom FL.'}
                </div>
              ) : (
                <>
                  <div className="text-xs text-gray-500">{produkTersaring.length} barang {jenis} · pilih untuk melihat outlet yang pernah membeli</div>
                  <ul className="rounded-xl border border-gray-300 bg-white divide-y divide-gray-200 max-h-[60vh] overflow-y-auto">
                    {produkTersaring.map((p) => {
                      const harga = hargaBarang(p, null);
                      return (
                        <li key={p.id}>
                          <button type="button" onClick={() => setProdukDipilih(p)} className="w-full text-left px-3 py-2.5 hover:bg-blue-50 flex justify-between gap-3">
                            <span className="min-w-0">
                              <span className="block text-sm font-semibold break-words">{p.nama_barang}</span>
                              <span className={`block text-xs ${p.stok > 0 ? 'text-gray-500' : 'text-red-700 font-semibold'}`}>
                                NB {p.nomor_barang || '-'} · Gol {p.golongan_barang || '-'} · {p.stok > 0 ? `stok ${p.stok.toLocaleString('id-ID')}` : 'stok kosong'}
                              </span>
                            </span>
                            <span className="text-right text-sm shrink-0">
                              {jenis === 'BF'
                                ? <span className="text-gray-700">{rp(p.harga_jual_ragasi)}</span>
                                : <span className="font-semibold text-green-800">{rp(harga.net)}</span>}
                              {p.satuan && <span className="text-xs text-gray-500">/{p.satuan}</span>}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </>
          ) : (
            <div className="rounded-xl border border-gray-300 bg-white overflow-hidden">
              <div className="px-3 py-3 bg-gray-50 border-b border-gray-200 space-y-2">
                <button type="button" onClick={() => { setProdukDipilih(null); setPembeli([]); setFilterMe(''); }}
                  className="min-h-10 px-3 rounded-lg border border-gray-300 bg-white text-sm text-gray-700 hover:bg-gray-100">← Daftar barang {jenis}</button>
                <div>
                  <div className="font-bold break-words">{produkDipilih.nama_barang}</div>
                  <div className="text-sm text-gray-600">
                    NB {produkDipilih.nomor_barang || '-'} · stok {produkDipilih.stok.toLocaleString('id-ID')} · HJR {rp(produkDipilih.harga_jual_ragasi)}{produkDipilih.satuan ? `/${produkDipilih.satuan}` : ''}
                  </div>
                </div>
                {daftarMe.length > 1 && (
                  <select value={filterMe} onChange={(e) => setFilterMe(e.target.value)} aria-label="Filter ME"
                    className="min-h-10 border border-gray-300 rounded-lg px-2 text-sm bg-white">
                    <option value="">Semua ME</option>
                    {daftarMe.map((m) => <option key={m} value={m}>{m}</option>)}
                  </select>
                )}
              </div>
              {memuatPembeli ? (
                <div className="px-3 py-4 text-sm text-gray-500">Memuat outlet pembeli...</div>
              ) : pembeliTersaring.length === 0 ? (
                <div className="px-3 py-4 text-sm text-gray-600">Belum ada outlet yang membeli barang ini dalam 6 bulan terakhir.</div>
              ) : (
                <>
                  <div className="px-3 py-2 text-xs text-gray-500 border-b border-gray-200">{pembeliTersaring.length} outlet · urut nilai pembelian terbesar</div>
                  <ul className="divide-y divide-gray-200">
                    {pembeliTersaring.map((o) => {
                      const { net } = hargaBarang(produkDipilih, o.cluster);
                      return (
                        <li key={o.nio} className="px-3 py-2.5">
                          <div className="flex justify-between gap-3">
                            <div className="min-w-0">
                              <div className="text-sm font-semibold break-words">{o.nama}</div>
                              <div className="text-xs text-gray-600">
                                NIO {o.nio} · {o.me || '-'} · Cluster {o.cluster || '-'}
                              </div>
                              <div className="text-xs text-gray-500">
                                {o.frekuensi}× beli · terakhir {tgl(o.terakhir)} · {Number(o.qty).toLocaleString('id-ID')} {o.sat || ''} · {rp(o.nilai)}
                              </div>
                            </div>
                            <div className="text-right text-sm font-semibold text-green-800 shrink-0">
                              {rp(net)}{produkDipilih.satuan ? `/${produkDipilih.satuan}` : ''}
                            </div>
                          </div>
                          <div className="mt-2 flex flex-wrap gap-2">
                            <button type="button" onClick={() => copyPembeli(o)}
                              className="min-h-10 px-3 rounded-lg bg-green-700 text-white text-sm font-semibold hover:bg-green-800">📋 Copy</button>
                            {o.outlet_id && (
                              <button type="button" onClick={() => bukaOutlet(o)}
                                className="min-h-10 px-3 rounded-lg border border-gray-300 bg-white text-sm text-gray-700 hover:bg-gray-100">Semua promo {jenis} outlet ini →</button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
