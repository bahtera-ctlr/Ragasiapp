// Pencocokan nama barang / outlet dari teks pesanan (WA).
// Rumus kemiripan disalin dari Sales Order (app/sales/page.tsx) supaya hasilnya sama.

const UNIT_RE = /\b(?:\d*\s*(?:mg|ml|mcg|iu|gr?|kg|l|cc|kaps?(?:ul)?|tab(?:let)?|sachet|sach|pcs|btl|botol|box|strip|amp|vial|tube|biji|unit|lembar|caps?))\b/gi;

/** Normalisasi nama barang — sama dengan normStr di Sales Order (dipakai juga untuk kunci alias). */
export function normStr(s: string): string {
  return s
    .toLowerCase()
    .replace(UNIT_RE, '')
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function wordSet(s: string): Set<string> {
  return new Set(normStr(s).split(' ').filter((w) => w.length > 1));
}

function tokenRecall(input: string, product: string): number {
  const inputWords = wordSet(input);
  const productWords = wordSet(product);
  if (inputWords.size === 0) return 0;
  let matched = 0;
  for (const w of inputWords) {
    if (productWords.has(w)) {
      matched += 1;
    } else {
      for (const pw of productWords) {
        if (pw.startsWith(w) && w.length >= 3 && w.length / pw.length >= 0.6) {
          matched += 0.8;
          break;
        }
      }
    }
  }
  return (matched / inputWords.size) * 100;
}

function trigramScore(a: string, b: string): number {
  const tri = (s: string): Set<string> => {
    const n = normStr(s).replace(/\s/g, '');
    const set = new Set<string>();
    for (let i = 0; i <= n.length - 3; i++) set.add(n.slice(i, i + 3));
    return set;
  };
  const ta = tri(a);
  const tb = tri(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return ((2 * inter) / (ta.size + tb.size)) * 100;
}

export function calculateSimilarity(input: string, productName: string): number {
  if (!input.trim()) return 0;
  const normInput = normStr(input);
  const normProd = normStr(productName);
  if (normInput === normProd) return 100;
  if (normProd.includes(normInput)) {
    const ratio = normInput.length / normProd.length;
    return ratio >= 0.5 ? 95 : ratio >= 0.3 ? 85 : 75;
  }
  if (normInput.includes(normProd) && normProd.length > 3) return 88;
  const recall = tokenRecall(input, productName);
  const tScore = trigramScore(input, productName);
  return Math.round(recall * 0.7 + tScore * 0.3);
}

// ---------- Qty & satuan dari satu baris pesanan ----------

const QTY_UNIT_RE = /^(?:box|boc|bov|bog|ball|bx|bk|pk|bok|kotak|pcs|btl|botol|sachet|sach|strip|str|tab(?:let)?|kaps?(?:ul)?|bls|blstr|blister|biji|unit|lembar|pak(?:et)?|dus|karton|slop|lusin|lsn|selusin|roll|tube|tub|amp|ampul|vial|pot|fls|flas|flash|flask)$/i;
const BOX_UNIT_RE = /^(?:boc|bov|bog|ball|box|pak(?:et)?|pk|bx|bk|bok|kotak|dus|karton)$/i;
const STRIP_UNIT_RE = /^(?:str|strip|bls|blstr|blister|tab(?:let)?|kaps?(?:ul)?)$/i;

export type UnitType = 'box' | 'strip' | 'satuan';

export function unitTypeOf(unit: string): UnitType {
  if (BOX_UNIT_RE.test(unit)) return 'box';
  if (STRIP_UNIT_RE.test(unit)) return 'strip';
  return 'satuan';
}

const rapikanSatuan = (u: string): string => {
  const t = unitTypeOf(u);
  if (t === 'box') return 'box';
  if (/^(?:str|strip)$/i.test(u)) return 'strip';
  if (/^(?:bls|blstr|blister)$/i.test(u)) return 'blister';
  if (/^(?:btl|botol|fls|flas|flash|flask)$/i.test(u)) return 'botol';
  return u.toLowerCase();
};

export type ParsedLine = { name: string; qty: number | null; unit: string; unitType: UnitType };

/**
 * Baca satu baris seperti "3 box simvastatin 20 hj", "simvas 20 berno kurang 1 boX",
 * "neurodex 2box". Angka di tengah nama (mis. "20" pada simvastatin 20) tidak dianggap qty.
 */
export function parseQtyLine(raw: string): ParsedLine {
  let s = raw
    .replace(/^[\s\-•*·>]+|^\d+[.)]\s+/g, '')
    .replace(/\b(?:kurang|kosong|habis|qty|jml|jumlah)\b[:=]?/gi, ' ')
    .replace(/(\d)\s*(?:x)\b/gi, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  // "2box" → "2 box"
  s = s.replace(/(\d+(?:[.,]\d+)?)([a-z]+)\b/gi, (m, n, u) => (QTY_UNIT_RE.test(u) ? `${n} ${u}` : m));

  const num = (v: string) => Number(v.replace(',', '.'));

  // Qty di depan: "3 box simvastatin 20 hj" / "3 simvastatin"
  let m = s.match(/^(\d+(?:[.,]\d+)?)\s+([a-z]+)\s+(.+)$/i);
  if (m && QTY_UNIT_RE.test(m[2])) {
    return { name: m[3].trim(), qty: num(m[1]), unit: rapikanSatuan(m[2]), unitType: unitTypeOf(m[2]) };
  }
  m = s.match(/^(\d+(?:[.,]\d+)?)\s+(.+)$/);
  if (m && !/^(?:mg|ml|mcg|gr?|cc)\b/i.test(m[2])) {
    return { name: m[2].trim(), qty: num(m[1]), unit: 'satuan', unitType: 'satuan' };
  }
  // Qty di belakang dengan satuan: "simvas 20 berno 1 box"
  m = s.match(/^(.+?)\s+(\d+(?:[.,]\d+)?)\s+([a-z]+)$/i);
  if (m && QTY_UNIT_RE.test(m[3])) {
    return { name: m[1].trim(), qty: num(m[2]), unit: rapikanSatuan(m[3]), unitType: unitTypeOf(m[3]) };
  }
  return { name: s, qty: null, unit: 'box', unitType: 'box' };
}

/** Kata-kata nama outlet (tanpa tanda baca), untuk mencocokkan "SIRNABAYA APOTEK" dengan "SIRNABAYA, APOTEK". */
export function outletWords(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 0);
}

// ---------- Pencocokan ketat per kata (untuk RBK: jangan menebak NB) ----------

const KATA_SATUAN = new Set(['mg', 'ml', 'mcg', 'iu', 'g', 'gr', 'kg', 'cc', 'tab', 'tablet', 'kap', 'kaps', 'kapsul', 'caps', 'box', 'str', 'strip', 'btl', 'botol', 'pcs', 'x']);

/** Kata-kata penting dari nama: angka & huruf dipisah ("20mg" → 20, mg), satuan dibuang, angka tetap. */
export function kataPenting(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/([a-z])(\d)/g, '$1 $2')
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 0 && !KATA_SATUAN.has(w));
}

