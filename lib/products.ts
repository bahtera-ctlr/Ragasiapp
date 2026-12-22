import { supabase } from './supabase';

export interface StagingProduct {
  nomor_barang: string;
  golongan_barang?: string;
  program?: string;
  bobot_poin?: number;
  nama_barang: string;
  komposisi?: string;
  principle?: string;
  satuan?: string;
  harga_jual_ragasi?: number;
  stok?: number;
  isi_box?: number;
  barang_fokus?: string;
  /** Tanda FL (Flash Sale), dari kolom "FL" di CSV */
  flash_sale?: string;
  nomor_terapi?: string;
  satuan_besar?: string;
}

/**
 * Helper function to parse number with Indonesian format support
 * Handles both "1.000,50" (Indonesian) and "1000.50" (English) and "-" or empty
 */
function parseNumber(value: string | number | null | undefined): number | undefined {
  try {
    if (value === null || value === undefined || value === '' || value === '-') {
      return undefined;
    }
    
    const str = String(value).trim();
    if (!str || str === '-' || str === '') {
      return undefined;
    }
    
    // Simple approach: try to parse as is first
    let numStr = str.replace(/\s/g, '');
    
    // If has both comma and dot, figure out which is decimal separator
    if (numStr.includes(',') && numStr.includes('.')) {
      const lastComma = numStr.lastIndexOf(',');
      const lastDot = numStr.lastIndexOf('.');
      if (lastComma > lastDot) {
        // Comma is decimal separator (Indonesian: 1.234,56)
        numStr = numStr.substring(0, lastDot).replace(/\./g, '') + numStr.substring(lastDot).replace('.', '').replace(',', '.');
      }
    } else if (/^-?\d{1,3}(\.\d{3})+$/.test(numStr)) {
      // Hanya titik dengan kelompok 3 digit -> pemisah ribuan Indonesia ("1.081" = 1081)
      numStr = numStr.replace(/\./g, '');
    } else if (numStr.includes(',')) {
      // Only has comma - check if looks like decimal or thousands
      const afterComma = numStr.split(',')[1];
      if (afterComma && afterComma.length <= 2) {
        // Probably decimal separator
        numStr = numStr.replace(',', '.');
      }
      // else keep as is, will get stripped below
    }
    
    // Remove any remaining non-numeric characters except decimal point
    numStr = numStr.replace(/[^\d.-]/g, '');
    
    const result = parseFloat(numStr);
    return isNaN(result) ? undefined : result;
  } catch (e) {
    console.warn('parseNumber error:', e, 'for value:', value);
    return undefined;
  }
}

/**
 * Ganti seluruh data barang dengan isi file.
 *
 * Cara kerja (aman untuk ribuan barang):
 * 1. Upsert per batch berdasarkan nomor_barang (NB): barang yang sudah ada
 *    di-update (id tetap, jadi data terkait tidak ikut terhapus), barang baru
 *    di-insert.
 * 2. Setelah semua berhasil, hapus barang yang NB-nya tidak ada di file.
 *
 * Dulu: ambil id lalu hapus semua -> Supabase hanya mengembalikan maks 1000
 * baris per query, jadi sisa barang lama tidak terhapus dan insert gagal
 * "duplicate key ... products_nomor_barang_key". Kalau gagal di tengah,
 * tabel juga bisa tertinggal setengah kosong. Cara baru menghindari keduanya.
 */
