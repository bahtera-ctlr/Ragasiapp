// Pencocokan nama barang dari teks pesanan, dipakai bersama oleh Sales Order dan RBK.
// Aturan utama:
//  - takaran (2mg vs 4mg, 60ml vs 100ml) tidak boleh tertukar;
//  - satuan pesanan menentukan bentuk: box/pak/strip → tablet/kapsul, btl/fls → sirup;
//  - nama polos ("fasidol") mengutamakan barang polos, bukan varian (PLUS, FORTE, DROPS);
//  - koreksi pengguna (alias) selalu didahulukan.
import { supabase } from '@/lib/supabase';
import { calculateSimilarity, normStr } from '@/lib/product-match';

export type BarangCocok = {
  nama: string;
  nb: string | null;
  satuan: string | null;
  stok: number;
  harga: number;
  /** Untuk kotak cari: barang dengan komposisi yang cocok ikut tampil (mis. "amox" → Yusimox) */
  komposisi?: string | null;
};

/** Bentuk yang tersirat dari satuan pesanan. 'box' = box/pak, '' = tidak jelas. */
export type BentukPesanan = 'box' | 'strip' | 'botol' | 'tube' | 'vial' | 'pot' | '';

const SATUAN_BENTUK: [RegExp, BentukPesanan][] = [
  [/^(?:box|boc|bov|bog|bpx|bix|bx|bk|bok|kotak|pak|paket|pk)$/, 'box'],
  [/^(?:str|strip|st|bls|blstr|blister|tab|tablet|kap|kaps|kapsul)$/, 'strip'],
  [/^(?:btl|botol|fls|flas|flash|flask)$/, 'botol'],
  [/^(?:tube|tub|tubr|tubd|tbr)$/, 'tube'],
  [/^(?:vial|amp|ampul)$/, 'vial'],
  [/^pot$/, 'pot'],
];

/** Satuan setelah angka terakhir yang bersatuan: "lambucid sy 60ml 2 btl" → botol. */
export function bentukDariTeks(line: string): BentukPesanan {
  let hasil: BentukPesanan = '';
  for (const m of line.toLowerCase().matchAll(/\d\s*([a-z]+)/g)) {
    const b = SATUAN_BENTUK.find(([re]) => re.test(m[1]));
    if (b) hasil = b[1];
  }
  return hasil;
}

const SAMA: Record<string, string> = {
  syr: 'sy', syrup: 'sy', syrp: 'sy', sirup: 'sy', sirop: 'sy', sir: 'sy',
  tablet: 'tab', kaps: 'kap', kapsul: 'kap', capsul: 'kap', caps: 'kap', cap: 'kap', kapt: 'kap', kaplet: 'kap',
  drops: 'drop', cream: 'krim', cr: 'krim', crm: 'krim', krem: 'krim',
  slp: 'salep', oint: 'salep', fort: 'forte', inj: 'injeksi', injek: 'injeksi',
  infuse: 'infus', strawberry: 'straw', strawbery: 'straw', strawberi: 'straw',
};
const TAKARAN = new Set(['mg', 'ml', 'mcg', 'iu', 'g', 'gr', 'gram', 'kg', 'cc']);
const KEMASAN = new Set(['box', 'bx', 'str', 'strip', 'st', 'btl', 'botol', 'fls', 'pcs', 'bls', 'tub', 'tube', 'x', 'p']);
const PADAT = new Set(['tab', 'kap']);
const VARIAN = new Set(['plus', 'forte', 'drop', 'panel', 'kid', 'kids', 'child', 'junior', 'jr', 'baby', 'ds', 'extra', 'flu', 'dmp', 'sy', 'syk']);

/** Pecah jadi kata & angka; singkatan bentuk disamakan ("syr" = "sy"), "7,5" tetap satu angka. */
function token(s: string): string[] {
  return (s.toLowerCase().replace(/(\d),(\d)/g, '$1.$2').match(/\d+(?:\.\d+)?|[a-z]+/g) ?? []).map((w) => SAMA[w] ?? w);
}
const angka = (w: string) => /^\d/.test(w);

