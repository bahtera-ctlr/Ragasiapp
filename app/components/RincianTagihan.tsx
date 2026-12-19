'use client';

import { useEffect, useMemo, useState } from 'react';
import { computeHariOverdue, type InvoiceAgingRow } from '@/lib/invoice-aging';

const tglPanjang = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
const tglPendek = (iso?: string) =>
  iso ? new Date(`${iso}T00:00:00`).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: '2-digit' }) : '-';
const angka = (n?: number) => Math.round(n ?? 0).toLocaleString('id-ID');

function ketTempo(iso?: string): string {
  const lewat = computeHariOverdue(iso);
  if (lewat === null || lewat < 0) return '';
  return lewat === 0 ? 'hari ini' : `lewat ${lewat} hari`;
}

type Isi = { outlet: string; nio?: string; sampai: string; rows: InvoiceAgingRow[]; total: number; dataPer: string };

/** Gambar rincian tagihan selebar layar HP; panjangnya mengikuti jumlah faktur. */
function gambarRincian({ outlet, nio, sampai, rows, total, dataPer }: Isi): HTMLCanvasElement {
  const L = 400, T = 16, BARIS = 34, SKALA = 3;
  const huruf = (px: number, tebal = false) => `${tebal ? '700 ' : ''}${px}px -apple-system, "Segoe UI", Roboto, Arial, sans-serif`;
  const canvas = document.createElement('canvas');
  const c = canvas.getContext('2d')!;

  // Nama outlet panjang dipecah per kata
  c.font = huruf(18, true);
  const namaBaris: string[] = [''];
  for (const kata of outlet.split(/\s+/)) {
    const coba = `${namaBaris[namaBaris.length - 1]} ${kata}`.trim();
    if (c.measureText(coba).width > L - 2 * T && namaBaris[namaBaris.length - 1]) namaBaris.push(kata);
    else namaBaris[namaBaris.length - 1] = coba;
  }
  const kepala = 58 + namaBaris.length * 22 + (nio ? 18 : 0) + 24;
  const tinggi = kepala + 30 + Math.max(1, rows.length) * BARIS + 54 + 48;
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
  kotak(0, 34, '#111827');
  tulis('PT. RAGASI', T, 23, huruf(14, true), '#ffffff');
  tulis('RINCIAN TAGIHAN', L - T, 23, huruf(12, true), '#ffffff', 'right');

  let y = 60;
  for (const n of namaBaris) { tulis(n, T, y, huruf(18, true), '#111827'); y += 22; }
  if (nio) { tulis(`NIO ${nio}`, T, y - 3, huruf(13), '#4b5563'); y += 18; }
  tulis(`Jatuh tempo s/d ${tglPanjang(sampai)}`, T, y, huruf(14, true), '#1d4ed8');

  y = kepala;
  kotak(y, 30, '#f3f4f6');
  tulis('No Faktur', T, y + 20, huruf(12, true), '#374151');
  tulis('Jatuh tempo', 122, y + 20, huruf(12, true), '#374151');
  tulis('Saldo (Rp)', L - T, y + 20, huruf(12, true), '#374151', 'right');
  y += 30;

  if (rows.length === 0) {
    tulis('Tidak ada faktur jatuh tempo.', L / 2, y + 22, huruf(14), '#4b5563', 'center');
    y += BARIS;
  }
  for (const r of rows) {
    const ket = ketTempo(r.tgl_japo);
    const lewat = ket.startsWith('lewat');
    if (lewat) kotak(y, BARIS, '#fef2f2');
    const warna = lewat ? '#b91c1c' : '#111827';
    tulis(r.no_faktur, T, y + 22, huruf(14), '#111827');
    const tgl = tglPendek(r.tgl_japo);
    tulis(tgl, 122, y + 22, huruf(14), warna);
    const lebarTgl = c.measureText(tgl).width;
    if (ket) tulis(ket, 122 + lebarTgl + 6, y + 22, huruf(11), warna);
    tulis(angka(r.saldo), L - T, y + 22, huruf(14, true), warna, 'right');
    c.fillStyle = '#e5e7eb'; c.fillRect(T, y + BARIS - 1, L - 2 * T, 1);
    y += BARIS;
  }

  kotak(y, 54, '#111827');
  tulis(`TOTAL ${rows.length} faktur`, T, y + 33, huruf(14, true), '#ffffff');
  tulis(`Rp ${angka(total)}`, L - T, y + 34, huruf(20, true), '#ffffff', 'right');
  y += 54;
  tulis(`Data per ${dataPer}.`, T, y + 20, huruf(11), '#4b5563');
  tulis('Pembayaran setelah waktu tersebut belum terhitung.', T, y + 35, huruf(11), '#4b5563');
  return canvas;
}

