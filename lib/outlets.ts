import { supabase } from './supabase';

export interface OutletData {
  nio?: string;  // string agar mendukung format "16010001-1"
  name: string;
  me?: string;
  cluster?: string;
  kelompok?: string;
  limit_rupiah?: number;
  top_hari?: number;
  due?: number;
  current_saldo?: number;
  // Kolom format MDO
  kecamatan?: string;
  status?: string;      // ON / OFF
  rayon?: string;       // RY
  target?: number;
  hc?: string;          // Historis Credit A/B/C/D
  data_kurang?: string;
  top_label?: string;   // TOP apa adanya: 21 / COD / CBD / G1/28
  max_u?: number;       // usia faktur tertua
  list_merah?: number;  // LM
}

/**
 * Ubah teks angka jadi number. Mendukung "1.000.000" (ribuan Indonesia),
 * "1.234,56", "1234.56", "Rp 5.000", "-" / kosong / "#N/A" (= tidak ada).
 */
export function parseNumber(value: string | number | null | undefined): number | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  let str = String(value).trim().replace(/^Rp\s*/i, '').replace(/\s+/g, '');
  if (!str || str === '-' || /^#?N\/?A$/i.test(str)) return undefined;

  // Hanya titik pemisah ribuan: 93.005.813 / 204.250 / -1.500
  if (/^-?\d{1,3}(\.\d{3})+$/.test(str)) str = str.replace(/\./g, '');
  else if (str.includes(',') && str.includes('.')) {
    str = str.lastIndexOf(',') > str.lastIndexOf('.')
      ? str.replace(/\./g, '').replace(',', '.')   // 1.234,56
      : str.replace(/,/g, '');                      // 1,234.56
  } else if (str.includes(',')) {
    const after = str.split(',')[1];
    str = after && after.length <= 2 ? str.replace(',', '.') : str.replace(/,/g, '');
  }
  const n = parseFloat(str);
  return Number.isNaN(n) ? undefined : n;
}

