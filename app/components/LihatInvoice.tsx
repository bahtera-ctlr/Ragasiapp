'use client';

import { useEffect, useMemo, useState } from 'react';
import { generateInvoicePDF, isBelumRelease, parseInvoiceItemsForPDF, formatOrderIdForPDF, formatDateForPDF } from '@/lib/invoice-pdf';
import { jenisOrderDariItems, LABEL_ORDER_PROMO } from '@/lib/promo';

/** Data invoice yang dibutuhkan (sama dengan generateInvoicePDF). */
export type InvoiceUntukLihat = Parameters<typeof generateInvoicePDF>[0];

type Baris = { nama: string; qty: number; harga: number; diskon: number; subtotal: number };

const rp = (n: number) => `Rp ${Math.round(n).toLocaleString('id-ID')}`;

function barisInvoice(invoice: InvoiceUntukLihat): Baris[] {
  return parseInvoiceItemsForPDF(invoice).map((it) => {
    const qty = Number(it.qty || it.quantity || 0);
    const harga = Number(it.price || it.harga || it.product?.price || it.customPrice || 0);
    const diskon = Number(it.discount || 0);
    return {
      nama: String(it.product_name || it.nama_barang || it.name || it.customName || it.product?.name || '-'),
      qty, harga, diskon,
      subtotal: Number(it.subtotal ?? qty * harga * (1 - diskon / 100)),
    };
  });
}

/** Gambar ringkasan invoice selebar layar HP; panjangnya mengikuti jumlah barang. */
function gambarInvoice(invoice: InvoiceUntukLihat, baris: Baris[]): HTMLCanvasElement {
  const L = 400, T = 16, SKALA = 3;
  const huruf = (px: number, tebal = false) => `${tebal ? '700 ' : ''}${px}px -apple-system, "Segoe UI", Roboto, Arial, sans-serif`;
  const canvas = document.createElement('canvas');
  const c = canvas.getContext('2d')!;
  const belum = isBelumRelease(invoice);
  const outlet = invoice.outlet || {};
  const promo = jenisOrderDariItems(invoice.items);

  const pecah = (teks: string, font: string, lebar: number): string[] => {
    c.font = font;
    const hasil: string[] = [''];
    for (const kata of teks.split(/\s+/)) {
      const coba = `${hasil[hasil.length - 1]} ${kata}`.trim();
      if (c.measureText(coba).width > lebar && hasil[hasil.length - 1]) hasil.push(kata);
      else hasil[hasil.length - 1] = coba;
    }
    return hasil;
  };

  const namaOutlet = pecah(String(outlet.name || '-'), huruf(18, true), L - 2 * T);
  const info: [string, string][] = [
    ['No. Order', formatOrderIdForPDF(invoice.order_id)],
    ['Tgl. Order', formatDateForPDF(invoice.released_at || invoice.order_created_at || invoice.created_at)],
    ['No. Faktur', invoice.faktur_number || '-'],
    ['NIO / ME', `${outlet.NIO || outlet.nio || '-'} / ${outlet.me || '-'}`],
    ['Status', promo ? LABEL_ORDER_PROMO[promo] : invoice.pb ? 'PB (Promo Bundling)' : 'Regular'],
  ];
  const teksQty = (b: Baris) => `× ${b.qty.toLocaleString('id-ID')}`;
  const namaBarang = baris.map((b, i) => {
    const n = pecah(`${i + 1}. ${b.nama}`, huruf(14, true), L - 2 * T);
    c.font = huruf(14, true);
    const sisa = c.measureText(`${n[n.length - 1]}  ${teksQty(b)}`).width;
    if (sisa > L - 2 * T) n.push(''); // qty tidak muat di baris terakhir nama → baris sendiri
    return n;
  });
  const tinggiBarang = namaBarang.map((n) => n.length * 18 + 26);

  const kepala = 34 + (belum ? 28 : 0) + 18 + namaOutlet.length * 22 + info.length * 19 + 10;
  const tinggi = kepala + 28 + tinggiBarang.reduce((s, h) => s + h, 0) + 54 + 40;
  canvas.width = L * SKALA;
  canvas.height = tinggi * SKALA;
  c.scale(SKALA, SKALA);
  c.textBaseline = 'alphabetic';

  const tulis = (s: string, x: number, y: number, font: string, warna: string, rata: CanvasTextAlign = 'left') => {
    c.font = font; c.fillStyle = warna; c.textAlign = rata;
    c.fillText(s, x, y);
  };
  const kotak = (y: number, h: number, warna: string) => { c.fillStyle = warna; c.fillRect(0, y, L, h); };

  kotak(0, tinggi, '#ffffff');
  kotak(0, 34, '#1d4ed8');
  tulis('PT. RAGASI', T, 23, huruf(14, true), '#ffffff');
  tulis('INVOICE', L - T, 23, huruf(13, true), '#ffffff', 'right');
  let y = 34;
  if (belum) {
    kotak(y, 28, '#fee2e2');
    tulis('BELUM RELEASE', T, y + 19, huruf(13, true), '#b91c1c');
    tulis('isi & harga masih dapat berubah', L - T, y + 19, huruf(11), '#b91c1c', 'right');
    y += 28;
  }
  y += 18;
  for (const n of namaOutlet) { y += 22; tulis(n, T, y - 4, huruf(18, true), '#111827'); }
  for (const [label, nilai] of info) {
    y += 19;
    tulis(label, T, y, huruf(13), '#6b7280');
    tulis(nilai, L - T, y, huruf(13, true), '#111827', 'right');
  }

  y = kepala;
  kotak(y, 28, '#eff6ff');
  tulis('Barang', T, y + 19, huruf(12, true), '#1d4ed8');
  tulis('Subtotal', L - T, y + 19, huruf(12, true), '#1d4ed8', 'right');
  y += 28;

  baris.forEach((b, i) => {
    let yy = y + 18;
    const nm = namaBarang[i];
    nm.forEach((n, k) => {
      tulis(n, T, yy, huruf(14, true), '#111827');
      if (k === nm.length - 1) {
        c.font = huruf(14, true);
        const x = n ? T + c.measureText(n).width + 8 : T;
        tulis(teksQty(b), x, yy, huruf(14, true), '#1d4ed8');
      }
      yy += 18;
    });
    const rincian = b.harga > 0 ? rp(b.harga) : '';
    if (rincian) tulis(rincian, T, yy + 1, huruf(13), '#111827');
    if (b.diskon > 0) {
      c.font = huruf(13);
      const lebar = rincian ? c.measureText(rincian).width + 8 : 0;
      tulis(`disk ${b.diskon.toLocaleString('id-ID')}%`, T + lebar, yy + 1, huruf(13, true), '#dc2626');
    }
    tulis(rp(b.subtotal), L - T, yy + 1, huruf(14, true), '#111827', 'right');
    y += tinggiBarang[i];
    c.fillStyle = '#e5e7eb'; c.fillRect(T, y - 1, L - 2 * T, 1);
  });

  const total = baris.reduce((s, b) => s + b.subtotal, 0);
  kotak(y, 54, '#1d4ed8');
  tulis(`TOTAL ${baris.length} item`, T, y + 33, huruf(14, true), '#ffffff');
  tulis(rp(total), L - T, y + 34, huruf(20, true), '#ffffff', 'right');
  y += 54;
  tulis('Terima kasih atas pesanan Anda 🙏', L / 2, y + 25, huruf(12), '#4b5563', 'center');
  return canvas;
}