function teksRincian({ outlet, sampai, rows, total, dataPer }: Isi): string {
  const baris = rows.map((r, i) => {
    const ket = ketTempo(r.tgl_japo);
    return `${i + 1}. ${r.no_faktur} — ${tglPendek(r.tgl_japo)}${ket ? ` (${ket})` : ''} — Rp ${angka(r.saldo)}`;
  });
  return `*Rincian tagihan ${outlet}*\nJatuh tempo s/d ${tglPanjang(sampai)}\n\n${baris.join('\n') || 'Tidak ada faktur jatuh tempo.'}\n\n*TOTAL ${rows.length} faktur: Rp ${angka(total)}*\n_Data per ${dataPer}. Pembayaran setelah waktu tersebut belum terhitung._`;
}

/** Lembar rincian tagihan satu outlet, untuk dikirim ke outlet lewat WhatsApp. */
export default function RincianTagihan({ outlet, sampai, rows, dataPer, onTutup }: {
  outlet: string; sampai: string; rows: InvoiceAgingRow[]; dataPer: string; onTutup: () => void;
}) {
  const [gambar, setGambar] = useState<{ url: string; blob: Blob } | null>(null);
  const [pesan, setPesan] = useState<string | null>(null);

  const isi = useMemo<Isi>(() => ({
    outlet, sampai, dataPer, nio: rows[0]?.no_outlet,
    rows: [...rows].sort((a, b) => (a.tgl_japo ?? '').localeCompare(b.tgl_japo ?? '') || a.no_faktur.localeCompare(b.no_faktur)),
    total: rows.reduce((s, r) => s + (r.saldo ?? 0), 0),
  }), [outlet, sampai, rows, dataPer]);
  const teks = useMemo(() => teksRincian(isi), [isi]);

  useEffect(() => {
    let url = '';
    let batal = false;
    // Gambar disiapkan di awal: HP hanya mengizinkan "bagikan" tepat saat tombol ditekan
    gambarRincian(isi).toBlob((blob) => {
      if (batal) return;
      if (!blob) { setPesan('Gambar gagal dibuat. Pakai Copy Teks.'); return; }
      url = URL.createObjectURL(blob);
      setGambar({ url, blob });
    }, 'image/png');
    return () => { batal = true; if (url) URL.revokeObjectURL(url); };
  }, [isi]);

  const namaFile = `tagihan_${outlet.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '')}_sd_${sampai}.png`;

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

  function salin() {
    navigator.clipboard.writeText(teks).then(
      () => setPesan('Teks disalin. Tempel di WhatsApp.'),
      () => setPesan('Gagal menyalin teks.')
    );
  }

  return (
    <div className="fixed inset-0 z-[60] bg-black/70 flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" aria-label="Rincian tagihan">
      <div className="bg-white text-gray-900 w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl flex flex-col max-h-[96dvh]">
        <div className="flex items-center justify-between px-4 py-1.5 border-b border-gray-200">
          <h2 className="font-bold">Rincian Tagihan</h2>
          <button type="button" onClick={onTutup} aria-label="Tutup" className="h-10 w-10 rounded-lg text-xl text-gray-600 hover:bg-gray-100">✕</button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto bg-gray-200">
          {gambar
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={gambar.url} alt={teks} className="block w-full" />
            : <div className="py-16 text-center text-gray-600">Menyiapkan gambar...</div>}
        </div>
        <div className="px-4 pt-3 border-t border-gray-200 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {pesan && <p role="status" className="mb-2 text-sm text-center text-gray-700">{pesan}</p>}
          <div className="flex gap-2">
            <button type="button" onClick={salin} className="flex-1 min-h-12 rounded-lg border border-gray-300 font-semibold text-gray-800 hover:bg-gray-50">
              📋 Copy Teks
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
