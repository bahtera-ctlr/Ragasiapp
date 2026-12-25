export type ClusterCode = 'C1' | 'C2' | 'C3';

export const CLUSTER_OPTIONS: { code: ClusterCode; label: string; description: string }[] = [
  { code: 'C1', label: 'Cluster 1', description: 'Skema diskon untuk outlet Cluster 1' },
  { code: 'C2', label: 'Cluster 2', description: 'Skema diskon untuk outlet Cluster 2' },
  { code: 'C3', label: 'Cluster 3', description: 'Skema diskon untuk outlet Cluster 3' },
];

/** Nilai pembelian per barang (Rp) mulai dari mana bonus diskon +2,5% aktif. */
export const BONUS_THRESHOLD = 333000;
/** Diskon untuk pembelian stripan (kurang dari 1 box). */
export const STRIP_DISCOUNT = 7.5;
/** Pembelian stripan dengan nilai (qty × HJR) mulai dari angka ini memakai skema cluster outlet. */
export const STRIP_MIN_CLUSTER = 65000;
/** Satuan kecil yang dianggap "stripan" (strip, blister, ampul, vial). */
const STRIP_UNITS = ['STR', 'BLS', 'AMP', 'VIAL'];

export type PurchaseUnitInfo = {
  /** Jumlah yang dipesan dalam satuan kecil (Sat K). */
  qty?: number | null;
  /** Isi 1 box (ISI). */
  isiBox?: number | null;
  /** Satuan kecil barang (Sat K), mis. STR / BLS / BTL. */
  satuan?: string | null;
};

/** true jika barang STR/BLS/AMP/VIAL dibeli kurang dari 1 box (pembelian stripan). */
export function isStripPurchase(info?: PurchaseUnitInfo): boolean {
  if (!info) return false;
  const satuan = (info.satuan || '').trim().toUpperCase();
  const isi = Number(info.isiBox || 0);
  const qty = Number(info.qty || 0);
  return STRIP_UNITS.includes(satuan) && isi > 1 && qty > 0 && qty < isi;
}

/**
 * Skema diskon per cluster. Dipakai bersama oleh sales order, Daftar Harga, dan Si Joni
 * — satu sumber supaya tidak pernah berbeda.
 *
 * Urutan aturan:
 *   1. GOL CG 30% / ED 50% (semua cluster, termasuk pembelian stripan)
 *   2. Pembelian stripan (STR/BLS/AMP/VIAL, qty < ISI 1 box) → 7,5%,
 *      KECUALI nilai pembelian (qty × HJR) ≥ Rp 65.000 → ikut skema cluster di bawah
 *   3. Skema cluster (barang TP juga mengikuti skema cluster outlet, tanpa diskon khusus)
 *   Skema cluster C1/C2/C3 (bonus +2,5% jika nilai pembelian barang ≥ Rp 333.000)
 */
export function computeDiscountRate(
  cluster: string | null,
  gol: string | null | undefined,
  pro: string | null | undefined,
  subtotal: number,
  unit?: PurchaseUnitInfo
): number {
  const golU = gol?.toUpperCase() || '';
  const proU = pro?.toUpperCase() || '';

  // ===== RULE GOL OVERRIDE: berlaku apapun cluster =====
  if (golU === 'CG') return 30;
  if (golU === 'ED') return 50;

  // ===== PEMBELIAN STRIPAN (kurang dari 1 box) =====
  // subtotal = qty × HJR (sebelum diskon). Mulai Rp 65.000 → skema cluster outlet.
  if (isStripPurchase(unit) && subtotal < STRIP_MIN_CLUSTER) return STRIP_DISCOUNT;

  // Barang TP tidak lagi punya diskon khusus: mengikuti skema cluster outlet di bawah.
  void proU;

  // ===== CLUSTER 1 =====
  if (cluster === 'C1') {
    if (subtotal >= BONUS_THRESHOLD) return 15;
    return 12.5;
  }

  // ===== CLUSTER 2 =====
  if (cluster === 'C2') {
    if (['F1', 'F2', 'F3'].includes(golU)) {
      if (subtotal >= BONUS_THRESHOLD) return 20;
      return 17.5;
    }
    if (golU === 'F4') {
      if (subtotal >= BONUS_THRESHOLD) return 15;
      return 12.5;
    }
  }

  // ===== CLUSTER 3 =====
  if (cluster === 'C3') {
    if (golU === 'F1') return 25;
    if (golU === 'F2') return 22.5;
    if (golU === 'F3') return 20;
    if (golU === 'F4') return 15;
  }

  return 0;
}

// Nilai representatif untuk menghitung diskon "reguler" per golongan (pembelian minimal
// 1 box, di bawah ambang bonus Rp 333.000) tanpa perlu tahu harga/qty barang sesungguhnya.
const REGULAR_SUBTOTAL = 100000;
const HIGH_SUBTOTAL = 400000;
const GOL_LIST = ['F1', 'F2', 'F3', 'F4'];

export type ClusterTerms = {
  extra: string[];
  general: string[];
};

/**
 * Syarat & ketentuan diskon di luar tabel "diskon reguler": bonus diskon berdasarkan
 * nilai pembelian, dan golongan/program dengan diskon flat. Dihitung dari computeDiscountRate
 * yang sama supaya tidak pernah berbeda dengan diskon aktual di sales order.
 */
export function getClusterTerms(cluster: ClusterCode): ClusterTerms {
  const groups = new Map<string, string[]>();
  GOL_LIST.forEach((gol) => {
    const regular = computeDiscountRate(cluster, gol, null, REGULAR_SUBTOTAL);
    const extra = computeDiscountRate(cluster, gol, null, HIGH_SUBTOTAL);
    if (extra !== regular) {
      const key = `${regular}|${extra}`;
      const arr = groups.get(key) || [];
      arr.push(gol);
      groups.set(key, arr);
    }
  });

  const extra: string[] = [];
  groups.forEach((golList, key) => {
    const [regular, bonus] = key.split('|');
    const golText = golList.length === GOL_LIST.length ? 'Semua golongan' : `Golongan ${golList.join('/')}`;
    extra.push(`${golText}: diskon naik menjadi ${bonus}% (dari ${regular}%) jika nilai pembelian barang ini mencapai Rp 333.000 atau lebih.`);
  });

  const general = [
    'Pembelian stripan (barang satuan STR/BLS/AMP/VIAL dibeli kurang dari 1 box): diskon 7,5% (menggantikan skema cluster). Jika nilai pembelian barang itu (qty × harga) mencapai Rp 65.000 atau lebih, berlaku diskon cluster outlet.',
    'Golongan CG: diskon flat 30% (berlaku di semua cluster).',
    'Golongan ED: diskon flat 50% (berlaku di semua cluster).',
    'Barang TP: diskon mengikuti skema cluster outlet (sama seperti barang lain).',
  ];

  return { extra, general };
}
