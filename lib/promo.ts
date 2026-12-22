import { computeDiscountRate } from './cluster-discount';

export type JenisPromo = 'TP' | 'FL' | 'BF';

export const LABEL_PROMO: Record<JenisPromo, string> = {
  TP: 'TP (Target Product)',
  FL: 'FL (Flash Sale)',
  BF: 'BF (Barang Fokus)',
};

// Nilai pembelian "reguler" (min. 1 box, di bawah ambang bonus) — sama dengan Daftar Harga
const SUBTOTAL_REGULER = 100000;

/**
 * Diskon untuk penawaran barang promo.
 * - TP & FL: skema promo untuk SEMUA outlet = skema Cluster 3 (F1 25%, F2 22,5%, F3 20%, F4 15%).
 *   CG 30% / ED 50% tetap didahulukan (sudah diatur di computeDiscountRate).
 * - BF: harga sesuai cluster outlet biasa.
 * Harga dihitung untuk pembelian minimal 1 box (bukan stripan).
 */
export function diskonPromo(jenis: JenisPromo, clusterOutlet: string | null | undefined, gol: string | null | undefined, program: string | null | undefined): number {
  const cluster = jenis === 'BF' ? (clusterOutlet ?? null) : 'C3';
  return computeDiscountRate(cluster, gol, program, SUBTOTAL_REGULER);
}

export type BarisPenawaran = { nama: string; hjr: number; diskon: number; satuan: string | null };

const rp = (n: number) => `Rp ${Math.round(n).toLocaleString('id-ID')}`;

/** Teks WhatsApp penawaran barang promo untuk satu outlet. */
export function teksPenawaranPromo(jenis: JenisPromo, namaOutlet: string, barang: BarisPenawaran[]): string {
  const pembuka: Record<JenisPromo, string> = {
    TP: 'Ada harga PROMO untuk barang yang biasa diambil:',
    FL: 'Ada FLASH SALE untuk barang yang biasa diambil, stok terbatas:',
    BF: 'Berikut barang yang biasa diambil, stok ready:',
  };
  const baris = barang.map((b) => {
    const net = b.hjr * (1 - b.diskon / 100);
    const sat = b.satuan ? `/${b.satuan}` : '';
    const coret = jenis !== 'BF' && b.diskon > 0 ? ` ~${rp(b.hjr)}~` : '';
    return `• ${b.nama} — *${rp(net)}*${sat}${coret}`;
  });
  return `Halo ${namaOutlet} 🙏\n${pembuka[jenis]}\n\n${baris.join('\n')}\n\nMau diorderkan? Terima kasih 🙏`;
}

/** Jenis order promo dari isi order (tiap barang order promo membawa tanda promo: 'TP' / 'FL'). */
export function jenisOrderDariItems(items: unknown): 'TP' | 'FL' | null {
  let list: unknown = items;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch { return null; }
  }
  if (!Array.isArray(list)) return null;
  for (const it of list) {
    const promo = (it as { promo?: unknown })?.promo;
    if (promo === 'TP' || promo === 'FL') return promo;
  }
  return null;
}

export const LABEL_ORDER_PROMO: Record<'TP' | 'FL', string> = { TP: 'PROMO TP', FL: 'FLASH SALE (FL)' };
