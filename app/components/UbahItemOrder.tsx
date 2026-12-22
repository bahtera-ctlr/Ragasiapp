'use client';

import { useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { computeDiscountRate } from '@/lib/cluster-discount';
import { jenisOrderDariItems, LABEL_ORDER_PROMO } from '@/lib/promo';

/** Barang katalog yang dibutuhkan untuk menghitung harga & diskon */
type Barang = {
  id: string;
  nama_barang: string;
  harga_jual_ragasi: number | null;
  stok: number | null;
  golongan_barang: string | null;
  program: string | null;
  isi_box: number | null;
  satuan: string | null;
};

type ItemOrder = {
  product_id?: string | null;
  product_name?: string;
  quantity?: number;
  qty?: number;
  price?: number;
  discount?: number;
  is_custom?: boolean;
  [key: string]: unknown;
};

type Baris = {
  key: string;
  productId: string | null;
  nama: string;
  price: number;
  discount: number;
  qty: number;
  /** Nilai awal di order (null = barang baru ditambahkan) */
  awal: { qty: number; discount: number } | null;
};

type Props = {
  invoice: {
    id: string;
    amount?: number;
    outlet?: { name?: string; cluster?: string } | null;
    items?: ItemOrder[] | unknown;
  };
  onClose: () => void;
  onSaved: (pesan: string) => void;
};

const KOLOM_BARANG = 'id, nama_barang, harga_jual_ragasi, stok, golongan_barang, program, isi_box, satuan';
const rupiah = (n: number) => `Rp ${Math.round(n).toLocaleString('id-ID')}`;
const net = (b: Baris) => b.price * (1 - b.discount / 100) * b.qty;

function bacaItems(items: unknown): ItemOrder[] {
  if (Array.isArray(items)) return items as ItemOrder[];
  if (typeof items === 'string') {
    try { return JSON.parse(items); } catch { return []; }
  }
  return [];
}

export default function UbahItemOrder({ invoice, onClose, onSaved }: Props) {
  const itemsAwal = useMemo(() => bacaItems(invoice.items), [invoice.items]);
  // Order promo (TP/FL): hanya barang jenis itu, diskon skema promo (= skema Cluster 3)
  const promo = useMemo(() => jenisOrderDariItems(itemsAwal), [itemsAwal]);
  const clusterOutlet = invoice.outlet?.cluster ?? null;
  const cluster = promo ? 'C3' : clusterOutlet;

  const [baris, setBaris] = useState<Baris[]>(() =>
    itemsAwal.map((it, i) => {
      const qty = Number(it.quantity ?? it.qty ?? 0);
      const discount = Number(it.discount ?? 0);
      return {
        key: `a${i}`,
        productId: it.product_id || null,
        nama: it.product_name || '-',
        price: Number(it.price ?? 0),
        discount,
        qty,
        awal: { qty, discount },
      };
    })
  );
  const [katalog, setKatalog] = useState<Map<string, Barang>>(new Map());
  const [memuat, setMemuat] = useState(() => itemsAwal.some((it) => it.product_id));
  const [cari, setCari] = useState('');
  const [hasilCari, setHasilCari] = useState<Barang[]>([]);
  const [mencari, setMencari] = useState(false);
  const [menyimpan, setMenyimpan] = useState(false);
  const [galat, setGalat] = useState<string | null>(null);

  // Qty awal per barang di order ini (stok yang "dipegang" order ini)
  const qtyAwalPerBarang = useMemo(() => {
    const m = new Map<string, number>();
    for (const it of itemsAwal) {
      if (it.product_id) m.set(it.product_id, (m.get(it.product_id) ?? 0) + Number(it.quantity ?? it.qty ?? 0));
    }
    return m;
  }, [itemsAwal]);

  // Muat data katalog untuk barang yang sudah ada di order
  useEffect(() => {
    const ids = [...qtyAwalPerBarang.keys()];
    if (ids.length === 0) return;
    supabase.from('products').select(KOLOM_BARANG).in('id', ids).then(({ data, error }) => {
      if (error) setGalat('Gagal memuat data barang: ' + error.message);
      setKatalog(new Map(((data ?? []) as Barang[]).map((b) => [b.id, b])));
      setMemuat(false);
    });
  }, [qtyAwalPerBarang]);

  // Cari barang untuk ditambahkan (hanya yang punya harga & stok ready)
  useEffect(() => {
    const kata = cari.trim().split(/\s+/).filter((k) => k.length >= 2);
    if (kata.length === 0) return;
    const t = setTimeout(async () => {
      setMencari(true);
      let q = supabase.from('products').select(KOLOM_BARANG).gt('harga_jual_ragasi', 0).gt('stok', 0);
      if (promo === 'TP') q = q.ilike('program', 'TP');
      if (promo === 'FL') q = q.ilike('flash_sale', 'FL');
      for (const k of kata) q = q.ilike('nama_barang', `%${k.replace(/[%_,()]/g, '')}%`);
      const { data } = await q.order('nama_barang').limit(20);
      setHasilCari((data ?? []) as Barang[]);
      setMencari(false);
    }, 300);
    return () => clearTimeout(t);
  }, [cari, promo]);

  /** Stok yang boleh dipakai order ini = stok gudang + jumlah yang sudah dipegang order ini */
  const stokMaks = (productId: string) =>
    Math.max(0, Number(katalog.get(productId)?.stok ?? 0)) + (qtyAwalPerBarang.get(productId) ?? 0);

  /** Diskon sesuai cluster outlet. Barang lama dengan jumlah tidak berubah tetap memakai diskon awal. */
  const diskonUntuk = (b: Baris, qty: number) => {
    if (b.awal && qty === b.awal.qty) return b.awal.discount;
    const p = b.productId ? katalog.get(b.productId) : null;
    if (!p) return b.discount;
    return computeDiscountRate(cluster, p.golongan_barang, p.program, b.price * qty, {
      qty, isiBox: p.isi_box, satuan: p.satuan,
    });
  };

  const ubahQty = (key: string, qtyBaru: number) => {
    setGalat(null);
    setBaris((prev) => prev.map((b) => {
      if (b.key !== key || !b.productId) return b;
      const qty = Math.max(1, Math.min(Math.floor(qtyBaru) || 1, stokMaks(b.productId)));
      return { ...b, qty, discount: diskonUntuk(b, qty) };
    }));
  };

  const hapus = (key: string) => setBaris((prev) => prev.filter((b) => b.key !== key));

  const tambah = (p: Barang) => {
    setGalat(null);
    setCari('');
    setHasilCari([]);
    setKatalog((prev) => new Map(prev).set(p.id, p));
    setBaris((prev) => {
      const ada = prev.find((b) => b.productId === p.id);
      const maks = Math.max(0, Number(p.stok ?? 0)) + (qtyAwalPerBarang.get(p.id) ?? 0);
      if (ada) {
        const qty = Math.min(ada.qty + 1, maks);
        return prev.map((b) => (b.key === ada.key ? { ...b, qty, discount: hitungDiskon(p, b, qty) } : b));
      }
      const baru: Baris = { key: `b${Date.now()}`, productId: p.id, nama: p.nama_barang, price: Number(p.harga_jual_ragasi ?? 0), discount: 0, qty: 1, awal: null };
      return [...prev, { ...baru, discount: hitungDiskon(p, baru, 1) }];
    });
  };

  // Versi diskonUntuk yang memakai data barang langsung (katalog di state belum tentu terbarui)
  const hitungDiskon = (p: Barang, b: Baris, qty: number) =>
    b.awal && qty === b.awal.qty
      ? b.awal.discount
      : computeDiscountRate(cluster, p.golongan_barang, p.program, b.price * qty, { qty, isiBox: p.isi_box, satuan: p.satuan });

  const totalAwal = Number(invoice.amount ?? 0);
  const totalBaru = baris.reduce((s, b) => s + net(b), 0);
  const selisih = totalBaru - totalAwal;
  const adaBarangKatalog = baris.some((b) => b.productId);

  const dihapus = useMemo(
    () => itemsAwal.filter((_, i) => !baris.some((b) => b.key === `a${i}`)),
    [itemsAwal, baris]
  );
  const berubah = dihapus.length > 0 || baris.some((b) => !b.awal || b.qty !== b.awal.qty);

  const simpan = async () => {
    if (!berubah || !adaBarangKatalog) return;
    const ringkas = [
      ...baris.filter((b) => !b.awal).map((b) => `+ ${b.nama} x ${b.qty}`),
      ...baris.filter((b) => b.awal && b.qty !== b.awal.qty).map((b) => `• ${b.nama}: ${b.awal!.qty} → ${b.qty}`),
      ...dihapus.map((it) => `− ${it.product_name} (dihapus)`),
    ].join('\n');
    if (!window.confirm(`Simpan perubahan barang?\n\n${ringkas}\n\nTotal: ${rupiah(totalAwal)} → ${rupiah(totalBaru)}`)) return;

    setMenyimpan(true);
    setGalat(null);
    const p_items = baris.map((b) => {
      const asli = b.key.startsWith('a') ? itemsAwal[Number(b.key.slice(1))] : null;
      return {
        ...(asli ?? {}),
        product_id: b.productId,
        product_name: b.nama,
        quantity: b.qty,
        price: b.price,
        discount: b.discount,
        is_custom: !b.productId,
        subtotal: net(b),
        ...(promo && b.productId ? { promo } : {}),
      };
    });
    const { error } = await supabase.rpc('ubah_item_order', { p_invoice_id: invoice.id, p_items });
    setMenyimpan(false);
    if (error) {
      setGalat(
        /function .*ubah_item_order|Could not find the function/i.test(error.message)
          ? 'Fitur belum aktif di database: jalankan file database/order-ubah-item-dan-stok-reject.sql di Supabase SQL Editor.'
          : error.message
      );
      return;
    }
    onSaved(`Barang order ${invoice.outlet?.name ?? ''} diperbarui. Total baru ${rupiah(totalBaru)}.`);
  };

  return (
    <div className="fixed inset-0 bg-black/60 flex items-end sm:items-center justify-center z-50" role="dialog" aria-modal="true" aria-label="Ubah item order">
      <div className="bg-gray-900 border-t sm:border border-gray-800 rounded-t-2xl sm:rounded-2xl w-full sm:max-w-2xl flex flex-col max-h-[92dvh]">
        <div className="px-4 sm:px-6 pt-4 pb-3 border-b border-gray-800">
          <h2 className="text-lg font-bold text-white">± Item Order</h2>
          <p className="text-sm text-gray-400">
            {invoice.outlet?.name || '-'} · Cluster {clusterOutlet || '-'} · harga & diskon dihitung otomatis
            {promo && <span className={`ml-2 px-1.5 py-0.5 rounded text-xs font-bold text-white ${promo === 'TP' ? 'bg-orange-600' : 'bg-red-600'}`}>{LABEL_ORDER_PROMO[promo]}</span>}
          </p>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 py-4 space-y-4">
          {/* Tambah barang */}
          <div>
            <label htmlFor="ubah-cari" className="block text-sm font-semibold text-white mb-1">Tambah barang</label>
            <input
              id="ubah-cari"
              type="search"
              value={cari}
              onChange={(e) => setCari(e.target.value)}
              placeholder={promo ? `Ketik nama barang ${promo} (stok ready)...` : "Ketik nama barang (stok ready)..."}
              className="w-full min-h-11 bg-gray-800 border border-gray-700 rounded-lg px-3 text-white placeholder-gray-500 focus:outline-none focus:border-blue-500"
            />
            {cari.trim().length >= 2 && (
              <div className="mt-1 max-h-60 overflow-y-auto rounded-lg border border-gray-700 divide-y divide-gray-800">
                {mencari ? (
                  <div className="px-3 py-2 text-sm text-gray-400">Mencari...</div>
                ) : hasilCari.length === 0 ? (
                  <div className="px-3 py-2 text-sm text-gray-400">Barang tidak ditemukan atau stok kosong</div>
                ) : hasilCari.map((p) => (
                  <button key={p.id} type="button" onClick={() => tambah(p)} className="block w-full text-left px-3 py-2 hover:bg-gray-800">
                    <span className="block text-sm font-semibold text-white">{p.nama_barang}</span>
                    <span className="block text-xs text-gray-400">
                      {rupiah(Number(p.harga_jual_ragasi ?? 0))}{p.satuan ? `/${p.satuan}` : ''} · stok {Number(p.stok ?? 0).toLocaleString('id-ID')}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Daftar barang */}
          {memuat ? (
            <div className="text-sm text-gray-400">Memuat barang...</div>
          ) : (
            <ul className="space-y-2">
              {baris.map((b) => {
                const maks = b.productId ? stokMaks(b.productId) : b.qty;
                const label = !b.awal ? 'BARU' : b.qty !== b.awal.qty ? 'DIUBAH' : null;
                return (
                  <li key={b.key} className={`rounded-lg border p-3 ${label === 'BARU' ? 'border-green-700 bg-green-950/30' : label ? 'border-blue-700 bg-blue-950/30' : 'border-gray-800 bg-gray-800/40'}`}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-white break-words">
                          {b.nama}
                          {label && <span className={`ml-2 px-1.5 py-0.5 rounded text-[10px] font-bold ${label === 'BARU' ? 'bg-green-700' : 'bg-blue-700'} text-white`}>{label}</span>}
                        </div>
                        <div className="text-xs text-gray-400">
                          {rupiah(b.price)}{b.discount > 0 ? ` − ${b.discount.toLocaleString('id-ID')}%` : ''}
                          {b.awal && b.qty !== b.awal.qty && ` · awal ${b.awal.qty.toLocaleString('id-ID')}`}
                          {b.productId && ` · maks ${maks.toLocaleString('id-ID')}`}
                        </div>
                      </div>
                      <div className="text-sm font-semibold text-white whitespace-nowrap">{rupiah(net(b))}</div>
                    </div>
                    {b.productId ? (
                      <div className="mt-2 flex items-center gap-2">
                        <button type="button" aria-label={`Kurangi ${b.nama}`} onClick={() => ubahQty(b.key, b.qty - 1)} disabled={b.qty <= 1}
                          className="w-11 h-11 rounded-lg bg-gray-700 text-white text-xl font-bold disabled:opacity-40">−</button>
                        <input
                          type="number" inputMode="numeric" min={1} max={maks} value={b.qty}
                          aria-label={`Jumlah ${b.nama}`}
                          onChange={(e) => ubahQty(b.key, Number(e.target.value))}
                          className="w-20 h-11 bg-gray-800 border border-gray-700 rounded-lg text-center text-white"
                        />
                        <button type="button" aria-label={`Tambah ${b.nama}`} onClick={() => ubahQty(b.key, b.qty + 1)} disabled={b.qty >= maks}
                          className="w-11 h-11 rounded-lg bg-gray-700 text-white text-xl font-bold disabled:opacity-40">+</button>
                        <button type="button" onClick={() => hapus(b.key)}
                          className="ml-auto min-h-11 px-3 rounded-lg border border-red-700 text-red-300 text-sm font-semibold hover:bg-red-950">Hapus</button>
                      </div>
                    ) : (
                      <div className="mt-1 text-xs text-gray-500">Tidak bisa diubah dari sini</div>
                    )}
                  </li>
                );
              })}
              {dihapus.map((it, i) => (
                <li key={`h${i}`} className="rounded-lg border border-red-900 bg-red-950/30 p-3 text-sm text-red-300 line-through">
                  {it.product_name} × {Number(it.quantity ?? it.qty ?? 0).toLocaleString('id-ID')}
                </li>
              ))}
            </ul>
          )}
          {!adaBarangKatalog && !memuat && (
            <p className="text-sm text-yellow-400">Order minimal berisi 1 barang. Untuk membatalkan seluruh order, minta Keuangan me-reject invoice.</p>
          )}
          {galat && <p className="rounded-lg bg-red-950 border border-red-800 px-3 py-2 text-sm text-red-200">{galat}</p>}
        </div>

        <div className="px-4 sm:px-6 py-3 border-t border-gray-800 pb-[max(0.75rem,env(safe-area-inset-bottom))] space-y-3">
          <div className="flex justify-between items-baseline text-sm">
            <span className="text-gray-400">Total {rupiah(totalAwal)} →</span>
            <span className="text-right">
              <span className="text-xl font-bold text-white">{rupiah(totalBaru)}</span>
              {Math.round(selisih) !== 0 && (
                <span className={`block text-xs ${selisih > 0 ? 'text-green-400' : 'text-red-400'}`}>
                  {selisih > 0 ? '+' : '−'}{rupiah(Math.abs(selisih))}
                </span>
              )}
            </span>
          </div>
          <div className="flex gap-3">
            <button type="button" onClick={onClose} disabled={menyimpan} className="flex-1 min-h-11 rounded-lg bg-gray-700 hover:bg-gray-600 text-white font-medium">Batal</button>
            <button type="button" onClick={simpan} disabled={menyimpan || !berubah || !adaBarangKatalog || memuat}
              className="flex-1 min-h-11 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:bg-gray-600 text-white font-semibold">
              {menyimpan ? 'Menyimpan...' : 'Simpan'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
