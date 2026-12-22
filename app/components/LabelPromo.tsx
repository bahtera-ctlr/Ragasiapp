import { jenisOrderDariItems } from '@/lib/promo';

/** Label PROMO TP / FLASH SALE untuk order promo (dibaca dari tanda promo di barang order). */
export default function LabelPromo({ items }: { items: unknown }) {
  const jenis = jenisOrderDariItems(items);
  if (!jenis) return null;
  return (
    <span className={`px-1.5 py-0.5 rounded text-xs font-bold text-white tracking-wide whitespace-nowrap ${jenis === 'TP' ? 'bg-orange-600' : 'bg-red-600'}`}>
      {jenis === 'TP' ? 'PROMO TP' : 'FLASH SALE'}
    </span>
  );
}