/** Teks sel: kosong, "-", "N/A", "#N/A" dianggap tidak ada */
function teksSel(v: string | undefined): string | undefined {
  if (v === undefined) return undefined;
  const t = v.trim().replace(/,+$/, '').trim();
  if (!t || t === '-' || /^#?N\/?A$/i.test(t)) return undefined;
  return t;
}

/** Pecah satu baris CSV, menghormati tanda kutip */
function pecahBaris(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = '';
  let kutip = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (kutip && line[i + 1] === '"') { cur += '"'; i++; }
      else kutip = !kutip;
    } else if (ch === delimiter && !kutip) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

/**
 * Parse CSV Data Outlet.
 * Format utama (MDO, pemisah titik koma):
 *   Kecamatan;No Outlet;Nama Outlet;ME;Status;RY;Cluster;Kelompok;Target;
 *   LIMIT;TOP;HC;Data Kurang;SALDO;MAX.U;MAX.D;LM
 * Format lama (NIO;NAMA OUTLET;ME;CLUSTER;KELOMPOK;LIMIT;TOP;DUE;SALDO) tetap bisa.
 */
export function parseOutletCSV(csvContent: string): OutletData[] {
  const lines = csvContent.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) throw new Error('File CSV minimal harus punya header dan 1 baris data');

  const first = lines[0];
  const delimiter = first.includes(';') ? ';' : first.includes('\t') ? '\t' : ',';
  const header = pecahBaris(first, delimiter).map((h) => h.toLowerCase().replace(/\s+/g, ' ').trim());

  // Cari kolom: nama persis dulu, lalu pola
  const kolom = (persis: string[], pola?: RegExp) => {
    let i = header.findIndex((h) => persis.includes(h));
    if (i === -1 && pola) i = header.findIndex((h) => pola.test(h));
    return i;
  };

  const idx = {
    nio: kolom(['no outlet', 'nio', 'no. outlet', 'nomor outlet'], /^nio|no\.? ?outlet|nomor identifikasi/),
    name: kolom(['nama outlet', 'nama', 'outlet'], /nama outlet/),
    me: kolom(['me', 'marketing executive']),
    cluster: kolom(['cluster']),
    kelompok: kolom(['kelompok', 'unit usaha', 'jenis usaha']),
    limit: kolom(['limit', 'limit rupiah', 'limit_rupiah', 'plafon', 'credit limit']),
    top: kolom(['top', 'tempo']),
    due: kolom(['max.d', 'max d', 'due', 'jatuh tempo']),
    saldo: kolom(['saldo', 'current saldo', 'current_saldo', 'balance']),
    kecamatan: kolom(['kecamatan', 'wilayah']),
    status: kolom(['status']),
    rayon: kolom(['ry', 'rayon']),
    target: kolom(['target']),
    hc: kolom(['hc', 'historis credit']),
    dataKurang: kolom(['data kurang']),
    maxU: kolom(['max.u', 'max u']),
    lm: kolom(['lm', 'list merah']),
  };

  if (idx.name === -1) {
    throw new Error(`Kolom "Nama Outlet" tidak ditemukan. Header terbaca: ${header.join(', ')}`);
  }
  if (idx.nio === -1) {
    throw new Error(`Kolom "No Outlet" tidak ditemukan. Header terbaca: ${header.join(', ')}`);
  }

  const sel = (cells: string[], i: number) => (i === -1 ? undefined : teksSel(cells[i]));
  const bulat = (cells: string[], i: number) => {
    const t = sel(cells, i);
    if (t === undefined || !/^-?\d+$/.test(t)) return undefined;
    return parseInt(t, 10);
  };

  const outlets: OutletData[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = pecahBaris(lines[i], delimiter);
    if (cells.every((c) => !c)) continue;

    const topRaw = sel(cells, idx.top);
    const status = sel(cells, idx.status)?.toUpperCase();
    outlets.push({
      nio: sel(cells, idx.nio),
      name: sel(cells, idx.name) || `Outlet ${i}`,
      me: sel(cells, idx.me)?.toUpperCase(),
      cluster: sel(cells, idx.cluster)?.toUpperCase(),
      kelompok: sel(cells, idx.kelompok),
      limit_rupiah: parseNumber(sel(cells, idx.limit)),
      top_hari: topRaw && /^\d+$/.test(topRaw) ? parseInt(topRaw, 10) : undefined,
      top_label: topRaw,
      due: bulat(cells, idx.due),
      current_saldo: parseNumber(sel(cells, idx.saldo)),
      kecamatan: sel(cells, idx.kecamatan),
      status: status === 'ON' || status === 'OFF' ? status : undefined,
      rayon: sel(cells, idx.rayon)?.toUpperCase(),
      target: parseNumber(sel(cells, idx.target)),
      hc: sel(cells, idx.hc)?.toUpperCase(),
      data_kurang: sel(cells, idx.dataKurang),
      max_u: bulat(cells, idx.maxU),
      list_merah: parseNumber(sel(cells, idx.lm)),
    });
  }

  if (outlets.length === 0) throw new Error('Tidak ada data outlet dari CSV');
  return outlets;
}

/** Limit efektif: +10% bila HC = A atau B */
export function limitEfektif(limit: number | null | undefined, hc: string | null | undefined): number {
  const l = Number(limit) || 0;
  const h = (hc || '').toUpperCase().trim();
  return h === 'A' || h === 'B' ? Math.round(l * 1.1) : l;
}

/**
 * Upload outlet data dari CSV
 */