export async function uploadStagingProducts(products: StagingProduct[]) {
  try {
    if (products.length === 0) {
      return { error: 'File tidak berisi data barang' };
    }

    const BATCH_SIZE = 500;
    let rowsToUpsert: StagingProduct[] | Omit<StagingProduct, 'isi_box'>[] = products;

    for (let i = 0; i < rowsToUpsert.length; i += BATCH_SIZE) {
      const batch = rowsToUpsert.slice(i, i + BATCH_SIZE);
      const { error: upsertError } = await supabase
        .from('products')
        .upsert(batch, { onConflict: 'nomor_barang' });

      if (upsertError) {
        const errMsg = upsertError.message || upsertError.details || upsertError.hint || JSON.stringify(upsertError);
        console.error('Upsert error detail:', { message: upsertError.message, code: upsertError.code, details: upsertError.details, hint: upsertError.hint });

        // Jika kolom isi_box belum ada di database, mulai ulang dari batch pertama tanpa isi_box
        if (errMsg.includes('isi_box') && i === 0) {
          console.warn('Kolom isi_box belum ada di database. Upload tanpa isi_box...');
          rowsToUpsert = products.map(({ isi_box: _omit, ...rest }) => rest);
          i = -BATCH_SIZE;
          continue;
        }
        if (/flash_sale/.test(errMsg)) {
          return { error: 'Kolom FL belum ada di database. Jalankan dulu file database/barang-promo.sql di Supabase SQL Editor, lalu upload ulang.' };
        }
        if (/barang_fokus|nomor_terapi|satuan_besar/.test(errMsg)) {
          return { error: 'Kolom BF / NOT / Sat B belum ada di database. Jalankan dulu file database/add-product-bf-not-satb.sql di Supabase SQL Editor, lalu upload ulang.' };
        }
        const done = Math.min(i, products.length);
        return { error: `Gagal mengupload data barang (${done} dari ${products.length} barang sudah tersimpan, data lama tidak dihapus): ${errMsg}` };
      }
    }

    // Ambil semua barang di database per halaman (maks 1000 per query)
    const keepNb = new Set(products.map(p => p.nomor_barang));
    const toDelete: string[] = [];
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase
        .from('products')
        .select('id, nomor_barang')
        .order('id', { ascending: true })
        .range(from, from + PAGE - 1);
      if (error) {
        return { error: `Data baru tersimpan, tapi gagal membaca barang lama untuk dihapus: ${error.message}` };
      }
      if (!data || data.length === 0) break;
      for (const row of data) {
        if (!keepNb.has(row.nomor_barang)) toDelete.push(row.id);
      }
      if (data.length < PAGE) break;
    }

    for (let i = 0; i < toDelete.length; i += 100) {
      const { error: deleteError } = await supabase
        .from('products')
        .delete()
        .in('id', toDelete.slice(i, i + 100));
      if (deleteError) {
        return { error: `Data baru tersimpan, tapi gagal menghapus barang yang tidak ada di file: ${deleteError.message}` };
      }
    }

    return { data: products, removed: toDelete.length, error: null };
  } catch (err) {
    console.error('Unexpected error:', err);
    return { error: String(err) };
  }
}

/**
 * Pecah isi CSV menjadi baris & sel. Mendukung sel ber-tanda kutip yang berisi
 * pemisah, tanda kutip ganda ("") dan baris baru (nama barang 2 baris dari Excel).
 */
