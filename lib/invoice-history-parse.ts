/**
 * Pembaca satu baris CSV histori faktur (ekspor Zahir).
 *
 * Contoh baris Zahir:
 *   Tgl = "01/07/26"  (DD/MM/YY)
 *   Bln = "26,07"     (YY,MM — Excel menulis Oktober sebagai "26,1")
 *   NB  = "100068"    (sama dengan products.nomor_barang)
 *   Penjualan = " 280.000 " (titik = pemisah ribuan)
 */
import type { InvoiceHistory } from './discount-requests';

/** Angka format Indonesia: "1.275.000" → 1275000, "5,5" → 5.5 */
export function parseIndoNumber(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const s = raw.trim().replace(/[^\d.,-]/g, '');
  if (!s) return undefined;
  const n = parseFloat(s.replace(/\./g, '').replace(',', '.'));
  return isNaN(n) ? undefined : n;
}

function isValidYmd(y: number, m: number, d: number): boolean {
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const ymd = (y: number, m: number, d: number) =>
  `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

/**
 * Kolom Bln → angka YYMM (contoh 2607).
 * "26,07" → 2607, "26,1" → 2610 (Oktober), "2607" → 2607.
 * Nilai tahun saja ("26") dikembalikan apa adanya seperti perilaku lama.
 */
export function parseZahirBln(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const s = raw.trim();
  const sep = s.match(/^(\d{2})[.,](\d{1,2})$/);
  if (sep) {
    const yy = parseInt(sep[1], 10);
    // Excel membuang angka nol di belakang: 26,10 tampil sebagai "26,1"
    const mm = parseInt(sep[2].padEnd(2, '0'), 10);
    return mm >= 1 && mm <= 12 ? yy * 100 + mm : undefined;
  }
  const digits = s.replace(/\s/g, '');
  if (/^\d{4}$/.test(digits)) {
    const n = parseInt(digits, 10);
    const mm = n % 100;
    return mm >= 1 && mm <= 12 ? n : undefined;
  }
  if (/^\d{1,2}$/.test(digits)) {
    const n = parseInt(digits, 10);
    return n > 0 ? n : undefined;
  }
  return undefined;
}

/**
 * Kolom Tgl → "YYYY-MM-DD", atau null jika tidak bisa dibaca.
 * Mendukung: 2026-07-01, 01/07/26, 1/7/2026, 01-07-2026, 01.07.26,
 * dan nomor seri tanggal Excel (contoh 46204).
 * blnYYMM dipakai untuk memastikan urutan hari/bulan tidak tertukar.
 */
export function parseZahirDate(raw: string | undefined, blnYYMM?: number): string | null {
  if (!raw) return null;
  const s = raw.trim();

  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) {
    const [y, m, d] = [+iso[1], +iso[2], +iso[3]];
    return isValidYmd(y, m, d) ? ymd(y, m, d) : null;
  }

  const dmy = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/);
  if (dmy) {
    let d = +dmy[1];
    let m = +dmy[2];
    const y = dmy[3].length === 2 ? 2000 + +dmy[3] : +dmy[3];
    // Jika bulan dari Bln tidak cocok tapi cocok bila ditukar, berarti formatnya MM/DD
    if (blnYYMM && blnYYMM >= 100) {
      const blnMonth = blnYYMM % 100;
      if (m !== blnMonth && d === blnMonth && m <= 31 && isValidYmd(y, d, m)) {
        [d, m] = [m, d];
      }
    }
    return isValidYmd(y, m, d) ? ymd(y, m, d) : null;
  }

  // Nomor seri Excel (hari sejak 1899-12-30)
  if (/^\d{5}$/.test(s)) {
    const serial = +s;
    if (serial > 36000 && serial < 73000) {
      const dt = new Date(Date.UTC(1899, 11, 30) + serial * 86400000);
      return ymd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
    }
  }

  return null;
}

/** Kolom NB → kode barang. Nilai rusak dari Excel (contoh "1E+05") diabaikan. */
export function parseNomorBarang(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const s = raw.trim();
  if (!s || /e\+/i.test(s)) return undefined;
  return s;
}

export type InvoiceRowResult =
  | { ok: true; record: InvoiceHistory; tglFromBln: boolean }
  | { ok: false; reason: string };

/**
 * Ubah satu baris (lewat fungsi pembaca kolom) menjadi record invoice_history.
 * Baris ditolak bila tanggal DAN bulan sama-sama tidak terbaca —
 * tidak lagi diisi tanggal hari ini secara diam-diam.
 */
export function buildInvoiceHistoryRecord(get: (field: string) => string | undefined): InvoiceRowResult {
  const blnRaw = parseZahirBln(get('bln'));
  let tgl = parseZahirDate(get('tgl'), blnRaw);
  let tglFromBln = false;

  // Bln lengkap (YYMM) bila memungkinkan; jika kosong, ambil dari tanggal
  let bln = blnRaw;
  if ((bln === undefined || bln < 100) && tgl) {
    bln = (parseInt(tgl.slice(2, 4), 10) * 100) + parseInt(tgl.slice(5, 7), 10);
  }

  if (!tgl) {
    if (bln !== undefined && bln >= 100) {
      tgl = ymd(2000 + Math.floor(bln / 100), bln % 100, 1);
      tglFromBln = true;
    } else {
      return { ok: false, reason: `Tanggal tidak terbaca: "${get('tgl') ?? ''}"` };
    }
  }

  const noOutletRaw = get('no_outlet');
  const noOutlet = noOutletRaw ? parseInt(noOutletRaw, 10) : NaN;
  const noFaktur = parseIndoNumber(get('no_faktur'));

  const record: InvoiceHistory = {
    gudang: get('gudang'),
    no_faktur: noFaktur !== undefined ? Math.round(noFaktur) : undefined,
    salesman: get('salesman'),
    no_outlet: isNaN(noOutlet) ? undefined : noOutlet,
    outlet_name: get('outlet_name'),
    nomor_barang: parseNomorBarang(get('nomor_barang')),
    nama_barang: get('nama_barang') || '',
    tgl,
    qty: get('qty'),
    sat: get('sat'),
    disc: parseIndoNumber(get('disc')),
    dpp: parseIndoNumber(get('dpp')),
    penjualan: parseIndoNumber(get('penjualan')),
    bln,
    principle: get('principle'),
    komposisi: get('komposisi'),
    me: get('me'),
    lh_lb: get('lh_lb'),
    created_at: new Date().toISOString(),
  };

  return { ok: true, record, tglFromBln };
}