/** Tampilan invoice berbentuk gambar: bisa dikirim ke outlet lewat WhatsApp, atau diunduh sebagai PDF. */
export default function LihatInvoice({ invoice, onTutup }: { invoice: InvoiceUntukLihat; onTutup: () => void }) {
  const [gambar, setGambar] = useState<{ url: string; blob: Blob } | null>(null);
  const [pesan, setPesan] = useState<string | null>(null);
  const baris = useMemo(() => barisInvoice(invoice), [invoice]);

  useEffect(() => {
    if (baris.length === 0) return;
    let url = '';
    let batal = false;
    // Gambar disiapkan di awal: HP hanya mengizinkan "bagikan" tepat saat tombol ditekan
    gambarInvoice(invoice, baris).toBlob((blob) => {
      if (batal) return;
      if (!blob) { setPesan('Gambar gagal dibuat. Pakai Download PDF.'); return; }
      url = URL.createObjectURL(blob);
      setGambar({ url, blob });
    }, 'image/png');
    return () => { batal = true; if (url) URL.revokeObjectURL(url); };
  }, [invoice, baris]);

  const outletNama = String(invoice.outlet?.name || 'outlet');
  const namaFile = `${isBelumRelease(invoice) ? 'BELUM_RELEASE_' : ''}invoice_${outletNama.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '')}_${formatOrderIdForPDF(invoice.order_id)}.png`;

  function simpan() {
    if (!gambar) return;
    const a = document.createElement('a');
    a.href = gambar.url;
    a.download = namaFile;
    a.click();
    setPesan('Gambar disimpan. Kirim dari Galeri atau folder Download.');
  }

  async function kirim() {
    if (!gambar) return;
    const file = new File([gambar.blob], namaFile, { type: 'image/png' });
    if (!navigator.canShare?.({ files: [file] })) { simpan(); return; }
    try {
      await navigator.share({ files: [file] });
    } catch (e) {
      // AbortError = pengguna menutup pilihan aplikasi; InvalidStateError = tombol ditekan dua kali
      if (!(e instanceof DOMException && ['AbortError', 'InvalidStateError'].includes(e.name))) simpan();
    }
  }

  return (
    <div className="fixed inset-0 z-[60] bg-black/70 flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" aria-label="Lihat invoice">
      <div className="bg-white text-gray-900 w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl flex flex-col max-h-[96dvh]">
        <div className="flex items-center justify-between px-4 py-1.5 border-b border-gray-200">
          <h2 className="font-bold truncate">Invoice {outletNama}</h2>
          <button type="button" onClick={onTutup} aria-label="Tutup" className="h-10 w-10 shrink-0 rounded-lg text-xl text-gray-600 hover:bg-gray-100">✕</button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto bg-gray-200">
          {baris.length === 0
            ? <div className="py-16 text-center text-gray-600">Invoice ini belum memiliki detail barang.</div>
            : gambar
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={gambar.url} alt={`Invoice ${outletNama}`} className="block w-full" />
            : <div className="py-16 text-center text-gray-600">Menyiapkan gambar...</div>}
        </div>
        <div className="px-4 pt-3 border-t border-gray-200 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {pesan && <p role="status" className="mb-2 text-sm text-center text-gray-700">{pesan}</p>}
          <div className="flex gap-2">
            <button type="button" onClick={() => generateInvoicePDF(invoice)} disabled={baris.length === 0} className="flex-1 min-h-12 rounded-lg border border-gray-300 font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-50">
              📥 Download PDF
            </button>
            <button type="button" onClick={kirim} disabled={!gambar} className="flex-1 min-h-12 rounded-lg bg-green-700 text-white font-semibold hover:bg-green-800 disabled:opacity-50">
              📤 Kirim Gambar
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
