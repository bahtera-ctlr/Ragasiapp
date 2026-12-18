'use client';

import { useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import NskuPicker from '@/app/components/NskuPicker';
import { muatNsku, normNsku, type Nsku } from '@/lib/nsku';
import { buatIndeks, cariAlias, kunciAlias, muatAlias, simpanAlias, takaranBentrok, urutkanCocok, type PetaAlias } from '@/lib/cocok-barang';
import { calculateSimilarity, kataPenting, kecocokanKata, outletWords, parseQtyLine, satuanBertentangan, unitTypeOf, type UnitType } from '@/lib/product-match';

type Produk = {
  id: string;
  nomor_barang: string;
  nama_barang: string;
  stok: number | null;
  harga_jual_ragasi: number | null;
  isi_box: number | null;
  satuan: string | null;
};
type Outlet = { id: string; nio: string | null; name: string; me: string | null };

type Item = {
  key: string;
  line: string;
  inputName: string;
  qty: number | null;
  unit: string;
  unitType: UnitType;
  product: Produk | null;
  saran: Produk[];
  nsku: boolean;
  nskuNama?: string;
};
type Blok = {
  key: string;
  outletText: string;
  outlet: Outlet | null;
  outletSaran: Outlet[];
  me: string;
  tanggal: string;
  items: Item[];
};

const hariIni = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
let seq = 0;
const kunci = () => `k${Date.now()}_${seq++}`;

async function ambilSemua<T>(tabel: string, kolom: string, hanyaAktif = false): Promise<T[]> {
  const hasil: T[] = [];
  for (let from = 0; ; from += 1000) {
    const q = supabase.from(tabel).select(kolom).order('id').range(from, from + 999);
    const { data, error } = hanyaAktif ? await q.eq('is_active', true) : await q;
    if (error) throw new Error(error.message);
    hasil.push(...((data ?? []) as T[]));
    if (!data || data.length < 1000) break;
  }
  return hasil;
}

export default function RbkInputBulk({ onSelesai, onTutup }: { onSelesai: (pesan: string) => void; onTutup: () => void }) {
  const [produk, setProduk] = useState<Produk[]>([]);
  const [outlets, setOutlets] = useState<Outlet[]>([]);
  const [aliasMap, setAliasMap] = useState<PetaAlias>(new Map());
  const [nskuList, setNskuList] = useState<Nsku[]>([]);
  const [nskuAlias, setNskuAlias] = useState<Map<string, string>>(new Map());
  const [nskuPick, setNskuPick] = useState<string | null>(null);
  const [memuat, setMemuat] = useState(true);
  const [gagalMuat, setGagalMuat] = useState<string | null>(null);

  const [teks, setTeks] = useState('');
  const [tanggalDefault, setTanggalDefault] = useState(hariIni());
  const [blok, setBlok] = useState<Blok[]>([]);
  const [menyimpan, setMenyimpan] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Pencarian koreksi
  const [cariBarang, setCariBarang] = useState<{ item: string; q: string } | null>(null);
  const [cariOutlet, setCariOutlet] = useState<{ blok: string; q: string } | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const [p, o, a] = await Promise.all([
          ambilSemua<Produk>('products', 'id, nomor_barang, nama_barang, stok, harga_jual_ragasi, isi_box, satuan'),
          ambilSemua<Outlet>('outlets', 'id, nio, name, me', true),
          muatAlias(),
        ]);
        const ns = await muatNsku();
        setNskuList(ns.list);
        setNskuAlias(ns.alias);
        setProduk(p);
        setOutlets(o);
        setAliasMap(a);
        if (p.length === 0) setGagalMuat('Data barang tidak termuat (0 barang). Pastikan sudah login.');
      } catch (e) {
        setGagalMuat(e instanceof Error ? e.message : String(e));
      } finally {
        setMemuat(false);
      }
    })();
  }, []);

  const indeks = useMemo(() => buatIndeks(produk, (p) => ({
    nama: p.nama_barang, nb: p.nomor_barang, satuan: p.satuan, stok: p.stok ?? 0, harga: p.harga_jual_ragasi ?? 0,
  })), [produk]);
  const siapById = useMemo(() => new Map(indeks.semua.map((s) => [s.asli.id, s])), [indeks]);
  const produkKata = useMemo(() => new Map(produk.map((p) => [p.id, kataPenting(p.nama_barang)])), [produk]);
  const daftarMe = useMemo(() => [...new Set(outlets.map((o) => o.me).filter((m): m is string => !!m))].sort(), [outlets]);

  // ---------- Pencocokan ----------
  const rank = (p: Produk) => [(p.stok ?? 0) > 0 ? 0 : 1, (p.harga_jual_ragasi ?? 0) > 0 ? 0 : 1, /^ED\d/i.test(p.nama_barang) ? 1 : 0, p.nama_barang.length];
  const urut = (a: Produk, b: Produk) => {
    const ra = rank(a), rb = rank(b);
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] - rb[i];
    return 0;
  };

  // Otomatis hanya jika: alias yang pernah dikoreksi, ATAU semua kata input ada di nama barang.
  // Selain itu "belum teridentifikasi" + saran (tidak menebak NB).
  function cocokBarang(nama: string, line: string, unit = ''): { product: Produk | null; saran: Produk[] } {
    const { pasti, ragu } = cariAlias(nama, line, indeks, aliasMap);
    if (pasti) return { product: pasti.asli, saran: [] };
    const kata = kataPenting(nama);
    const skor = produk
      .map((p) => {
        const k = produkKata.get(p.id) ?? [];
        const { skor, merekCocok } = kecocokanKata(kata, k);
        return { p, r: skor, lebih: k.length, merekCocok };
      })
      .filter((x) => x.merekCocok && x.r >= 0.5)
      .sort((a, b) => b.r - a.r || urut(a.p, b.p) || a.lebih - b.lebih);
    // Semua kata cocok di beberapa barang → urutkan menurut takaran, satuan pesanan & varian
    const penuh = urutkanCocok(nama, line, skor.filter((x) => x.r === 1).map((x) => siapById.get(x.p.id)!)).map((s) => s.asli);
    if (penuh.length > 0) {
      // Satuan pesanan bertentangan (mis. "3 fls" = botol, barang satuannya STR) →
      // jangan dipilih otomatis; tampilkan sebagai saran saja.
      if (satuanBertentangan(unit, penuh[0].satuan) || takaranBentrok(nama, penuh[0].nama_barang)) return { product: null, saran: penuh.slice(0, 3) };
      return { product: penuh[0], saran: [] };
    }
    let saran = [...new Set([...(ragu ? [ragu.asli] : []), ...skor.map((x) => x.p)])].slice(0, 3);
    if (saran.length === 0) {
      saran = produk
        .map((p) => ({ p, s: calculateSimilarity(nama, p.nama_barang) }))
        .filter((x) => x.s >= 35)
        .sort((a, b) => b.s - a.s || urut(a.p, b.p))
        .slice(0, 3)
        .map((x) => x.p);
    }
    return { product: null, saran };
  }

  function cocokOutlet(nama: string): { outlet: Outlet | null; saran: Outlet[] } {
    const w = outletWords(nama);
    if (w.length === 0) return { outlet: null, saran: [] };
    const panel = /panel/i.test(nama);
    const kandidat = outlets
      .map((o) => {
        const ow = outletWords(o.name);
        const semua = w.every((x) => ow.some((y) => y === x || (x.length >= 4 && y.startsWith(x))));
        const lebih = ow.length - w.length;
        const isPanel = /panel/i.test(o.name) || /-\d+$/.test(o.nio ?? '');
        return { o, semua, skor: calculateSimilarity(nama, o.name), lebih, isPanel };
      })
      .filter((k) => k.semua || k.skor >= 60)
      .sort((a, b) =>
        Number(b.semua) - Number(a.semua) ||
        Number(a.isPanel !== panel) - Number(b.isPanel !== panel) ||
        a.lebih - b.lebih ||
        b.skor - a.skor
      );
    const yakin = kandidat.length > 0 && kandidat[0].semua && (kandidat.length === 1 || !kandidat[1].semua || kandidat[0].lebih < kandidat[1].lebih || kandidat[0].isPanel !== kandidat[1].isPanel);
    return { outlet: yakin ? kandidat[0].o : null, saran: kandidat.slice(0, 5).map((k) => k.o) };
  }

  // ---------- Baca teks ----------
  function proses() {
    setError(null);
    const hasil: Blok[] = [];
    let aktif: Blok | null = null;
    const baru = (outletText: string): Blok => {
      const { outlet, saran } = cocokOutlet(outletText);
      return { key: kunci(), outletText, outlet, outletSaran: saran, me: outlet?.me ?? '', tanggal: tanggalDefault, items: [] };
    };
    for (const raw of teks.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const h = line.match(/^(?:resume|outlet|nama outlet)\s*[:\-]?\s*(.+)$/i);
      if (h) {
        aktif = baru(h[1].trim());
        hasil.push(aktif);
        continue;
      }
      if (/^info\b|^barang (?:kosong|kurang)\b|^(?:rbk|rekap)\b/i.test(line)) continue;
      const tgl = line.match(/^(?:tgl|tanggal)\s*[:\-]?\s*(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/i);
      if (tgl && aktif) {
        const y = tgl[3].length === 2 ? `20${tgl[3]}` : tgl[3];
        aktif.tanggal = `${y}-${tgl[2].padStart(2, '0')}-${tgl[1].padStart(2, '0')}`;
        continue;
      }
      if (!aktif) {
        aktif = baru('');
        hasil.push(aktif);
      }
      const p = parseQtyLine(line);
      if (!p.name) continue;
      const { product, saran } = cocokBarang(p.name, line, p.unit);
      const nskuId = product ? undefined : nskuAlias.get(normNsku(p.name));
      const nskuDikenal = nskuId ? nskuList.find((n) => n.id === nskuId) : undefined;
      aktif.items.push({
        key: kunci(), line, inputName: p.name, qty: p.qty, unit: p.unit, unitType: p.unitType, product, saran,
        nsku: !!nskuDikenal, nskuNama: nskuDikenal?.nama,
      });
    }
    const ada = hasil.filter((b) => b.items.length > 0);
    if (ada.length === 0) {
      setError('Tidak ada baris barang yang terbaca. Tulis nama outlet di baris "RESUME …", lalu satu barang per baris.');
      return;
    }
    setBlok(ada);
  }

  // ---------- Ubah data pratinjau ----------
  const ubahBlok = (k: string, f: (b: Blok) => Blok) => setBlok((bs) => bs.map((b) => (b.key === k ? f(b) : b)));
  const ubahItem = (bk: string, ik: string, f: (i: Item) => Item) =>
    ubahBlok(bk, (b) => ({ ...b, items: b.items.map((i) => (i.key === ik ? f(i) : i)) }));

  function pilihBarang(bk: string, it: Item, p: Produk) {
    ubahItem(bk, it.key, (i) => ({ ...i, product: p, saran: [], nsku: false, nskuNama: undefined }));
    setCariBarang(null);
    // Sistem belajar: simpan alias (sama seperti koreksi di Sales Order)
    if (aliasMap.get(kunciAlias(it.inputName, it.line)) !== p.nomor_barang) {
      simpanAlias(it.inputName, it.line, p.id).then(({ kunci: k, error }) => {
        if (error) setError(`Koreksi "${it.line}" belum tersimpan di ingatan sistem: ${error}`);
        else setAliasMap((m) => new Map(m).set(k, p.nomor_barang));
      });
    }
  }

  const hasilCariBarang = useMemo(() => {
    if (!cariBarang || cariBarang.q.trim().length < 2) return [];
    const q = cariBarang.q.trim().toLowerCase();
    return produk.filter((p) => p.nama_barang.toLowerCase().includes(q) || p.nomor_barang.includes(q)).sort(urut).slice(0, 8);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cariBarang, produk]);

  const hasilCariOutlet = useMemo(() => {
    if (!cariOutlet || cariOutlet.q.trim().length < 2) return [];
    const q = cariOutlet.q.trim().toLowerCase();
    return outlets.filter((o) => o.name.toLowerCase().includes(q) || (o.nio ?? '').includes(q)).slice(0, 8);
  }, [cariOutlet, outlets]);

  // ---------- Ringkasan & simpan ----------
  const semuaItem = blok.flatMap((b) => b.items.map((i) => ({ b, i })));
  const masalah = {
    outlet: blok.filter((b) => !b.outlet).length,
    tanggal: blok.filter((b) => !b.tanggal || b.tanggal > hariIni()).length,
    qty: semuaItem.filter(({ i }) => !i.qty || i.qty <= 0).length,
    belum: semuaItem.filter(({ i }) => !i.product && !i.nsku).length,
  };
  const bisaSimpan = semuaItem.length > 0 && masalah.outlet === 0 && masalah.tanggal === 0 && masalah.qty === 0;

  async function posting() {
    if (!bisaSimpan) return;
    if (masalah.belum > 0 && !confirm(`${masalah.belum} barang belum teridentifikasi. Tetap posting ke RBK sebagai "belum teridentifikasi"?`)) return;
    setMenyimpan(true);
    setError(null);
    try {
      const batch = crypto.randomUUID();
      const items = semuaItem.map(({ b, i }, idx) => ({
        line_no: idx + 1,
        outlet_id: b.outlet!.id,
        tanggal: b.tanggal,
        me: b.me || null,
        product_id: i.product?.id ?? null,
        jenis: !i.product && i.nsku ? 'nsku' : undefined,
        input_name: i.inputName,
        input_line: i.line,
        qty_input: i.qty,
        unit_type: i.unitType,
        satuan_input: i.unit,
      }));
      let dicatat = 0;
      let sudah = 0;
      for (let s = 0; s < items.length; s += 500) {
        const { data, error } = await supabase.rpc('rbk_impor', { p_batch_id: batch, p_items: items.slice(s, s + 500) });
        if (error) throw new Error(error.message);
        dicatat += Number((data as { dicatat?: number })?.dicatat ?? 0);
        sudah += Number((data as { sudah_ada?: number })?.sudah_ada ?? 0);
      }
      setBlok([]);
      setTeks('');
      onSelesai(`📥 ${dicatat} barang dicatat ke RBK dari ${new Set(blok.map((b) => b.outlet!.id)).size} outlet${sudah ? ` (${sudah} sudah ada)` : ''}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg.includes('rbk_impor') ? 'Fungsi rbk_impor belum ada di database. Jalankan database/rbk-impor.sql di Supabase dulu.' : msg);
    } finally {
      setMenyimpan(false);
    }
  }

  const input = 'border border-gray-300 rounded-lg px-2.5 py-2 text-base sm:text-sm bg-white text-gray-900';

  return (
    <div className="bg-white border border-blue-200 rounded-xl p-3 sm:p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-bold text-gray-800">📥 Input Bulk RBK</h3>
        <button onClick={onTutup} className="text-sm px-3 py-1.5 rounded-lg border border-gray-300 text-gray-600 hover:bg-gray-50">Tutup</button>
      </div>

      {memuat ? (
        <p className="text-sm text-gray-500">Memuat data barang & outlet…</p>
      ) : gagalMuat ? (
        <p className="text-sm text-red-600">⚠️ {gagalMuat}</p>
      ) : blok.length === 0 ? (
        <>
          <p className="text-xs text-gray-500">
            Tempel teks dari WhatsApp. Awali tiap outlet dengan baris <b>RESUME nama outlet</b>, lalu satu barang per baris
            (mis. <i>3 box simvastatin 20 hj</i> atau <i>simvas 20 berno kurang 1 box</i>). Boleh beberapa outlet sekaligus.
            Baris <i>tgl: 12/12/26</i> di bawah RESUME mengatur tanggal outlet itu.
          </p>
          <textarea
            value={teks}
            onChange={(e) => setTeks(e.target.value)}
            rows={8}
            placeholder={'RESUME SIRNABAYA APOTEK\nInfo barang kosong\n3 box simvastatin 20 hj\n1 box neurodex\n\ninfo barang kurang\nsimvas 20 berno kurang 1 box'}
            className={`${input} w-full font-mono`}
          />
          <div className="grid grid-cols-2 sm:flex sm:items-end gap-2">
            <label className="text-xs text-gray-600">
              Tanggal permintaan
              <input type="date" value={tanggalDefault} max={hariIni()} onChange={(e) => setTanggalDefault(e.target.value)} className={`${input} w-full block mt-1`} />
            </label>
            <button
              onClick={proses}
              disabled={!teks.trim()}
              className="self-end px-4 py-2.5 rounded-lg bg-blue-600 text-white font-semibold hover:bg-blue-700 disabled:opacity-50"
            >
              Proses teks
            </button>
          </div>
        </>
      ) : (
        <>
          {blok.map((b) => (
            <div key={b.key} className="border border-gray-200 rounded-lg p-3 space-y-2">
              {/* Outlet, tanggal, ME */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div className="col-span-2">
                  <p className="text-xs text-gray-500">Outlet {b.outletText ? <>dari teks: <i>{b.outletText}</i></> : '(tidak ada di teks)'}</p>
                  {b.outlet ? (
                    <div className="flex items-center gap-2 mt-1">
                      <span className="font-semibold">{b.outlet.name}</span>
                      <span className="text-xs text-gray-500">NIO {b.outlet.nio}</span>
                      <button onClick={() => setCariOutlet({ blok: b.key, q: '' })} className="text-xs text-blue-600 underline">ganti</button>
                    </div>
                  ) : (
                    <div className="mt-1">
                      <span className="inline-block text-xs px-2 py-0.5 rounded bg-red-100 text-red-700 font-semibold">Outlet belum dipilih</span>
                      {b.outletSaran.length > 0 && (
                        <div className="flex flex-wrap gap-1 mt-1">
                          {b.outletSaran.map((o) => (
                            <button key={o.id} onClick={() => ubahBlok(b.key, (x) => ({ ...x, outlet: o, me: o.me ?? x.me }))}
                              className="text-xs px-2 py-1 rounded border border-blue-300 text-blue-700 hover:bg-blue-50">{o.name}</button>
                          ))}
                        </div>
                      )}
                      <button onClick={() => setCariOutlet({ blok: b.key, q: b.outletText })} className="text-xs text-blue-600 underline mt-1">🔍 Cari outlet</button>
                    </div>
                  )}
                  {cariOutlet?.blok === b.key && (
                    <div className="mt-2">
                      <input autoFocus value={cariOutlet.q} onChange={(e) => setCariOutlet({ blok: b.key, q: e.target.value })}
                        placeholder="Ketik nama outlet / NIO" className={`${input} w-full`} />
                      <div className="border border-gray-200 rounded-lg mt-1 max-h-48 overflow-auto">
                        {hasilCariOutlet.map((o) => (
                          <button key={o.id} onClick={() => { ubahBlok(b.key, (x) => ({ ...x, outlet: o, me: o.me ?? x.me })); setCariOutlet(null); }}
                            className="block w-full text-left px-3 py-2 text-sm hover:bg-blue-50 border-b border-gray-100">
                            {o.name} <span className="text-xs text-gray-500">· {o.nio} · {o.me}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
                <label className="text-xs text-gray-600">
                  Tanggal
                  <input type="date" value={b.tanggal} max={hariIni()} onChange={(e) => ubahBlok(b.key, (x) => ({ ...x, tanggal: e.target.value }))} className={`${input} w-full block mt-1`} />
                </label>
                <label className="text-xs text-gray-600">
                  ME
                  <select value={b.me} onChange={(e) => ubahBlok(b.key, (x) => ({ ...x, me: e.target.value }))} className={`${input} w-full block mt-1`}>
                    <option value="">(ikut ME outlet)</option>
                    {daftarMe.map((m) => <option key={m} value={m}>{m}</option>)}
                  </select>
                </label>
              </div>

              {/* Barang */}
              <div className="space-y-2">
                {b.items.map((i) => (
                  <div key={i.key} className="bg-gray-50 rounded-lg p-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        {i.product ? (
                          <p className="font-semibold text-sm">{i.product.nama_barang}</p>
                        ) : (
                          <p className="font-semibold text-sm">&ldquo;{i.inputName}&rdquo;</p>
                        )}
                        <p className="text-xs text-gray-500 truncate">
                          {i.product ? `NB ${i.product.nomor_barang} · stok ${i.product.stok ?? 0} · ` : ''}dari teks: {i.line}
                        </p>
                      </div>
                      <button onClick={() => ubahBlok(b.key, (x) => ({ ...x, items: x.items.filter((y) => y.key !== i.key) }))}
                        className="shrink-0 text-xs px-2 py-1 rounded border border-gray-300 text-gray-600 hover:bg-white">Hapus</button>
                    </div>
                    <div className="mt-1">
                      {i.product ? (
                        <span className="text-[11px] px-2 py-0.5 rounded bg-green-100 text-green-700 font-semibold">NB</span>
                      ) : i.nsku ? (
                        <span className="text-[11px] px-2 py-0.5 rounded bg-purple-100 text-purple-700 font-semibold">🆕 NSKU: {i.nskuNama ?? 'barang baru'}</span>
                      ) : (
                        <span className="text-[11px] px-2 py-0.5 rounded bg-orange-100 text-orange-700 font-semibold">Belum teridentifikasi</span>
                      )}
                    </div>
                    {!i.product && !i.nsku && i.saran.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1 mt-1.5">
                        <span className="text-xs text-gray-500">Mungkin maksudnya:</span>
                        {i.saran.map((p) => (
                          <button key={p.id} onClick={() => pilihBarang(b.key, i, p)} className="text-xs px-2 py-1 rounded border border-blue-300 text-blue-700 hover:bg-blue-50">{p.nama_barang}</button>
                        ))}
                      </div>
                    )}
                    <div className="grid grid-cols-3 sm:flex sm:flex-wrap gap-1.5 mt-2">
                      <input type="number" min={0} step="any" value={i.qty ?? ''} placeholder="Qty"
                        onChange={(e) => ubahItem(b.key, i.key, (x) => ({ ...x, qty: e.target.value === '' ? null : Number(e.target.value) }))}
                        className={`${input} sm:w-20 ${!i.qty ? 'border-red-400' : ''}`} />
                      <select value={i.unitType === 'box' ? 'box' : i.unit}
                        onChange={(e) => ubahItem(b.key, i.key, (x) => ({ ...x, unit: e.target.value, unitType: unitTypeOf(e.target.value) }))}
                        className={`${input} col-span-2 sm:w-32`}>
                        {[...new Set(['box', 'strip', 'blister', 'botol', 'pcs', 'tube', 'amp', 'vial', 'sachet', i.unit, (i.product?.satuan ?? '').toLowerCase()].filter(Boolean))].map((u) => (
                          <option key={u} value={u}>{u}</option>
                        ))}
                      </select>
                      <button onClick={() => setCariBarang({ item: i.key, q: i.product ? '' : i.inputName })}
                        className="col-span-2 text-xs px-2 py-2 rounded border border-blue-300 text-blue-700 bg-white hover:bg-blue-50">
                        {i.product ? '🔄 Ganti barang' : '🔍 Pilih barang'}
                      </button>
                      <button onClick={() => (i.nsku ? ubahItem(b.key, i.key, (x) => ({ ...x, nsku: false, nskuNama: undefined })) : setNskuPick(nskuPick === i.key ? null : i.key))}
                        className="text-xs px-2 py-2 rounded border border-purple-300 text-purple-700 bg-white hover:bg-purple-50">
                        {i.nsku ? 'Batal NSKU' : '🆕 NSKU'}
                      </button>
                    </div>
                    {nskuPick === i.key && (
                      <NskuPicker
                        tulisan={i.inputName}
                        daftar={nskuList}
                        onBatal={() => setNskuPick(null)}
                        onPilih={(n) => {
                          // Barang yang tadinya cocok ke NB dilepas: outlet ternyata minta barang lain (NSKU)
                          ubahItem(b.key, i.key, (x) => ({ ...x, product: null, saran: [], nsku: true, nskuNama: n.nama }));
                          setNskuAlias((m) => new Map(m).set(normNsku(i.inputName), n.id));
                          setNskuPick(null);
                          muatNsku().then((r) => { setNskuList(r.list); setNskuAlias(r.alias); });
                        }}
                      />
                    )}
                    {cariBarang?.item === i.key && (
                      <div className="mt-2">
                        <input autoFocus value={cariBarang.q} onChange={(e) => setCariBarang({ item: i.key, q: e.target.value })}
                          placeholder="Ketik nama barang / NB" className={`${input} w-full`} />
                        <div className="border border-gray-200 rounded-lg mt-1 max-h-48 overflow-auto bg-white">
                          {hasilCariBarang.map((p) => (
                            <button key={p.id} onClick={() => pilihBarang(b.key, i, p)}
                              className="block w-full text-left px-3 py-2 text-sm hover:bg-blue-50 border-b border-gray-100">
                              {p.nama_barang} <span className="text-xs text-gray-500">· NB {p.nomor_barang} · stok {p.stok ?? 0}</span>
                            </button>
                          ))}
                          <button onClick={() => setCariBarang(null)} className="block w-full text-center px-3 py-2 text-xs text-gray-500">Batal</button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}

          <div className="text-xs text-gray-600 space-y-0.5">
            <p>{semuaItem.length} barang dari {blok.length} outlet.</p>
            {masalah.outlet > 0 && <p className="text-red-600">• {masalah.outlet} outlet belum dipilih</p>}
            {masalah.qty > 0 && <p className="text-red-600">• {masalah.qty} barang belum ada qty</p>}
            {masalah.tanggal > 0 && <p className="text-red-600">• Tanggal tidak boleh kosong / di masa depan</p>}
            {masalah.belum > 0 && <p className="text-orange-600">• {masalah.belum} barang belum teridentifikasi (boleh, atau pilih barang / tandai NSKU)</p>}
          </div>
          {error && <p className="text-sm text-red-600">❌ {error}</p>}
          <div className="grid grid-cols-2 gap-2">
            <button onClick={() => setBlok([])} className="px-4 py-2.5 rounded-lg border border-gray-300 text-gray-700 bg-white hover:bg-gray-50">← Ubah teks</button>
            <button onClick={posting} disabled={!bisaSimpan || menyimpan}
              className="px-4 py-2.5 rounded-lg bg-blue-600 text-white font-semibold hover:bg-blue-700 disabled:opacity-50">
              {menyimpan ? 'Menyimpan…' : `Posting ${semuaItem.length} ke RBK`}
            </button>
          </div>
        </>
      )}
      {error && blok.length === 0 && <p className="text-sm text-red-600">❌ {error}</p>}
    </div>
  );
}