/** Nama inti barang, tanpa keterangan kemasan: "(box/10str)", "`10", "10x10". */
function namaInti(nama: string): string {
  return nama
    .replace(/^\s*\(P\)\s*/i, '')
    .replace(/\(.*$/, '')
    .replace(/[`'‘’"]\s*\d+.*$/, '')
    .replace(/\b\d+\s*x\s*\d+\b.*$/i, '');
}

/** Angka yang ditulis dengan satuan takaran: "2mg" → 2. */
function takaranTertulis(s: string): number[] {
  return [...s.replace(/(\d),(\d)/g, '$1.$2').matchAll(/(\d+(?:\.\d+)?)\s*(?:mg|ml|mcg|iu|gram|gr|g|cc)\b/gi)].map((m) => Number(m[1]));
}

/** Pesanan menulis takaran, barang punya takaran, tapi tidak ada yang sama. */
export function takaranBentrok(input: string, namaBarang: string): boolean {
  const minta = takaranTertulis(input);
  if (minta.length === 0) return false;
  const punya = token(namaInti(namaBarang)).filter(angka).map(Number);
  return punya.length > 0 && !minta.some((n) => punya.includes(n));
}

/** 0 = cocok, 1 = kurang pas, 2 = bertolak belakang (box/strip vs botol). */
function bedaBentuk(bentuk: BentukPesanan, satuan: string | null): number {
  const s = (satuan ?? '').toUpperCase();
  if (!bentuk || !s) return 0;
  if (bentuk === 'box') return ['STR', 'BLS', 'BOX', 'PAK'].includes(s) ? 0 : s === 'BTL' ? 2 : 1;
  if (bentuk === 'strip') return ['STR', 'BLS'].includes(s) ? 0 : s === 'BTL' || s === 'POT' ? 2 : 1;
  if (bentuk === 'botol') return s === 'BTL' ? 0 : ['STR', 'BLS'].includes(s) ? 2 : 1;
  if (bentuk === 'tube') return s === 'TUB' ? 0 : 1;
  if (bentuk === 'vial') return s === 'VIAL' || s === 'AMP' ? 0 : 1;
  return s === 'POT' ? 0 : 1;
}

/** Bentuk dari satuan; bila satuannya netral, kata "tab"/"kap" di nama ikut dipakai. */
function bentukLengkap(nama: string, line: string): BentukPesanan {
  const b = bentukDariTeks(line);
  return b || (token(nama).some((w) => PADAT.has(w)) ? 'strip' : '');
}

// ---------- Alias (koreksi yang diingat) ----------

/**
 * Kunci alias: nama lengkap dengan takaran + bentuk pesanan, mis. "grafalin 2 #padat".
 * Jadi koreksi "yusimox 1 bx" tidak mengubah "yusimox 1 btl". (Kunci lama, tanpa
 * tanda #, membuang takaran & satuan; masih dibaca sebagai cadangan.)
 */
export function kunciAlias(nama: string, line: string): string {
  const b = bentukDariTeks(line);
  const kata = token(nama).filter((w) => !TAKARAN.has(w)).join(' ');
  return `${kata} #${b === 'box' || b === 'strip' ? 'padat' : b}`.slice(0, 200);
}

export type PetaAlias = Map<string, string>;

export async function muatAlias(): Promise<PetaAlias> {
  const peta: PetaAlias = new Map();
  const UKURAN = 1000; // batas baris per permintaan Supabase
  for (let from = 0; ; from += UKURAN) {
    const { data, error } = await supabase.rpc('rbk_alias_list').order('alias_norm').range(from, from + UKURAN - 1);
    if (error || !Array.isArray(data)) {
      if (error) console.error('Gagal memuat alias:', error.message);
      return peta;
    }
    for (const a of data as { alias_norm: string; nomor_barang: string }[]) peta.set(a.alias_norm, a.nomor_barang);
    if (data.length < UKURAN) return peta;
  }
}

/** Simpan koreksi pengguna supaya pesanan berikutnya langsung benar. */
export async function simpanAlias(nama: string, line: string, productId: string): Promise<{ kunci: string; error: string | null }> {
  const kunci = kunciAlias(nama, line);
  if (kunci.replace(/#.*/, '').trim().length < 2) return { kunci, error: 'Nama terlalu pendek untuk diingat' };
  const { error } = await supabase.rpc('rbk_alias_simpan', {
    p_alias_norm: kunci, p_alias_text: line.trim() || nama, p_product_id: productId,
  });
  return { kunci, error: error?.message ?? null };
}

// ---------- Pencocokan ----------

type Siap<T> = { asli: T; b: BarangCocok; norm: string; kata: string[]; inti: string[]; arsip: boolean; komp: string; kataKomp: string[] };
export type IndeksBarang<T> = { semua: Siap<T>[]; byNb: Map<string, Siap<T>> };

export function buatIndeks<T>(daftar: T[], ambil: (x: T) => BarangCocok): IndeksBarang<T> {
  const semua = daftar.map((asli) => {
    const b = ambil(asli);
    const komp = (b.komposisi ?? '').toLowerCase();
    return { asli, b, norm: normStr(b.nama), kata: token(b.nama), inti: token(namaInti(b.nama)), arsip: b.stok <= 0 && b.harga <= 0, komp, kataKomp: token(komp) };
  });
  const byNb = new Map<string, Siap<T>>();
  for (const s of semua) {
    if (!s.b.nb) continue;
    const lama = byNb.get(s.b.nb);
    if (!lama || (lama.b.stok <= 0 && s.b.stok > 0)) byNb.set(s.b.nb, s);
  }
  return { semua, byNb };
}

const kataCocok = (w: string, daftar: string[]) =>
  daftar.some((n) => n === w || (!angka(w) && w.length >= 3 && n.startsWith(w)));

/** Salah ketik kecil: jarak huruf maksimal 1 (2 untuk kata ≥ 8 huruf). */
function hampirSama(a: string, b: string): boolean {
  const maks = Math.max(a.length, b.length) >= 8 ? 2 : 1;
  if (a.length < 5 || Math.abs(a.length - b.length) > maks || a[0] !== b[0]) return false;
  let baris = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const baru = [i];
    for (let j = 1; j <= b.length; j++) {
      baru[j] = Math.min(baris[j] + 1, baru[j - 1] + 1, baris[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    baris = baru;
  }
  return baris[b.length] <= maks;
}

function banding(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

function peringkat<T>(nama: string, bentuk: BentukPesanan, s: Siap<T>): number[] {
  const minta = token(nama).filter((w) => !TAKARAN.has(w) && !KEMASAN.has(w));
  const hilang = minta.filter((w) => !angka(w) && !PADAT.has(w) && !kataCocok(w, s.kata) && !(w === 'sy' && s.b.satuan === 'BTL')).length;
  const angkaHilang = minta.filter((w) => angka(w) && !s.inti.includes(w)).length;
  const lebih = s.inti.filter((w) => !angka(w) && !TAKARAN.has(w) && !KEMASAN.has(w) && !PADAT.has(w)
    && !minta.some((m) => m === w || (m.length >= 3 && w.startsWith(m))) && !(w === 'sy' && bentuk === 'botol'));
  const beda = bedaBentuk(bentuk, s.b.satuan);
  return [
    takaranBentrok(nama, s.b.nama) ? 1 : 0,
    hilang,
    beda === 2 ? 1 : 0,
    angkaHilang,
    s.arsip ? 1 : 0,
    /^ED\d/i.test(s.b.nama) ? 1 : 0,
    lebih.length === 0 ? 0 : lebih.some((w) => VARIAN.has(w)) ? 2 : 1,
    beda,
    s.b.stok > 0 ? 0 : 1,
    s.b.harga > 0 ? 0 : 1,
    lebih.length,
    s.b.nama.length,
  ];
}

/** Pembanding untuk mengurutkan barang yang sama-sama mirip. */
export function urutkanCocok<T>(nama: string, line: string, daftar: Siap<T>[]): Siap<T>[] {
  const bentuk = bentukLengkap(nama, line);
  return daftar.map((s) => ({ s, r: peringkat(nama, bentuk, s) })).sort((a, b) => banding(a.r, b.r)).map((x) => x.s);
}

/** Barang hasil koreksi sebelumnya, atau null. Alias lama hanya dipakai bila takaran & bentuknya tidak bertentangan. */
export function cariAlias<T>(nama: string, line: string, idx: IndeksBarang<T>, alias: PetaAlias): { pasti: Siap<T> | null; ragu: Siap<T> | null } {
  const ambil = (k: string) => { const nb = alias.get(k); return (nb && idx.byNb.get(nb)) || null; };
  const tepat = ambil(kunciAlias(nama, line));
  if (tepat) return { pasti: tepat, ragu: null };
  const lama = ambil(kunciAlias(nama, '')) ?? ambil(normStr(nama));
  if (!lama) return { pasti: null, ragu: null };
  const bentrok = takaranBentrok(nama, lama.b.nama) || bedaBentuk(bentukLengkap(nama, line), lama.b.satuan) === 2;
  return bentrok ? { pasti: null, ragu: lama } : { pasti: lama, ragu: null };
}

export type HasilCocok<T> = { barang: T | null; saran: T[]; cara: 'alias' | 'nama' | 'mirip' | null };

/** Cari barang untuk satu baris pesanan. Bila takaran/bentuk bertentangan: tidak ditebak, hanya saran. */
export function cocokkanBarang<T>(nama: string, line: string, idx: IndeksBarang<T>, alias: PetaAlias): HasilCocok<T> {
  const { pasti, ragu } = cariAlias(nama, line, idx, alias);
  if (pasti) return { barang: pasti.asli, saran: [], cara: 'alias' };

  const bentuk = bentukLengkap(nama, line);
  const bertentangan = (s: Siap<T>) =>
    takaranBentrok(nama, s.b.nama) || ((bentuk === 'botol' || bentukDariTeks(line) === 'strip') && bedaBentuk(bentuk, s.b.satuan) === 2);

  const norm = normStr(nama);
  const kata = token(nama).filter((w) => !angka(w) && !TAKARAN.has(w) && !KEMASAN.has(w) && !PADAT.has(w));
  const kandidat = norm.length < 3 ? [] : idx.semua.filter((s) =>
    (s.norm.length >= 3 && (s.norm.includes(norm) || norm.includes(s.norm))) ||
    (kata.length > 0 && kata[0].length >= 3 && kata.every((w) => kataCocok(w, s.kata) || (w === 'sy' && s.b.satuan === 'BTL'))));
  const urut = urutkanCocok(nama, line, kandidat);
  if (urut.length > 0 && !bertentangan(urut[0])) return { barang: urut[0].asli, saran: [], cara: 'nama' };

  const mirip = idx.semua
    .map((s) => ({ s, skor: calculateSimilarity(nama, s.b.nama) }))
    .filter((x) => x.skor >= 35)
    .sort((a, b) => b.skor - a.skor || (b.s.b.stok > 0 ? 1 : 0) - (a.s.b.stok > 0 ? 1 : 0));
  if (urut.length === 0) {
    const kuat = mirip.filter((x) => x.skor >= 72 && !bertentangan(x.s));
    if (kuat.length > 0) {
      const puncak = kuat.filter((x) => x.skor === kuat[0].skor).map((x) => x.s);
      return { barang: urutkanCocok(nama, line, puncak)[0].asli, saran: [], cara: 'mirip' };
    }
  }

  // Merek salah ketik ("lambucif" → LAMBUCID): ditawarkan paling atas, tidak dipilih otomatis
  const merek = kata[0] ?? '';
  const salahKetik = urut.length > 0 ? [] : urutkanCocok(nama, line,
    idx.semua.filter((s) => !s.arsip && s.inti.some((w) => hampirSama(merek, w))));
  const miripUrut = [...mirip.filter((x) => x.s.b.stok > 0), ...mirip.filter((x) => x.s.b.stok <= 0)].map((x) => x.s);
  const saran = [...new Set([...(ragu ? [ragu] : []), ...urut.slice(0, 3), ...salahKetik.slice(0, 3), ...miripUrut])].slice(0, 3).map((s) => s.asli);
  return { barang: null, saran, cara: null };
}

/**
 * Kotak cari barang: semua kata harus ada, urutan bebas, singkatan boleh ("yusimox sy 125").
 * Bila tidak ada yang cocok, tampilkan nama yang mirip supaya daftar tidak kosong.
 */
export function cariBarang<T>(q: string, idx: IndeksBarang<T>, batas = 40): T[] {
  const kata = token(q).filter((w) => !TAKARAN.has(w));
  if (kata.join('').length < 2) return [];
  const teks = q.trim().toLowerCase();
  const urut = (a: Siap<T>, b: Siap<T>) =>
    Number(b.b.nama.toLowerCase().startsWith(teks)) - Number(a.b.nama.toLowerCase().startsWith(teks)) ||
    Number(a.arsip) - Number(b.arsip) || Number(b.b.stok > 0) - Number(a.b.stok > 0) || a.b.nama.localeCompare(b.b.nama);
  const kataAda = (w: string, daftar: string[]) =>
    daftar.some((n) => (angka(w) ? n === w || n.startsWith(w) : n.startsWith(w) || (w.length >= 3 && n.includes(w))));
  const cocokNama = (s: Siap<T>) =>
    s.b.nama.toLowerCase().includes(teks) || (s.b.nb ?? '').startsWith(teks) || kata.every((w) => kataAda(w, s.kata));
  // Cocok komposisi: tiap kata ada di komposisi atau di nama (mis. "amox" → Yusimox, "amox 500" → Amoxicillin 500mg)
  const cocokKomp = (s: Siap<T>) =>
    s.komp !== '' && teks.length >= 3 && (s.komp.includes(teks) ||
      (kata.some((w) => !angka(w) && kataAda(w, s.kataKomp)) && kata.every((w) => kataAda(w, s.kataKomp) || kataAda(w, s.kata))));
  // Urutan: stok ready dulu (cocok nama atau komposisi), lalu yang habis, terakhir arsip.
  // Di kelompok yang sama, cocok nama tampil sebelum cocok komposisi.
  const hasil = idx.semua
    .map((s) => ({ s, nama: cocokNama(s) }))
    .filter((x) => x.nama || cocokKomp(x.s))
    .sort((a, b) =>
      Number(a.s.arsip) - Number(b.s.arsip) || Number(b.s.b.stok > 0) - Number(a.s.b.stok > 0) ||
      Number(b.nama) - Number(a.nama) || urut(a.s, b.s));
  if (hasil.length > 0) return hasil.slice(0, batas).map((x) => x.s.asli);
  const merek = kata.find((w) => !angka(w)) ?? '';
  return idx.semua
    .map((s) => ({ s, skor: s.inti.some((w) => hampirSama(merek, w)) ? 100 : calculateSimilarity(q, s.b.nama) }))
    .filter((x) => x.skor >= 35 && !x.s.arsip)
    .sort((a, b) => b.skor - a.skor || urut(a.s, b.s))
    .slice(0, 10)
    .map((x) => x.s.asli);
}
