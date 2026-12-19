'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import RbkInputBulk from '@/app/components/RbkInputBulk';
import { simpanAlias } from '@/lib/cocok-barang';
import { muatDaftarRbk } from '@/lib/jaringan';
import { computeDiscountRate } from '@/lib/cluster-discount';

// Satu permintaan barang kosong (hasil fungsi rbk_daftar)
type RbkRow = {
  id: string;
  created_at: string;
  outlet_id: string | null;
  outlet_nio: string | null;
  outlet_name: string | null;
  me_outlet: string | null;
  marketing_name: string | null;
  product_id: string | null;
  nomor_barang: string | null;
  nama_barang: string | null;
  input_name: string | null;
  input_line: string | null;
  qty_input: number | null;
  satuan_input: string | null;
  qty_dasar: number | null;
  satuan_dasar: string | null;
  match_status: 'teridentifikasi' | 'nsku' | 'belum_teridentifikasi' | null;
  status: 'menunggu' | 'ditawarkan' | 'berhasil' | 'tidak_jadi' | 'ditutup';
  status_updated_at: string | null;
  order_id: string | null;
  stok_sekarang: number | null;
  satuan_barang: string | null;
  qty_alokasi: number | null;
  nsku_id?: string | null;
  nsku_nama?: string | null;
  ketersediaan: 'ready' | 'stok_kurang' | 'kosong' | null;
};

type Riwayat = { created_at: string; old_status: string | null; new_status: string; note: string | null; user_name: string | null };
type ProdukCari = { id: string; nama_barang: string; nomor_barang: string | null; stok: number | null; satuan: string | null };

type View = 'followup' | 'semua' | 'nsku';
type Periode = '7' | '14' | '30' | '60' | 'custom';

const STATUS_LABEL: Record<RbkRow['status'], string> = {
  menunggu: 'Menunggu',
  ditawarkan: 'Sudah ditawarkan',
  berhasil: 'Berhasil order',
  tidak_jadi: 'Tidak jadi order',
  ditutup: 'Ditutup',
};

const isOpen = (r: RbkRow) => r.status === 'menunggu' || r.status === 'ditawarkan';

/** Label status yang dilihat pengguna (gabungan status follow-up + ketersediaan stok) */
function statusTampil(r: RbkRow): { label: string; cls: string } {
  if (r.status === 'berhasil') return { label: '✅ Berhasil order', cls: 'bg-green-100 text-green-800' };
  if (r.status === 'tidak_jadi') return { label: '✖ Tidak jadi order', cls: 'bg-gray-200 text-gray-700' };
  if (r.status === 'ditutup') return { label: 'Ditutup', cls: 'bg-gray-100 text-gray-500' };
  if (r.match_status === 'nsku') return { label: '🆕 NSKU – menunggu pengadaan', cls: 'bg-purple-100 text-purple-700' };
  if (r.match_status !== 'teridentifikasi') return { label: 'Belum teridentifikasi', cls: 'bg-red-100 text-red-700' };
  const prefix = r.status === 'ditawarkan' ? 'Sudah ditawarkan · ' : '';
  if (r.ketersediaan === 'ready') {
    return r.status === 'ditawarkan'
      ? { label: `${prefix}stok ready`, cls: 'bg-blue-100 text-blue-800' }
      : { label: '🔔 Ready – belum follow-up', cls: 'bg-green-100 text-green-800 font-semibold' };
  }
  if (r.ketersediaan === 'stok_kurang') return { label: `${prefix}Menunggu stok (stok belum cukup)`, cls: 'bg-yellow-100 text-yellow-800' };
  return { label: `${prefix}Menunggu stok`, cls: 'bg-orange-100 text-orange-800' };
}

function fmtTgl(s: string | null) {
  if (!s) return '-';
  return new Date(s).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', timeZone: 'Asia/Jakarta' });
}
function fmtWaktu(s: string) {
  return new Date(s).toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' });
}
function fmtQty(r: RbkRow) {
  const q = `${Number(r.qty_input ?? 0).toLocaleString('id-ID')} ${r.satuan_input || ''}`.trim();
  if (r.qty_dasar != null && r.satuan_dasar && (r.satuan_input || '').toLowerCase() !== r.satuan_dasar.toLowerCase()) {
    return `${q} (= ${Number(r.qty_dasar).toLocaleString('id-ID')} ${r.satuan_dasar})`;
  }
  return q;
}
const namaBarang = (r: RbkRow) => r.nama_barang || r.nsku_nama || r.input_name || '-';
const tglInput = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
const tglMundur = (hari: number) => {
  const d = new Date();
  d.setDate(d.getDate() - hari);
  return tglInput(d);
};
const tglLabel = (s: string) =>
  s ? new Date(`${s}T00:00:00`).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }) : '-';