function splitCsv(content: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (inQuotes) {
      if (ch === '"') {
        if (content[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell.trim() === '') {
      inQuotes = true;
      cell = '';
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && content[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** Teks sel: spasi ganda / baris baru dirapikan; "-", "#N/A", "####" dianggap kosong. */
function cleanText(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const v = value.replace(/\s+/g, ' ').trim();
  if (!v || v === '-' || v.toUpperCase() === '#N/A' || /^#+$/.test(v)) return undefined;
  return v;
}

/**
 * Parse CSV Data Barang (export Zahir)
 * Format: NB; GOL; TP; BF; Point; Nama Barang; NOT; Komposisi; Principal; Sat K; HJR; STOCK; Sat B; ISI
 * Format lama (PRO, POIN, Principle, Sat, Stok) tetap dikenali.
 * Pemisah dideteksi otomatis (titik koma, tab, koma).
 */
export function parseCsvData(csvContent: string): { data: StagingProduct[]; error?: string; duplicatesRemoved?: number } {
  try {
    const content = csvContent.replace(/^﻿/, '');
    const headerLine = content.split(/\r?\n/)[0] || '';

    let delimiter = ',';
    if (headerLine.includes('\t')) {
      delimiter = '\t';
    } else if (headerLine.includes(';')) {
      delimiter = ';';
    }

    const rows = splitCsv(content, delimiter).filter(r => r.some(c => c.trim() !== ''));
    if (rows.length < 2) {
      return { data: [], error: 'File minimal harus memiliki header dan 1 baris data' };
    }

    const headers = rows[0].map(h => h.replace(/\s+/g, ' ').trim().toLowerCase());
    // Cari per nama sesuai urutan prioritas (nama pertama paling diutamakan),
    // supaya kolom lain yang mirip tidak ikut terbaca.
    const col = (...names: string[]) => {
      for (const n of names) {
        const i = headers.indexOf(n);
        if (i !== -1) return i;
      }
      return -1;
    };

    const nbIdx = col('nb', 'nomor barang', 'no barang', 'nomor_barang');
    const golIdx = col('gol', 'golongan', 'golongan barang', 'golongan_barang');
    const tpIdx = col('tp', 'target product', 'pro', 'program');
    const bfIdx = col('bf', 'barang fokus', 'barang_fokus');
    // Kolom FL tidak wajib: bila tidak ada di file, tanda FL lama dibiarkan
    const flIdx = col('fl', 'flash sale', 'flash_sale');
    const poinIdx = col('point', 'poin', 'bobot poin', 'bobot_poin');
    const namaIdx = col('nama barang', 'nama_barang', 'nama');
    const notIdx = col('not', 'nomor terapi', 'number of terapi', 'nomor_terapi');
    const komposisiIdx = col('komposisi');
    const principleIdx = col('principal', 'principle', 'pabrikan');
    const satKIdx = col('sat k', 'satuan kecil', 'sat', 'satuan', 'satuan harga', 'satuan_harga');
    const hjrIdx = col('hjr', 'harga jual ragasi', 'harga_jual_ragasi');
    const stokIdx = col('stock', 'stok', 'qty');
    const satBIdx = col('sat b', 'satuan besar', 'satuan_besar');
    const isiIdx = col('isi', 'isi box', 'isi_box');

    if (nbIdx === -1 || namaIdx === -1) {
      return {
        data: [],
        error: `File harus memiliki kolom: NB dan Nama Barang. Kolom ditemukan: ${headers.join(', ')}`
      };
    }

    const get = (cells: string[], idx: number) => (idx === -1 ? undefined : cleanText(cells[idx]));
    const products: StagingProduct[] = [];

    for (let i = 1; i < rows.length; i++) {
      const cells = rows[i];
      const nomorBarang = get(cells, nbIdx);
      const namaBarang = get(cells, namaIdx);
      if (!nomorBarang || !namaBarang) continue;

      const stokRaw = stokIdx !== -1 ? parseNumber(cells[stokIdx]) : undefined;
      const isiRaw = isiIdx !== -1 ? parseNumber(cells[isiIdx]) : undefined;

      products.push({
        nomor_barang: nomorBarang,
        golongan_barang: get(cells, golIdx),
        program: get(cells, tpIdx),
        barang_fokus: get(cells, bfIdx),
        ...(flIdx !== -1 ? { flash_sale: get(cells, flIdx) ?? '0' } : {}),
        bobot_poin: poinIdx !== -1 ? parseNumber(get(cells, poinIdx)) : undefined,
        nama_barang: namaBarang,
        nomor_terapi: get(cells, notIdx),
        komposisi: get(cells, komposisiIdx),
        principle: get(cells, principleIdx),
        satuan: get(cells, satKIdx),
        harga_jual_ragasi: hjrIdx !== -1 ? parseNumber(cells[hjrIdx]) : undefined,
        stok: stokIdx !== -1 ? Math.floor(stokRaw || 0) : undefined,
        satuan_besar: get(cells, satBIdx),
        isi_box: isiRaw !== undefined && isiRaw > 0 ? Math.round(isiRaw) : undefined,
      });
    }

    // Baris dengan NB yang sama bikin insert gagal (unique constraint), meski
    // tabel lama sudah dikosongkan — karena constraint juga berlaku di dalam
    // satu batch insert. Ambil kemunculan terakhir tiap NB (biasanya baris
    // paling bawah = data terbaru pada file master).
    const byNomorBarang = new Map<string, StagingProduct>();
    for (const product of products) {
      byNomorBarang.set(product.nomor_barang, product);
    }
    const dedupedProducts = Array.from(byNomorBarang.values());
    const duplicatesRemoved = products.length - dedupedProducts.length;

    return { data: dedupedProducts, duplicatesRemoved };
  } catch (err) {
    console.error('CSV parse error:', err);
    return { data: [], error: `Error parsing CSV: ${String(err)}` };
  }
}

/**
 * Parse Excel-like CSV data (from copy-paste dari Excel)
 */
export function parseExcelCsv(content: string): { data: StagingProduct[]; error?: string } {
  return parseCsvData(content);
}

/**
 * Get all products
 */
export async function getStagingProducts() {
  try {
    // Supabase membatasi maks 1000 baris per query -> ambil per halaman
    const all: Record<string, unknown>[] = [];
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase
        .from('products')
        .select('*')
        .order('nomor_barang', { ascending: true })
        .range(from, from + PAGE - 1);

      if (error) {
        console.error('Error fetching products:', error);
        return { error: error.message };
      }
      if (!data || data.length === 0) break;
      all.push(...data);
      if (data.length < PAGE) break;
    }

    return { data: all, error: null };
  } catch (err) {
    console.error('Unexpected error:', err);
    return { error: String(err) };
  }
}
