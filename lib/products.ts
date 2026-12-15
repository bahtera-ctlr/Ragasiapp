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
 * Delete all existing products and insert new ones
 */
export async function uploadStagingProducts(products: StagingProduct[]) {
  try {
    const { data: existingData, error: fetchError } = await supabase
      .from('products')
      .select('id');
    
    if (fetchError) {
      console.error('Fetch error:', fetchError);
      return { error: `Gagal mengambil data lama: ${fetchError.message}` };
    }

    // Delete all existing products if any exist
    if (existingData && existingData.length > 0) {
      const ids = existingData.map(item => item.id);
      
      // Delete in batches (Supabase has limits)
      for (let i = 0; i < ids.length; i += 100) {
        const batch = ids.slice(i, i + 100);
        const { error: deleteError } = await supabase
          .from('products')
          .delete()
          .in('id', batch);
        
        if (deleteError) {
          console.error('Delete error:', deleteError);
          return { error: `Gagal menghapus data lama: ${deleteError.message}` };
        }
      }
    }

    if (products.length === 0) {
      return { data: [], error: null };
    }

    const BATCH_SIZE = 500;
    let rowsToInsert: StagingProduct[] | Omit<StagingProduct, 'isi_box'>[] = products;
    const allData: Record<string, unknown>[] = [];

    for (let i = 0; i < rowsToInsert.length; i += BATCH_SIZE) {
      const batch = rowsToInsert.slice(i, i + BATCH_SIZE);
      const { data, error: insertError } = await supabase
        .from('products')
        .insert(batch)
        .select();

      if (insertError) {
        const errMsg = insertError.message || insertError.details || insertError.hint || JSON.stringify(insertError);
        console.error('Insert error detail:', { message: insertError.message, code: insertError.code, details: insertError.details, hint: insertError.hint });

        // Jika kolom isi_box belum ada di database, mulai ulang dari batch pertama tanpa isi_box
        const isColumnMissing = errMsg.includes('isi_box');
        if (isColumnMissing && i === 0) {
          console.warn('Kolom isi_box belum ada di database. Upload tanpa isi_box...');
          rowsToInsert = products.map(({ isi_box: _omit, ...rest }) => rest);
          i = -BATCH_SIZE; // restart loop from 0 with the stripped rows
          continue;
        }

        if (/barang_fokus|nomor_terapi|satuan_besar/.test(errMsg)) {
          return { error: 'Kolom BF / NOT / Sat B belum ada di database. Jalankan dulu file database/add-product-bf-not-satb.sql di Supabase SQL Editor, lalu upload ulang.' };
        }
        return { error: `Gagal mengupload data barang: ${errMsg}` };
      }

      if (data) allData.push(...data);
    }

    return { data: allData, error: null };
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
    const col = (...names: string[]) => headers.findIndex(h => names.includes(h));

    const nbIdx = col('nb', 'nomor barang', 'no barang', 'nomor_barang');
    const golIdx = col('gol', 'golongan', 'golongan barang', 'golongan_barang');
    const tpIdx = col('tp', 'target product', 'pro', 'program');
    const bfIdx = col('bf', 'barang fokus', 'barang_fokus');
    const poinIdx = col('point', 'poin', 'bobot poin', 'bobot_poin');
    const namaIdx = col('nama barang', 'nama_barang', 'nama');
    const notIdx = col('not', 'nomor terapi', 'number of terapi', 'nomor_terapi');
    const komposisiIdx = col('komposisi');
    const principleIdx = col('principal', 'principle', 'pabrikan');
    const satKIdx = col('sat k', 'satuan kecil', 'sat', 'satuan', 'satuan harga', 'satuan_harga');
    const hjrIdx = col('hjr', 'hje', 'harga jual ragasi', 'harga_jual_ragasi');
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
    const { data, error } = await supabase
      .from('products')
      .select('*')
      .order('created_at', { ascending: false })
      .range(0, 9999); // Fetch up to 10,000 rows (Supabase default is 1000)

    if (error) {
      console.error('Error fetching products:', error);
      return { error: error.message };
    }

    return { data: data || [], error: null };
  } catch (err) {
    console.error('Unexpected error:', err);
    return { error: String(err) };
  }
}