export async function uploadOutletData(csvContent: string) {
  try {
    // Parse CSV
    let outletsData = parseOutletCSV(csvContent);

    // Validate that NIO exists for all outlets
    const outletsMissingNIO = outletsData.filter(o => !o.nio || o.nio.trim() === '');
    if (outletsMissingNIO.length > 0) {
      throw new Error(`❌ ${outletsMissingNIO.length} outlet(s) tidak memiliki NIO (No Outlet). Pastikan kolom "No Outlet" ada di CSV.`);
    }

    // DEDUPLICATE by NIO - keep only first occurrence
    const seenNIOs = new Set<string>();
    const duplicates: string[] = [];
    
    outletsData = outletsData.filter(o => {
      const nioKey = (o.nio || '').trim().toUpperCase();
      if (seenNIOs.has(nioKey)) {
        duplicates.push(nioKey);
        return false; // Skip duplicate
      }
      seenNIOs.add(nioKey);
      return true;
    });

    if (duplicates.length > 0) {
      console.warn(`⚠️ Found ${duplicates.length} duplicate NIOs - removed them:`, duplicates.slice(0, 10));
    }

    console.log(`🔄 Calling RPC function to refresh outlets...`);
    console.log(`📊 Original count: ${csvContent.split('\n').length - 1}, After dedup: ${outletsData.length}`);
    
    // Convert to format expected by RPC
    const jsonData = outletsData.map(outlet => ({
      nio: outlet.nio?.trim(),
      name: outlet.name,
      me: outlet.me,
      cluster: outlet.cluster,
      kelompok: outlet.kelompok,
      limit_rupiah: outlet.limit_rupiah,
      current_saldo: outlet.current_saldo,
      top_hari: outlet.top_hari,
      due: outlet.due,
      kecamatan: outlet.kecamatan,
      status: outlet.status,
      rayon: outlet.rayon,
      target: outlet.target,
      hc: outlet.hc,
      data_kurang: outlet.data_kurang,
      top_label: outlet.top_label,
      max_u: outlet.max_u,
      list_merah: outlet.list_merah,
    }));

    console.log(`📤 Sample data to send to RPC (first 3):`, jsonData.slice(0, 3));
    console.log(`📤 NIO values sample:`, jsonData.slice(0, 10).map(d => ({ nio: d.nio, name: d.name })));

    // Call RPC function untuk atomic delete + insert
    const { data, error } = await supabase.rpc('refresh_outlets_data', {
      p_outlets_data: jsonData
    });

    if (error) {
      console.error('RPC error:', error);
      throw new Error(`RPC error: ${error.message}`);
    }

    console.log(`✅ RPC Result:`, data);
    
    if (!data || data.length === 0) {
      throw new Error('No response from RPC function');
    }

    const result = data[0];
    if (!result.success) {
      throw new Error(result.message);
    }

    console.log(`✅ Successfully refreshed outlets: ${result.count_inserted} inserted`);
    
    return {
      success: true,
      count: result.count_inserted,
      message: String(result.message || `${result.count_inserted} outlet`),
      data: null
    };
  } catch (error) {
    console.error('Upload error:', error);
    throw error;
  }
}

/**
 * Get all ACTIVE outlets - WITH PAGINATION TO BYPASS 1000 LIMIT
 */
export async function getAllOutlets() {
  try {
    let allData: Record<string, unknown>[] = [];
    const pageSize = 1000;
    let page = 0;
    let hasMore = true;

    // Fetch semua data dengan pagination - HANYA ACTIVE OUTLETS
    while (hasMore) {
      const from = page * pageSize;
      const to = from + pageSize - 1;

      const { data, error, count } = await supabase
        .from('outlets')
        .select('*', { count: 'exact' })
        .eq('is_active', true)  // Only active outlets
        .range(from, to)
        .order('name', { ascending: true });

      if (error) {
        throw new Error(error.message);
      }

      if (!data || data.length === 0) {
        hasMore = false;
      } else {
        allData = [...allData, ...data];
        console.log(`📊 Page ${page + 1}: ${data.length} active outlets (total so far: ${allData.length})`);
        
        // Check if we got all
        if (count && allData.length >= count) {
          hasMore = false;
        }
        page++;
      }
    }

    console.log(`📊 getAllOutlets: Total fetched ${allData.length} active outlets`);
    return { data: allData, count: allData.length, error: null };
  } catch (error) {
    return { data: null, count: 0, error: String(error) };
  }
}

/**
 * Get outlet by ID
 */
export async function getOutletById(outletId: string) {
  try {
    const { data, error } = await supabase
      .from('outlets')
      .select('*')
      .eq('id', outletId)
      .single();

    if (error) {
      throw new Error(error.message);
    }

    return { data, error: null };
  } catch (error) {
    return { data: null, error: String(error) };
  }
}

/**
 * Update outlet saldo (after payment or order)
 */
export async function updateOutletSaldo(outletId: string, newSaldo: number) {
  try {
    const { data, error } = await supabase
      .from('outlets')
      .update({ 
        current_saldo: newSaldo,
        updated_at: new Date()
      })
      .eq('id', outletId)
      .select();

    if (error) {
      throw new Error(error.message);
    }

    return { data: data?.[0], error: null };
  } catch (error) {
    return { data: null, error: String(error) };
  }
}