export default function RekapBarangKosong() {
  const [view, setView] = useState<View>('followup');
  const [periode, setPeriode] = useState<Periode>('30');
  const [dari, setDari] = useState(() => tglMundur(29));
  const [sampai, setSampai] = useState(() => tglInput(new Date()));
  const [rows, setRows] = useState<RbkRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [bukaBulk, setBukaBulk] = useState(false);

  // Filter
  const [cari, setCari] = useState('');
  const [fMe, setFMe] = useState('');
  const [fStatus, setFStatus] = useState('');
  const [fJenis, setFJenis] = useState('');

  // Riwayat & koreksi
  const [openRiwayat, setOpenRiwayat] = useState<string | null>(null);
  const [riwayat, setRiwayat] = useState<Riwayat[]>([]);
  const [koreksiId, setKoreksiId] = useState<string | null>(null);
  const [koreksiCari, setKoreksiCari] = useState('');
  const [koreksiHasil, setKoreksiHasil] = useState<ProdukCari[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    if (dari && sampai && dari > sampai) {
      setError('Tanggal "Dari" tidak boleh setelah tanggal "Sampai"');
      setRows([]);
      setLoading(false);
      return;
    }
    const { rows: hasil, error } = await muatDaftarRbk<RbkRow>(dari || null, sampai || null);
    setError(error);
    setRows(hasil);
    setLoading(false);
  }, [dari, sampai]);

  function pilihPeriode(p: Periode) {
    setPeriode(p);
    if (p !== 'custom') {
      setDari(tglMundur(Number(p) - 1));
      setSampai(tglInput(new Date()));
    }
  }

  useEffect(() => {
    load();
  }, [load]);

  // Halaman dibiarkan terbuka sampai ganti hari → "Sampai" ikut maju, supaya permintaan hari ini tampil
  useEffect(() => {
    const cek = () => {
      if (document.visibilityState !== 'visible' || periode === 'custom') return;
      const hariIni = tglInput(new Date());
      if (hariIni === sampai) return;
      setDari(tglMundur(Number(periode) - 1));
      setSampai(hariIni);
    };
    document.addEventListener('visibilitychange', cek);
    return () => document.removeEventListener('visibilitychange', cek);
  }, [periode, sampai]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 3500);
    return () => clearTimeout(t);
  }, [notice]);

  // Pencarian barang untuk koreksi
  useEffect(() => {
    if (!koreksiId || koreksiCari.trim().length < 2) {
      setKoreksiHasil([]);
      return;
    }
    const t = setTimeout(async () => {
      // Tiap kata dicari terpisah, jadi urutan kata & tanda baca tidak harus persis
      const kata = koreksiCari.toLowerCase().replace(/(\d)\s*(?:mg|ml|gr?|cc)\b/g, '$1')
        .replace(/\b(?:syr|syrup|sirup)\b/g, 'sy').split(/[^a-z0-9.]+/).filter(Boolean);
      const cariKata = async (daftar: string[]) => {
        let q = supabase.from('products').select('id,nama_barang,nomor_barang,stok,satuan');
        if (daftar.length === 1 && /^\d{5,}$/.test(daftar[0])) q = q.ilike('nomor_barang', `${daftar[0]}%`);
        else for (const k of daftar) q = q.ilike('nama_barang', `%${k}%`);
        const { data } = await q.order('stok', { ascending: false }).limit(15);
        return (data ?? []) as ProdukCari[];
      };
      if (kata.length === 0) return;
      let hasil = await cariKata(kata);
      // Tidak ada yang cocok (mis. salah ketik) → cari dengan awal nama merek saja
      const merek = kata.find((k) => /^[a-z]{3,}/.test(k));
      if (hasil.length === 0 && merek) hasil = await cariKata([merek.slice(0, 5)]);
      setKoreksiHasil(hasil);
    }, 300);
    return () => clearTimeout(t);
  }, [koreksiCari, koreksiId]);

  const meOptions = useMemo(
    () => Array.from(new Set(rows.map((r) => r.me_outlet).filter(Boolean) as string[])).sort(),
    [rows]
  );

  // Filter dasar (semua tampilan): ME + pencarian
  const base = useMemo(() => {
    const q = cari.trim().toLowerCase();
    return rows.filter((r) => {
      if (fMe && r.me_outlet !== fMe) return false;
      if (q) {
        const hay = `${r.outlet_name} ${r.outlet_nio} ${r.nama_barang} ${r.input_name} ${r.nomor_barang} ${r.marketing_name}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rows, cari, fMe]);

  // Tampilan "Semua": ditambah filter status & jenis
  const filtered = useMemo(() => {
    if (view !== 'semua') return base;
    return base.filter((r) => {
      if (fJenis === 'nb' && r.match_status !== 'teridentifikasi') return false;
      if (fJenis === 'nsku' && r.match_status !== 'nsku') return false;
      if (fJenis === 'belum' && r.match_status !== 'belum_teridentifikasi') return false;
      if (fStatus === 'ready' && !(isOpen(r) && r.ketersediaan === 'ready')) return false;
      if (fStatus === 'kosong' && !(isOpen(r) && (r.ketersediaan === 'kosong' || r.ketersediaan === 'stok_kurang'))) return false;
      if (fStatus && !['ready', 'kosong'].includes(fStatus) && r.status !== fStatus) return false;
      return true;
    });
  }, [base, view, fStatus, fJenis]);

  const ringkasan = useMemo(() => {
    const open = filtered.filter(isOpen);
    return {
      total: filtered.length,
      sku: new Set(filtered.map((r) => r.nomor_barang || `?${(r.input_name || '').toLowerCase()}`)).size,
      outlet: new Set(filtered.map((r) => r.outlet_nio || r.outlet_name)).size,
      ready: open.filter((r) => r.ketersediaan === 'ready').length,
      kosong: open.filter((r) => r.ketersediaan === 'kosong' || r.ketersediaan === 'stok_kurang').length,
      belumFollowUp: open.filter((r) => r.status === 'menunggu' && r.ketersediaan === 'ready').length,
    };
  }, [filtered]);

  // Follow-up: barang yang punya minimal satu permintaan terbuka berstatus ready
  const followUp = useMemo(() => {
    const groups = new Map<string, RbkRow[]>();
    for (const r of filtered) {
      if (!isOpen(r) || r.match_status !== 'teridentifikasi' || !r.nomor_barang) continue;
      const g = groups.get(r.nomor_barang) ?? [];
      g.push(r);
      groups.set(r.nomor_barang, g);
    }
    return Array.from(groups.values())
      .filter((g) => g.some((r) => r.ketersediaan === 'ready'))
      .map((g) => {
        const sorted = [...g].sort((a, b) => a.created_at.localeCompare(b.created_at));
        const diminta = sorted.reduce((s, r) => s + Number(r.qty_alokasi ?? r.qty_input ?? 0), 0);
        return { nb: sorted[0].nomor_barang!, rows: sorted, diminta };
      })
      .sort((a, b) => b.rows.filter((r) => r.status === 'menunggu' && r.ketersediaan === 'ready').length -
        a.rows.filter((r) => r.status === 'menunggu' && r.ketersediaan === 'ready').length);
  }, [filtered]);

  // Salin per outlet: barang yang sudah ready untuk tiap outlet (dari daftar follow-up yang tersaring)
  const readyPerOutlet = useMemo(() => {
    const map = new Map<string, { nama: string; nio: string | null; items: Map<string, RbkRow> }>();
    for (const g of followUp) {
      for (const r of g.rows) {
        if (r.ketersediaan !== 'ready') continue;
        const key = r.outlet_nio || r.outlet_name || '-';
        const o = map.get(key) ?? { nama: r.outlet_name || '-', nio: r.outlet_nio, items: new Map() };
        if (!o.items.has(g.nb)) o.items.set(g.nb, r);
        map.set(key, o);
      }
    }
    return Array.from(map.values())
      .map((o) => ({ ...o, items: Array.from(o.items.values()).sort((a, b) => namaBarang(a).localeCompare(namaBarang(b))) }))
      .sort((a, b) => a.nama.localeCompare(b.nama));
  }, [followUp]);

  // Harga sesuai cluster outlet: HJR + data diskon barang dari Data Barang, cluster dari Data Outlet
  type InfoHarga = { hjr: number | null; satuan: string | null; gol: string | null; pro: string | null; isiBox: number | null };
  const [hargaMap, setHargaMap] = useState<Record<string, InfoHarga>>({});
  const [clusterMap, setClusterMap] = useState<Record<string, string | null>>({});
  useEffect(() => {
    const ids = Array.from(new Set(readyPerOutlet.flatMap((o) => o.items.map((r) => r.product_id)).filter(Boolean) as string[]))
      .filter((id) => !(id in hargaMap));
    if (ids.length === 0) return;
    (async () => {
      const baru: Record<string, InfoHarga> = {};
      for (const id of ids) baru[id] = { hjr: null, satuan: null, gol: null, pro: null, isiBox: null };
      for (let i = 0; i < ids.length; i += 200) {
        const { data } = await supabase.from('products')
          .select('id,harga_jual_ragasi,satuan,golongan_barang,program,isi_box').in('id', ids.slice(i, i + 200));
        for (const p of data ?? []) baru[p.id] = {
          hjr: p.harga_jual_ragasi != null ? Number(p.harga_jual_ragasi) : null,
          satuan: p.satuan, gol: p.golongan_barang, pro: p.program,
          isiBox: p.isi_box != null ? Number(p.isi_box) : null,
        };
      }
      setHargaMap((prev) => ({ ...prev, ...baru }));
    })();
  }, [readyPerOutlet, hargaMap]);
  useEffect(() => {
    const ids = Array.from(new Set(readyPerOutlet.flatMap((o) => o.items.map((r) => r.outlet_id)).filter(Boolean) as string[]))
      .filter((id) => !(id in clusterMap));
    if (ids.length === 0) return;
    (async () => {
      const baru: Record<string, string | null> = {};
      for (const id of ids) baru[id] = null;
      for (let i = 0; i < ids.length; i += 200) {
        const { data } = await supabase.from('outlets').select('id,cluster').in('id', ids.slice(i, i + 200));
        for (const o of data ?? []) baru[o.id] = o.cluster ?? null;
      }
      setClusterMap((prev) => ({ ...prev, ...baru }));
    })();
  }, [readyPerOutlet, clusterMap]);

  /** Harga per satuan kecil setelah diskon cluster outlet (rumus sama dengan Sales Order), untuk qty yang diminta */
  function teksHarga(r: RbkRow) {
    const h = r.product_id ? hargaMap[r.product_id] : undefined;
    if (!h || !h.hjr) return '';
    const cluster = r.outlet_id ? clusterMap[r.outlet_id] ?? null : null;
    const qty = Math.max(1, Number(r.qty_dasar ?? r.qty_input ?? 1));
    const diskon = computeDiscountRate(cluster, h.gol, h.pro, h.hjr * qty, { qty, isiBox: h.isiBox, satuan: h.satuan });
    const net = Math.round(h.hjr * (1 - diskon / 100));
    return ` — Rp ${net.toLocaleString('id-ID')}${h.satuan ? `/${h.satuan}` : ''}`;
  }

  function salinOutlet(o: (typeof readyPerOutlet)[number]) {
    const lines = o.items.map((r, i) => `${i + 1}. ${namaBarang(r)}${teksHarga(r)}`);
    const text = `Halo ${o.nama} 🙏\nBarang yang sebelumnya kosong, sekarang sudah *READY*:\n${lines.join('\n')}\n\nSilakan dipesan kembali ya. Terima kasih 🙏`;
    navigator.clipboard.writeText(text).then(
      () => setNotice(`Daftar barang ready untuk ${o.nama} disalin`),
      () => setNotice('Gagal menyalin')
    );
  }

  // Salin per outlet (tampilan Semua): permintaan terbuka yang stoknya masih kosong / belum cukup.
  // Barang yang sama diminta berkali-kali → satu baris, dari permintaan terbaru.
  const kosongPerOutlet = useMemo(() => {
    const map = new Map<string, { nama: string; nio: string | null; items: Map<string, RbkRow> }>();
    if (view !== 'semua') return [];
    for (const r of filtered) {
      if (!isOpen(r) || r.ketersediaan === 'ready') continue;
      const key = r.outlet_nio || r.outlet_name || '-';
      const o = map.get(key) ?? { nama: r.outlet_name || '-', nio: r.outlet_nio, items: new Map() };
      const kb = r.nomor_barang || namaBarang(r).trim().toLowerCase();
      const lama = o.items.get(kb);
      if (!lama || r.created_at > lama.created_at) o.items.set(kb, r);
      map.set(key, o);
    }
    return Array.from(map.values())
      .map((o) => ({ ...o, items: Array.from(o.items.values()).sort((a, b) => namaBarang(a).localeCompare(namaBarang(b))) }))
      .sort((a, b) => a.nama.localeCompare(b.nama));
  }, [filtered, view]);

  /** Jumlah yang diminta; stok yang ada tapi belum cukup ditandai "stok terbatas" */
  function teksKosong(r: RbkRow) {
    const qty = r.qty_input ? ` — ${Number(r.qty_input).toLocaleString('id-ID')} ${r.satuan_input || ''}`.trimEnd() : '';
    return `${qty}${r.ketersediaan === 'stok_kurang' ? ' (stok terbatas)' : ''}`;
  }

  function salinKosong(o: (typeof kosongPerOutlet)[number]) {
    const lines = o.items.map((r, i) => `${i + 1}. ${namaBarang(r)}${teksKosong(r)}`);
    const text = `Halo ${o.nama} 🙏\nMohon maaf, barang pesanan berikut saat ini masih *KOSONG*:\n${lines.join('\n')}\n\nAkan kami kabari kembali begitu stok tersedia. Terima kasih 🙏`;
    navigator.clipboard.writeText(text).then(
      () => setNotice(`Daftar barang kosong untuk ${o.nama} disalin`),
      () => setNotice('Gagal menyalin')
    );
  }

  // Usulan pengadaan NSKU: dikelompokkan per NSKU tetap (semua status dalam periode),
  // termasuk permintaan yang NSKU-nya sudah dihubungkan ke NB.
  const nskuGroups = useMemo(() => {
    const groups = new Map<string, RbkRow[]>();
    for (const r of filtered) {
      if (!r.nsku_id && r.match_status !== 'nsku') continue;
      const key = r.nsku_id || 'nama:' + (r.input_name || '').trim().toLowerCase().replace(/\s+/g, ' ');
      const g = groups.get(key) ?? [];
      g.push(r);
      groups.set(key, g);
    }
    return Array.from(groups.values())
      .map((g) => {
        const satuan = new Map<string, number>();
        for (const r of g) {
          const s = (r.satuan_input || 'unit').toLowerCase();
          satuan.set(s, (satuan.get(s) ?? 0) + Number(r.qty_input ?? 0));
        }
        const nb = g.find((r) => r.nomor_barang);
        return {
          nskuId: g[0].nsku_id ?? null,
          nama: g[0].nsku_nama || (g[0].input_name || '-').toUpperCase(),
          nb: nb ? `${nb.nama_barang} (NB ${nb.nomor_barang})` : null,
          terbuka: g.filter(isOpen).length,
          outletList: Array.from(new Set(g.map((r) => r.outlet_name || '-'))),
          outlet: new Set(g.map((r) => r.outlet_nio || r.outlet_name)).size,
          permintaan: g.length,
          totalQty: Array.from(satuan.entries()).map(([s, q]) => `${q.toLocaleString('id-ID')} ${s}`).join(' + '),
          terakhir: g.reduce((m, r) => (r.created_at > m ? r.created_at : m), g[0].created_at),
          rows: g,
        };
      })
      .sort((a, b) => b.outlet - a.outlet || b.permintaan - a.permintaan);
  }, [filtered]);

  async function ubahStatus(r: RbkRow, status: RbkRow['status']) {
    let note: string | null = null;
    if (status === 'tidak_jadi') {
      const n = window.prompt(`Alasan outlet ${r.outlet_name} tidak jadi order ${namaBarang(r)}? (boleh dikosongkan)`, '');
      if (n === null) return;
      note = n;
    }
    setBusyId(r.id);
    const { error } = await supabase.rpc('rbk_ubah_status', { p_id: r.id, p_status: status, p_note: note });
    setBusyId(null);
    if (error) {
      setNotice(`Gagal: ${error.message}`);
      return;
    }
    setRows((prev) => prev.map((x) => (x.id === r.id ? { ...x, status, status_updated_at: new Date().toISOString() } : x)));
    if (openRiwayat === r.id) bukaRiwayat(r.id, true);
    setNotice(`${r.outlet_name}: ${STATUS_LABEL[status]}`);
  }

  async function bukaRiwayat(id: string, paksa = false) {
    if (openRiwayat === id && !paksa) {
      setOpenRiwayat(null);
      return;
    }
    setOpenRiwayat(id);
    setRiwayat([]);
    const { data } = await supabase.rpc('rbk_riwayat', { p_id: id });
    setRiwayat((data ?? []) as Riwayat[]);
  }

  async function simpanKoreksi(r: RbkRow, p: ProdukCari) {
    setBusyId(r.id);
    const { error } = await supabase.rpc('rbk_koreksi_barang', { p_id: r.id, p_product_id: p.id });
    setBusyId(null);
    if (error) {
      setNotice(`Gagal: ${error.message}`);
      return;
    }
    setKoreksiId(null);
    setKoreksiCari('');
    // Sistem belajar: koreksi di RBK juga dipakai untuk membaca pesanan berikutnya
    const tulisan = r.input_line || (r.input_name ? `${r.input_name} ${r.qty_input ?? 1} ${r.satuan_input ?? ''}`.trim() : '');
    const ingat = r.input_name && r.input_name !== r.nama_barang ? await simpanAlias(r.input_name, tulisan, p.id) : null;
    setNotice(
      !ingat ? `Dihubungkan ke ${p.nama_barang}`
        : ingat.error ? `Dihubungkan ke ${p.nama_barang}, tapi tidak bisa diingat: ${ingat.error}`
        : `Dihubungkan ke ${p.nama_barang}. Diingat: "${tulisan}"`
    );
    load();
  }

  function salinNsku() {
    const lines = nskuGroups.map(
      (g, i) => `${i + 1}. ${g.nama} — ${g.outlet} outlet, total ${g.totalQty} (terakhir ${fmtTgl(g.terakhir)})\n   Outlet: ${g.outletList.join(', ')}`
    );
    const text = `*Usulan Pengadaan Barang Baru (NSKU)*\n${lines.join('\n')}`;
    navigator.clipboard.writeText(text).then(
      () => setNotice('Daftar NSKU disalin'),
      () => setNotice('Gagal menyalin')
    );
  }

  async function hubungkanNsku(nskuId: string, nama: string, p: ProdukCari) {
    if (!confirm(`Hubungkan semua permintaan NSKU ${nama} ke ${p.nama_barang} (NB ${p.nomor_barang})?\nOutlet yang meminta akan masuk daftar follow-up saat stok ada.`)) return;
    const { data, error } = await supabase.rpc('nsku_hubungkan_barang', { p_nsku_id: nskuId, p_product_id: p.id });
    if (error) {
      setNotice(`Gagal: ${error.message}`);
      return;
    }
    setKoreksiId(null);
    setNotice(`${(data as { dihubungkan?: number })?.dihubungkan ?? 0} permintaan ${nama} dihubungkan ke NB ${p.nomor_barang}`);
    load();
  }

  function exportCsv() {
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    if (filtered.length === 0) {
      setNotice('Tidak ada data pada periode/filter ini');
      return;
    }
    const header = ['Tahun', 'Bulan', 'Tanggal', 'Outlet', 'NIO', 'ME', 'Marketing', 'Jenis', 'NB', 'Nama Barang', 'Nama di Pesanan', 'Qty', 'Satuan', 'Qty Dasar', 'Satuan Dasar', 'Stok Sekarang', 'Status'];
    const lines = filtered.map((r) => [
      ...(r.created_at ? tglInput(new Date(r.created_at)).split('-') : ['', '', '']), r.outlet_name, r.outlet_nio, r.me_outlet, r.marketing_name,
      r.match_status === 'nsku' ? 'NSKU' : r.match_status === 'teridentifikasi' ? 'NB' : 'Belum teridentifikasi',
      r.nomor_barang, r.nama_barang, r.input_name, r.qty_input, r.satuan_input, r.qty_dasar, r.satuan_dasar,
      r.stok_sekarang, statusTampil(r).label,
    ].map(esc).join(';'));
    const blob = new Blob(['﻿' + [header.map(esc).join(';'), ...lines].join('\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `rekap-barang-kosong_${dari || 'awal'}_sd_${sampai || tglInput(new Date())}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  // ---------- Bagian tampilan ----------

  const tombolStatus = (r: RbkRow) => (
    <div className="grid grid-cols-3 gap-1.5 sm:flex sm:flex-wrap">
      {r.status === 'menunggu' && (
        <button disabled={busyId === r.id} onClick={() => ubahStatus(r, 'ditawarkan')}
          className="text-xs px-2 py-2.5 sm:px-2.5 sm:py-1.5 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50">
          📞 Ditawarkan
        </button>
      )}
      {isOpen(r) && (
        <>
          <button disabled={busyId === r.id} onClick={() => ubahStatus(r, 'berhasil')}
            className="text-xs px-2 py-2.5 sm:px-2.5 sm:py-1.5 rounded bg-green-600 text-white hover:bg-green-700 disabled:opacity-50">
            ✅ Berhasil
          </button>
          <button disabled={busyId === r.id} onClick={() => ubahStatus(r, 'tidak_jadi')}
            className="text-xs px-2 py-2.5 sm:px-2.5 sm:py-1.5 rounded border border-gray-400 bg-white text-gray-700 hover:bg-gray-100 disabled:opacity-50">
            ✖ Tidak jadi
          </button>
        </>
      )}
      {!isOpen(r) && (
        <button disabled={busyId === r.id} onClick={() => ubahStatus(r, 'menunggu')}
          className="text-xs px-2 py-2.5 sm:px-2.5 sm:py-1.5 rounded border border-gray-300 bg-white text-gray-600 hover:bg-gray-100 disabled:opacity-50">
          ↩ Buka lagi
        </button>
      )}
      {(r.match_status !== 'teridentifikasi' || (isOpen(r) && r.input_line)) && (
        <button onClick={() => { setKoreksiId(koreksiId === r.id ? null : r.id); setKoreksiCari(r.input_name || ''); }}
          className="text-xs px-2 py-2.5 sm:px-2.5 sm:py-1.5 rounded border border-purple-400 bg-white text-purple-700 hover:bg-purple-50">
          {r.match_status === 'teridentifikasi' ? '🔄 Ganti barang' : '🔍 Pilih barang'}
        </button>
      )}
      <button onClick={() => bukaRiwayat(r.id)}
        className="text-xs px-2 py-2.5 sm:px-2.5 sm:py-1.5 rounded border border-gray-300 bg-white text-gray-600 hover:bg-gray-100">
        🕘 Riwayat
      </button>
    </div>
  );

  const panelBawah = (r: RbkRow) => (
    <>
      {koreksiId === r.id && (
        <div className="mt-2 border border-gray-300 rounded-lg p-2 bg-gray-50">
          <input
            value={koreksiCari}
            onChange={(e) => setKoreksiCari(e.target.value)}
            placeholder="Cari nama barang / NB..."
            className="w-full border border-gray-300 rounded p-2 text-base sm:text-sm"
            autoFocus
          />
          <div className="mt-1 max-h-56 overflow-y-auto divide-y bg-white rounded border">
            {koreksiHasil.length === 0 ? (
              <div className="p-2 text-xs text-gray-500">{koreksiCari.trim().length < 2 ? 'Ketik minimal 2 huruf' : 'Barang tidak ditemukan. Coba ketik sebagian nama saja.'}</div>
            ) : (
              koreksiHasil.map((p) => (
                <button key={p.id} onClick={() => simpanKoreksi(r, p)}
                  className="w-full text-left p-2 text-sm hover:bg-blue-50">
                  {p.nama_barang} <span className="text-xs text-gray-500">· NB {p.nomor_barang || '-'} · stok {p.stok ?? 0}</span>
                </button>
              ))
            )}
          </div>
        </div>
      )}
      {openRiwayat === r.id && (
        <div className="mt-2 border-l-2 border-gray-300 pl-3 space-y-1">
          {riwayat.length === 0 ? (
            <div className="text-xs text-gray-500">Memuat riwayat...</div>
          ) : (
            riwayat.map((e, i) => (
              <div key={i} className="text-xs text-gray-600">
                <span className="text-gray-400">{fmtWaktu(e.created_at)}</span> ·{' '}
                <strong>{STATUS_LABEL[e.new_status as RbkRow['status']] ?? e.new_status}</strong>
                {e.user_name ? ` · ${e.user_name}` : ''}
                {e.note ? <span className="italic"> — {e.note}</span> : null}
              </div>
            ))
          )}
        </div>
      )}
    </>
  );

  return (
    <div className="space-y-4 text-gray-900">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-bold text-gray-800">📋 Rekap Barang Kosong</h2>
        <div className="flex flex-wrap gap-2">
          <button onClick={() => setBukaBulk((v) => !v)}
            className="text-sm px-3 py-2 rounded-lg bg-blue-600 text-white hover:bg-blue-700">📥 Input Bulk RBK</button>
          <button onClick={exportCsv} disabled={loading || filtered.length === 0}
            className="text-sm px-3 py-2 rounded-lg bg-green-600 text-white hover:bg-green-700 disabled:opacity-50">⬇️ Export CSV</button>
          <button onClick={load} className="text-sm px-3 py-2 rounded-lg border border-gray-300 bg-white text-gray-700 hover:bg-gray-50">🔄 Muat ulang</button>
        </div>
      </div>

      {bukaBulk && (
        <RbkInputBulk
          onTutup={() => setBukaBulk(false)}
          onSelesai={(pesan) => { setNotice(pesan); setBukaBulk(false); load(); }}
        />
      )}

      {notice && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 bg-gray-900 text-white text-sm px-4 py-2 rounded-lg shadow-lg">
          {notice}
        </div>
      )}

      {/* Pilihan tampilan */}
      <div className="grid grid-cols-3 gap-2">
        {([
          ['followup', '🔔 Follow-up'],
          ['semua', '📄 Semua'],
          ['nsku', '🆕 Usulan NSKU'],
        ] as const).map(([k, label]) => (
          <button key={k} onClick={() => setView(k)}
            className={`py-2.5 rounded-lg text-sm font-semibold border ${view === k ? 'bg-orange-500 text-white border-orange-500' : 'bg-white text-gray-700 hover:bg-gray-50'}`}>
            {label}
          </button>
        ))}
      </div>

      {/* Filter */}
      <div className="bg-white border border-gray-300 rounded-lg p-3 space-y-2">
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-end">
          <select value={periode} onChange={(e) => pilihPeriode(e.target.value as Periode)}
            className="col-span-2 border border-gray-300 rounded-lg p-2 text-base sm:text-sm bg-white">
            <option value="7">7 hari terakhir</option>
            <option value="14">14 hari terakhir</option>
            <option value="30">30 hari terakhir</option>
            <option value="60">60 hari terakhir</option>
            <option value="custom">Tanggal sendiri</option>
          </select>
          <label className="flex flex-col gap-0.5 text-xs text-gray-600 sm:flex-row sm:items-center sm:gap-1">
            Dari
            <input type="date" value={dari} max={sampai || undefined}
              onChange={(e) => { setDari(e.target.value); setPeriode('custom'); }}
              className="w-full border border-gray-300 rounded-lg p-2 text-base sm:text-sm bg-white text-gray-900" />
          </label>
          <label className="flex flex-col gap-0.5 text-xs text-gray-600 sm:flex-row sm:items-center sm:gap-1">
            Sampai
            <input type="date" value={sampai} min={dari || undefined}
              onChange={(e) => { setSampai(e.target.value); setPeriode('custom'); }}
              className="w-full border border-gray-300 rounded-lg p-2 text-base sm:text-sm bg-white text-gray-900" />
          </label>
          <select value={fMe} onChange={(e) => setFMe(e.target.value)} className={`${view === 'semua' ? '' : 'col-span-2 '}border border-gray-300 rounded-lg p-2 text-base sm:text-sm bg-white`}>
            <option value="">Semua ME</option>
            {meOptions.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
          {view === 'semua' && (
            <>
              <select value={fStatus} onChange={(e) => setFStatus(e.target.value)} className="border border-gray-300 rounded-lg p-2 text-base sm:text-sm bg-white">
                <option value="">Semua status</option>
                <option value="ready">Ready (stok cukup)</option>
                <option value="kosong">Masih kosong</option>
                <option value="menunggu">Belum ditawarkan</option>
                <option value="ditawarkan">Sudah ditawarkan</option>
                <option value="berhasil">Berhasil order</option>
                <option value="tidak_jadi">Tidak jadi order</option>
                <option value="ditutup">Ditutup</option>
              </select>
              <select value={fJenis} onChange={(e) => setFJenis(e.target.value)} className="col-span-2 border border-gray-300 rounded-lg p-2 text-base sm:text-sm bg-white">
                <option value="">Semua jenis</option>
                <option value="nb">NB (ada di katalog)</option>
                <option value="nsku">NSKU (barang baru)</option>
                <option value="belum">Belum teridentifikasi</option>
              </select>
            </>
          )}
        </div>
        <input value={cari} onChange={(e) => setCari(e.target.value)}
          placeholder="Cari outlet, NIO, barang, NB, marketing..."
          className="w-full border border-gray-300 rounded-lg p-2.5 text-base sm:text-sm" />
      </div>

      {/* Ringkasan */}
      <div className="grid grid-cols-3 lg:grid-cols-6 gap-2">
        {([
          ['Permintaan', ringkasan.total, 'text-gray-800'],
          ['Barang', ringkasan.sku, 'text-gray-800'],
          ['Outlet', ringkasan.outlet, 'text-gray-800'],
          ['Ready', ringkasan.ready, 'text-green-600'],
          ['Masih kosong', ringkasan.kosong, 'text-orange-600'],
          ['Belum follow-up', ringkasan.belumFollowUp, 'text-red-600'],
        ] as const).map(([label, val, cls]) => (
          <div key={label} className="bg-white border border-gray-300 rounded-lg p-2.5 text-center">
            <div className={`text-xl font-bold ${cls}`}>{val.toLocaleString('id-ID')}</div>
            <div className="text-[11px] text-gray-500">{label}</div>
          </div>
        ))}
      </div>

      {error && <div className="bg-red-50 border border-red-300 text-red-700 rounded-lg p-3 text-sm">
        <div>Gagal memuat: {error}</div>
        <button onClick={load} className="mt-2 min-h-10 px-4 rounded-lg bg-red-600 text-white font-semibold hover:bg-red-700">Coba lagi</button>
      </div>}
      {loading && <div className="text-center text-gray-500 py-8">Memuat...</div>}

      {/* ---------- FOLLOW-UP ---------- */}
      {!loading && view === 'followup' && (
        followUp.length === 0 ? (
          <div className="text-center text-gray-500 py-8 bg-white border border-gray-300 rounded-lg">
            Belum ada barang kosong yang stoknya sudah ready pada periode ini.
          </div>
        ) : (
          <div className="space-y-3">
            {cari.trim() && readyPerOutlet.length > 0 && (
              <div className="bg-blue-50 border border-blue-300 rounded-lg p-3 space-y-2">
                <div className="text-sm font-semibold text-blue-900">📋 Salin untuk dikirim ke outlet</div>
                {readyPerOutlet.slice(0, 20).map((o) => (
                  <div key={o.nio || o.nama} className="bg-white border border-blue-200 rounded-lg p-2.5">
                    <div className="flex justify-between items-start gap-2">
                      <div className="min-w-0">
                        <div className="font-medium text-gray-800 break-words">{o.nama}</div>
                        <div className="text-xs text-gray-500">{o.nio || '-'} · {o.items.length} barang ready</div>
                      </div>
                      <button onClick={() => salinOutlet(o)}
                        className="shrink-0 px-3 py-2 rounded-lg bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700">
                        📋 Copy
                      </button>
                    </div>
                    <ul className="mt-1.5 text-xs text-gray-700 space-y-0.5">
                      {o.items.map((r) => (
                        <li key={r.id}>• {namaBarang(r)}<span className="text-gray-500">{teksHarga(r)}</span></li>
                      ))}
                    </ul>
                  </div>
                ))}
                {readyPerOutlet.length > 20 && (
                  <div className="text-xs text-gray-500">Ada {readyPerOutlet.length} outlet. Ketik nama outlet lebih spesifik.</div>
                )}
              </div>
            )}
            {followUp.map((g) => {
              const r0 = g.rows[0];
              return (
                <div key={g.nb} className="bg-white border border-gray-300 rounded-lg overflow-hidden">
                  <div className="bg-green-50 border-b border-gray-200 px-3 py-2">
                    <div className="font-semibold text-gray-800">{r0.nama_barang}</div>
                    <div className="text-xs text-gray-600">
                      NB {g.nb} · Stok <strong>{Number(r0.stok_sekarang ?? 0).toLocaleString('id-ID')} {r0.satuan_barang || ''}</strong> · diminta{' '}
                      {g.diminta.toLocaleString('id-ID')} {r0.satuan_barang || ''} oleh {g.rows.length} permintaan
                    </div>
                  </div>
                  <div className="divide-y divide-gray-200">
                    {g.rows.map((r) => {
                      const st = statusTampil(r);
                      return (
                        <div key={r.id} className="p-3">
                          <div className="flex justify-between gap-2">
                            <div className="min-w-0">
                              <div className="font-medium text-gray-800 break-words">{r.outlet_name}</div>
                              <div className="text-xs text-gray-500">
                                {r.outlet_nio} · {r.me_outlet || '-'} · {r.marketing_name || '-'} · {fmtTgl(r.created_at)}
                              </div>
                            </div>
                            <div className="text-right shrink-0 font-bold text-gray-800 text-sm">{fmtQty(r)}</div>
                          </div>
                          <span className={`inline-block mt-1.5 text-[11px] px-2 py-0.5 rounded ${st.cls}`}>{st.label}</span>
                          <div className="mt-2">{tombolStatus(r)}</div>
                          {panelBawah(r)}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )
      )}

      {/* ---------- SEMUA PERMINTAAN ---------- */}
      {!loading && view === 'semua' && (
        <div className="space-y-2">
          <div className="flex justify-between items-center text-sm text-gray-600">
            <span>{filtered.length.toLocaleString('id-ID')} permintaan · {tglLabel(dari)} – {tglLabel(sampai)}</span>

          </div>
          {cari.trim() && kosongPerOutlet.length > 0 && (
            <div className="bg-orange-50 border border-orange-300 rounded-lg p-3 space-y-2">
              <div className="text-sm font-semibold text-orange-900">📋 Salin info barang kosong untuk outlet</div>
              {kosongPerOutlet.slice(0, 20).map((o) => (
                <div key={o.nio || o.nama} className="bg-white border border-orange-200 rounded-lg p-2.5">
                  <div className="flex justify-between items-start gap-2">
                    <div className="min-w-0">
                      <div className="font-medium text-gray-800 break-words">{o.nama}</div>
                      <div className="text-xs text-gray-500">{o.nio || '-'} · {o.items.length} barang kosong</div>
                    </div>
                    <button onClick={() => salinKosong(o)}
                      className="shrink-0 px-3 py-2 rounded-lg bg-orange-600 text-white text-sm font-semibold hover:bg-orange-700">
                      📋 Copy
                    </button>
                  </div>
                  <ul className="mt-1.5 text-xs text-gray-700 space-y-0.5">
                    {o.items.map((r) => (
                      <li key={r.id}>• {namaBarang(r)}<span className="text-gray-500">{teksKosong(r)}</span></li>
                    ))}
                  </ul>
                </div>
              ))}
              {kosongPerOutlet.length > 20 && (
                <div className="text-xs text-gray-500">Ada {kosongPerOutlet.length} outlet. Ketik nama outlet lebih spesifik.</div>
              )}
            </div>
          )}
          {filtered.length === 0 ? (
            <div className="text-center text-gray-500 py-8 bg-white border border-gray-300 rounded-lg">Tidak ada permintaan pada filter ini.</div>
          ) : (
            filtered.slice(0, 300).map((r) => {
              const st = statusTampil(r);
              return (
                <div key={r.id} className="bg-white border border-gray-300 rounded-lg p-3">
                  <div className="flex justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-gray-800 break-words">{namaBarang(r)}</div>
                      <div className="text-xs text-gray-500 break-words">
                        {r.match_status === 'teridentifikasi' ? `NB ${r.nomor_barang} · stok ${Number(r.stok_sekarang ?? 0).toLocaleString('id-ID')}` : r.match_status === 'nsku' ? 'NSKU' : 'Belum teridentifikasi'}
                        {r.input_name && r.nama_barang && r.input_name.toLowerCase() !== r.nama_barang.toLowerCase() ? ` · dari pesanan: "${r.input_name}"` : ''}
                      </div>
                      <div className="text-xs text-gray-600 mt-0.5 break-words">
                        🏪 {r.outlet_name} ({r.outlet_nio}) · {r.me_outlet || '-'} · {r.marketing_name || '-'} · {fmtWaktu(r.created_at)}
                      </div>
                    </div>
                    <div className="text-right shrink-0 font-bold text-gray-800 text-sm">{fmtQty(r)}</div>
                  </div>
                  <span className={`inline-block mt-1.5 text-[11px] px-2 py-0.5 rounded ${st.cls}`}>{st.label}</span>
                  <div className="mt-2">{tombolStatus(r)}</div>
                  {panelBawah(r)}
                </div>
              );
            })
          )}
          {filtered.length > 300 && (
            <div className="text-center text-xs text-gray-500">Menampilkan 300 terbaru. Persempit filter atau Export CSV untuk semua data.</div>
          )}
        </div>
      )}

      {/* ---------- USULAN NSKU ---------- */}
      {!loading && view === 'nsku' && (
        <div className="space-y-2">
          <div className="flex flex-wrap justify-between items-center gap-2 text-sm text-gray-600">
            <span>{nskuGroups.length} barang baru (NSKU) diminta outlet pada periode ini</span>
            <button onClick={salinNsku} disabled={nskuGroups.length === 0}
              className="px-3 py-1.5 rounded-lg bg-purple-600 text-white hover:bg-purple-700 disabled:opacity-50">📋 Copy untuk logistik</button>
          </div>
          {nskuGroups.length === 0 ? (
            <div className="text-center text-gray-500 py-8 bg-white border border-gray-300 rounded-lg">Belum ada permintaan barang baru (NSKU) pada periode ini.</div>
          ) : (
            nskuGroups.map((g) => (
              <details key={g.nskuId ?? g.nama} className="bg-white border border-gray-300 rounded-lg">
                <summary className="p-3 cursor-pointer list-none">
                  <div className="flex justify-between gap-2">
                    <div className="font-semibold text-gray-800 break-words">🆕 {g.nama}</div>
                    <div className="text-right text-sm shrink-0">
                      <div className="font-bold text-purple-700">{g.outlet} outlet</div>
                      <div className="text-xs text-gray-500">total {g.totalQty}</div>
                    </div>
                  </div>
                  <div className="text-xs text-gray-500 mt-0.5">{g.permintaan} permintaan ({g.terbuka} masih terbuka) · terakhir {fmtTgl(g.terakhir)} · ketuk untuk detail</div>
                  <div className="text-xs text-gray-600 mt-0.5 break-words">Outlet: {g.outletList.join(', ')}</div>
                  {g.nb && <div className="text-xs text-green-700 mt-0.5">✅ Sudah dihubungkan ke {g.nb}</div>}
                </summary>
                {g.nskuId && (
                  <div className="px-3 pb-3">
                    <button onClick={() => { const k = `nsku:${g.nskuId}`; setKoreksiId(koreksiId === k ? null : k); setKoreksiCari(g.nama); }}
                      className="text-xs px-3 py-2 rounded-lg border border-green-600 text-green-700 bg-white hover:bg-green-50">
                      🔗 Barang sudah ada di Data Barang? Hubungkan ke NB
                    </button>
                    {koreksiId === `nsku:${g.nskuId}` && (
                      <div className="mt-2 border border-gray-300 rounded-lg p-2 bg-gray-50">
                        <input value={koreksiCari} onChange={(e) => setKoreksiCari(e.target.value)} placeholder="Cari nama barang / NB..."
                          className="w-full border border-gray-300 rounded p-2 text-base sm:text-sm" autoFocus />
                        <div className="mt-1 max-h-56 overflow-y-auto divide-y bg-white rounded border">
                          {koreksiHasil.length === 0 ? (
                            <div className="p-2 text-xs text-gray-500">{koreksiCari.trim().length < 2 ? 'Ketik minimal 2 huruf' : 'Barang tidak ditemukan. Coba ketik sebagian nama saja.'}</div>
                          ) : (
                            koreksiHasil.map((p) => (
                              <button key={p.id} onClick={() => hubungkanNsku(g.nskuId!, g.nama, p)} className="w-full text-left p-2 text-sm hover:bg-green-50">
                                {p.nama_barang} <span className="text-xs text-gray-500">· NB {p.nomor_barang || '-'} · stok {p.stok ?? 0}</span>
                              </button>
                            ))
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
                <div className="divide-y divide-gray-200 border-t border-gray-200">
                  {g.rows.map((r) => (
                    <div key={r.id} className="p-3">
                      <div className="flex justify-between gap-2 text-sm">
                        <div className="min-w-0 break-words">{r.outlet_name} <span className="text-xs text-gray-500">({r.outlet_nio}) · {r.me_outlet || '-'} · {fmtTgl(r.created_at)}</span></div>
                        <div className="font-semibold shrink-0">{fmtQty(r)}</div>
                      </div>
                      <div className="mt-2">{tombolStatus(r)}</div>
                      {panelBawah(r)}
                    </div>
                  ))}
                </div>
              </details>
            ))
          )}
        </div>
      )}
    </div>
  );
}