/** Kata input cocok dengan salah satu kata nama barang. Singkatan boleh: "simvas" → "simvastatin". */
function kataAda(w: string, nama: string[]): boolean {
  return nama.some((n) => (/^\d/.test(w) ? n === w : n === w || (w.length >= 3 && n.startsWith(w))));
}

/**
 * Skor kecocokan 0–1. Kata huruf bernilai 2, angka bernilai 1 (angka sering muncul di kemasan,
 * mis. "box/20str"). merekCocok = kata huruf pertama (biasanya merek/zat aktif) ada di nama barang.
 */
export function kecocokanKata(input: string[], nama: string[]): { skor: number; merekCocok: boolean } {
  if (input.length === 0) return { skor: 0, merekCocok: false };
  let total = 0;
  let cocok = 0;
  for (const w of input) {
    const bobot = /^\d/.test(w) ? 1 : 2;
    total += bobot;
    if (kataAda(w, nama)) cocok += bobot;
  }
  const merek = input.find((w) => !/^\d/.test(w));
  return { skor: cocok / total, merekCocok: !!merek && kataAda(merek, nama) };
}

/**
 * Satuan pesanan bertolak belakang dengan satuan barang, mis. "berlocid 3 fls"
 * (fls/flas = botol → sirup) tetapi barang yang cocok BERLOCID TAB (satuan STR).
 * Dipakai agar pencocokan otomatis tidak memilih bentuk sediaan yang salah.
 */
export function satuanBertentangan(unitPesanan: string, satuanBarang: string | null | undefined): boolean {
  const u = (unitPesanan || '').toLowerCase().trim();
  const s = (satuanBarang || '').toUpperCase().trim();
  if (!u || !s) return false;
  const pesanBotol = /^(?:btl|botol|fls|flas|flash|flask)$/.test(u);
  const pesanStrip = /^(?:str|strip|bls|blstr|blister|tab|tablet)$/.test(u);
  const barangBotol = ['BTL', 'POT', 'KLG'].includes(s);
  const barangStrip = ['STR', 'BLS'].includes(s);
  return (pesanBotol && barangStrip) || (pesanStrip && barangBotol);
}
