"use client";

import { useEffect, useMemo, useState, useRef } from "react"
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { computeDiscountRate } from "@/lib/cluster-discount";
import NskuPicker from "@/app/components/NskuPicker";
import { muatNsku, normNsku, type Nsku } from "@/lib/nsku";
import { limitEfektif } from "@/lib/outlets";
import { cobaUlang, putusJaringan } from "@/lib/jaringan";
import { buatIndeks, cariBarang, cocokkanBarang, kunciAlias, muatAlias, simpanAlias, type PetaAlias } from "@/lib/cocok-barang";

type Outlet = {
  id: string;
  name: string;
  cluster: string | null;
  top_hari: number | null;
  limit_rupiah: number | null;
  current_saldo: number | null;
  me: string | null;
  nio: string | null;
  due: number | null;
  status?: string | null;
  hc?: string | null;
  rayon?: string | null;
  top_label?: string | null;
  list_merah?: number | null;
};

type Product = {
  id: string;
  name: string;
  price: number;
  stock: number;
  gol: string | null;
  pro: string | null;
  isi_box: number | null;
  komposisi: string | null;
  satuan: string | null;
  nomor_barang: string | null;
  /** Tanda FL (Flash Sale) dari Data Barang */
  fl: string | null;
};

/** Jenis order: satu order hanya satu jenis (tidak boleh dicampur). */
type JenisOrder = 'REGULER' | 'TP' | 'FL';
const LABEL_JENIS: Record<JenisOrder, string> = { REGULER: 'Reguler', TP: 'Promo TP', FL: 'Flash Sale (FL)' };

/** Barang termasuk jenis order ini? Reguler = semua barang. */
function cocokJenis(p: Product, jenis: JenisOrder): boolean {
  if (jenis === 'TP') return (p.pro || '').trim().toUpperCase() === 'TP';
  if (jenis === 'FL') return (p.fl || '').trim().toUpperCase() === 'FL';
  return true;
}

/** Satu baris teks pesanan yang dibaca menjadi barang ini — dipakai untuk mengingat koreksi */
type Bacaan = { nama: string; line: string; qty: number; unitType: 'box' | 'strip' | 'satuan' };

type CartItem = {
  product: Product | null;
  customName?: string;
  customPrice?: number;
  qty: number;
  discount: number;
  subtotal: number;
  isCustom?: boolean;
  /** Tulisan asli dari teks bulk (mis. "titan 4 box") — hanya untuk dibaca ME, tidak ikut ke invoice */
  inputLine?: string;
  bacaan?: Bacaan[];
};

/** Gabungkan tulisan asli bila barang yang sama muncul lebih dari sekali di teks */
const gabungInputLine = (a?: string, b?: string) =>
  !a ? b : !b || a.split(' + ').includes(b) ? a : `${a} + ${b}`;

/** Barang kosong yang akan dicatat ke Rekap Barang Kosong (RBK) saat Post Order. */
type RbkItem = {
  /** Nomor urut tetap dalam satu batch — dipakai sebagai kunci anti-duplikat di database. */
  lineNo: number;
  product: Product | null;
  inputName: string;
  inputLine: string;
  qty: number;
  unitType: 'box' | 'strip' | 'satuan';
  satuanLabel: string;
  reason: 'stok_kosong' | 'stok_kurang' | 'tidak_dikenali';
  source: 'bulk' | 'manual';
  suggestions?: Product[];
  /** Ditandai ME sebagai barang baru (belum ada di katalog Ragasi) — untuk pengajuan ke logistik */
  nsku?: boolean;
  /** Nama NSKU tetap yang dipilih (mis. BIOMAG PLUS) */
  nskuNama?: string;
};

/** Ringkasan barang kosong + pengganti (harga sesuai cluster outlet), disimpan saat Post Order
 *  supaya penawaran tetap bisa di-copy setelah keranjang & daftar RBK dikosongkan. */
type PenawaranBaris = {
  nama: string;
  qtyLabel: string;
  alasan: RbkItem['reason'];
  nsku: boolean;
  pengganti: { nama: string; hargaNet: number; satuan: string | null; diskon: number; dosisBeda: boolean; stok: number }[];
};

const rupiah = (n: number) => `Rp ${Math.round(n).toLocaleString('id-ID')}`;

/** Teks WhatsApp penawaran barang pengganti. null bila tidak ada pengganti sama sekali. */
function teksPenawaran(namaOutlet: string, baris: PenawaranBaris[]): string | null {
  const bagian = baris.filter((b) => b.pengganti.length > 0).map((b) => {
    const daftar = b.pengganti.map((p) => `• ${p.nama} — ${rupiah(p.hargaNet)}${p.satuan ? `/${p.satuan}` : ''}`);
    return `*${b.nama}* (${b.alasan === 'stok_kurang' ? 'stok kurang' : 'kosong'})\nPengganti:\n${daftar.join('\n')}`;
  });
  if (bagian.length === 0) return null;
  return `Halo ${namaOutlet} 🙏\nBarang berikut sedang tidak tersedia, kami ada pengganti dengan komposisi yang sama:\n\n${bagian.join('\n\n')}\n\nBerkenan diganti dengan yang mana? Terima kasih 🙏`;
}

function newBatchId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // Cadangan untuk browser lama
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export default function SalesPage() {
  const router = useRouter();
  const [outlets, setOutlets] = useState<Outlet[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [selectedOutlet, setSelectedOutlet] = useState<Outlet | null>(null);
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [shippingRequest, setShippingRequest] = useState<'OTS' | 'REGULER ONGKIR' | 'REGULER FREE ONGKIR' | 'EXPRESS' | 'SAME DAY'>('REGULER ONGKIR');
  // Ongkir Express diisi manual oleh ME
  const [ongkirExpress, setOngkirExpress] = useState<string>("");
  // Outlet sudah kena ongkir di order lain hari ini → ongkir Reguler tidak ditagih lagi
  const [ongkirHariIni, setOngkirHariIni] = useState<{ orderId: string } | null>(null);
  const [qty, setQty] = useState(1);
  const qtyState = qty; // dipakai di handleAddItem (yang punya variabel lokal bernama qty)
  const [cart, setCart] = useState<CartItem[]>([]);
  // Jenis order (Reguler / Promo TP / Flash Sale). Promo: hanya barang TP/FL, diskon skema promo.
  const [jenisOrder, setJenisOrder] = useState<JenisOrder>('REGULER');
  // Baris bulk yang ditolak karena bukan barang promo (mode TP/FL)
  const [ditolakPromo, setDitolakPromo] = useState<{ line: string; nama: string }[]>([]);
  const [outletSearch, setOutletSearch] = useState("");
const [productSearch, setProductSearch] = useState("");
const [showOutletDropdown, setShowOutletDropdown] = useState(false);
const [showProductDropdown, setShowProductDropdown] = useState(false);
const outletRef = useRef<HTMLDivElement>(null)
const [bulkText, setBulkText] = useState("");
const [editingId, setEditingId] = useState<string | null>(null);
const [editQty, setEditQty] = useState<number>(1);
const [editDiscount, setEditDiscount] = useState<number>(0);
const [editProduct, setEditProduct] = useState<Product | null>(null);
const [editProductSearch, setEditProductSearch] = useState("");
const [editCustomName, setEditCustomName] = useState("");
const [editCustomPrice, setEditCustomPrice] = useState<number>(0);
const [notification, setNotification] = useState<{
  message: string;
  type: "success" | "error" | "info";
} | null>(null);
const [resultModal, setResultModal] = useState<{
  type: "success" | "error";
  title: string;
  message?: string;
  orderData?: {
    outlet: Outlet;
    items: CartItem[];
    total: number;
    invoiceCount?: number;
    shipping?: string;
    ongkir?: number;
    jenis?: JenisOrder;
  };
  /** Outlet & barang kosong yang dicatat ke RBK beserta pengganti yang bisa ditawarkan */
  rbk?: { outletName: string; cluster: string | null; baris: PenawaranBaris[]; gagal: boolean };
} | null>(null);
// ---- Rekap Barang Kosong (RBK) ----
const [rbkItems, setRbkItems] = useState<RbkItem[]>([]);
const [rbkBatchId, setRbkBatchId] = useState<string>(() => newBatchId());
// Kode unik Post Order: tetap sama selama keranjang ini belum berhasil disimpan (anti order dobel)
const orderKey = useRef<string>(newBatchId());
const rbkSeq = useRef(1);
const [rbkFixLine, setRbkFixLine] = useState<number | null>(null);
const [rbkFixSearch, setRbkFixSearch] = useState("");
const [submitting, setSubmitting] = useState(false);
// Status muat data barang: tanpa login, data barang tidak bisa dibaca (0 barang)
const [productsStatus, setProductsStatus] = useState<'loading' | 'ok' | 'empty' | 'error'>('loading');
const [rbkEditLine, setRbkEditLine] = useState<number | null>(null);
const [rbkEditQty, setRbkEditQty] = useState<number>(1);
const [rbkEditUnit, setRbkEditUnit] = useState<RbkItem['unitType']>('satuan');
// Alias / singkatan nama barang yang dipelajari dari koreksi marketing: nama ternormalisasi → NB
const [aliasMap, setAliasMap] = useState<PetaAlias>(new Map());
// Daftar NSKU tetap + tulisan pesanan yang sudah dikenali sebagai NSKU
const [nskuList, setNskuList] = useState<Nsku[]>([]);
const [nskuAlias, setNskuAlias] = useState<Map<string, string>>(new Map());
const [nskuPickLine, setNskuPickLine] = useState<number | null>(null);


  // FETCH ALIAS BARANG (dari koreksi marketing sebelumnya)
  useEffect(() => {
    muatAlias().then(setAliasMap);
    muatNsku().then(({ list, alias }) => { setNskuList(list); setNskuAlias(alias); });
  }, []);

  // FETCH OUTLETS
  useEffect(() => {
  async function fetchOutlets() {
    let allOutlets: Outlet[] = [];
    let from = 0;
    const batchSize = 1000;
    let done = false;

    while (!done) {
      const { data, error } = await supabase
        .from("outlets")
        .select("*")
        .order("name", { ascending: true })
        .range(from, from + batchSize - 1);

      if (error) {
        console.error(error);
        break;
      }

      if (data && data.length > 0) {
        allOutlets = allOutlets.concat(data);
        from += batchSize;
      } else {
        done = true;
      }
    }

    setOutlets(allOutlets);
  }

  fetchOutlets();
}, []);

  // FETCH PRODUCTS
  async function fetchProducts() {
    let allProducts: Product[] = [];
    let from = 0;
    const batchSize = 1000;
    let done = false;

    while (!done) {
      const { data, error } = await supabase
        .from("products")
        .select("id, nama_barang, harga_jual_ragasi, stok, golongan_barang, program, isi_box, komposisi, satuan, nomor_barang, flash_sale")
        .order("nama_barang", { ascending: true })
        .range(from, from + batchSize - 1);

      if (error) {
  console.error("Gagal fetch products:", error);
  setProductsStatus('error');
  return;
}

      if (data && data.length > 0) {
        // Map database field names to Product type field names
        type ProductRow = {
          id: string;
          nama_barang: string;
          harga_jual_ragasi: number;
          stok: number;
          golongan_barang: string | null;
          program: string | null;
          isi_box: number | null;
          komposisi: string | null;
          satuan: string | null;
          nomor_barang: string | null;
          flash_sale: string | null;
        };

        const mappedData: Product[] = data.map((item: ProductRow) => ({
          id: item.id,
          name: item.nama_barang,
          price: item.harga_jual_ragasi,
          stock: item.stok,
          gol: item.golongan_barang,
          pro: item.program,
          isi_box: item.isi_box,
          komposisi: item.komposisi,
          satuan: item.satuan,
          nomor_barang: item.nomor_barang,
          fl: item.flash_sale,
        }));
        allProducts = allProducts.concat(mappedData);
        from += batchSize;
      } else {
        done = true;
      }
    }

    setProducts(allProducts);
    setProductsStatus(allProducts.length > 0 ? 'ok' : 'empty');
  }

  useEffect(() => {
  fetchProducts();
}, []);

  useEffect(() => {
  function handleClickOutside(event: MouseEvent) {
    if (
      outletRef.current &&
      !outletRef.current.contains(event.target as Node)
    ) {
      setShowOutletDropdown(false)
    }
  }

  document.addEventListener("mousedown", handleClickOutside)
  return () => {
    document.removeEventListener("mousedown", handleClickOutside)
  }
}, [])

  // ADD ITEM
  function getDiscount(
  cluster: string | null,
  product: Product,
  qty: number
) {
  // Order promo (TP/FL): skema promo untuk semua outlet = skema Cluster 3 (F1 25%, F2 22,5%, F3 20%, F4 15%).
  // CG/ED & pembelian stripan tetap didahulukan (diatur di computeDiscountRate).
  if (jenisOrder !== 'REGULER') cluster = 'C3';
  return computeDiscountRate(cluster, product.gol, product.pro, product.price * qty, {
    qty,
    isiBox: product.isi_box,
    satuan: product.satuan,
  });
}

function handleSelectProduct(product: Product) {
  if (product.stock === 0) {
    showNotification("Produk ini stoknya kosong dan tidak bisa dipesan", "error");
    return;
  }
  setSelectedProduct(product);
  setProductSearch(product.name);
  setShowProductDropdown(false);
}

// ─── Bulk matching utilities ────────────────────────────────────────────────

// Satuan DOSIS/UKURAN: angka sebelumnya adalah bagian dari nama produk (bukan qty)
const DOSAGE_UNIT = /^(?:mg|ml|mcg|iu|gr?|kg|cc|cm|mm|inch|in)$/i;
// Satuan KUANTITAS: angka sebelumnya ADALAH qty (diperluas dengan keyword box)
const QTY_UNIT_RE = /^(?:box|boc|bov|bog|bqll|bwll|bju|ball|bx|bk|bok|kotak|pcs|btl|botol|sachet|sach|strip|str|tab(?:let)?|kaps?(?:ul)?|bls|blstr|biji|unit|lembar|pak(?:et)?|dus|karton|slop|lusin|lsn|selusin|roll|tube|tubr|tubd|tbr|amp|vial|pk|fls|flas)$/i;
// Regex untuk angka yang langsung menempel ke satuan (tanpa spasi): "1boc", "3btl", "10tube"
const GLUED_QTY = /(\d+)(boc|bov|bog|bqll|bwll|bju|ball|box|bx|bk|bok|kotak|pcs|btl|botol|sachet|sach|strip|str|tablet|kapsul|kap|bls|biji|unit|slop|dus|pak|pk|fls|flas|roll|tube|tubr|tubd|tbr|amp|vial|lsn)/i;

// Klasifikasi unit type untuk keperluan diskon
const BOX_UNIT_RE = /^(?:boc|bov|bog|bqll|bwll|bju|ball|box|pak(?:et)?|pk|bx|bk|bok|kotak|dus|karton)$/i;
const STRIP_UNIT_RE = /^(?:str|strip|bls|blstr|blister|tab(?:let)?|kaps?(?:ul)?)$/i;

function detectUnitType(unitToken: string): 'box' | 'satuan' | 'strip' {
  const u = unitToken.toLowerCase().replace(/[^a-z]/g, '');
  if (BOX_UNIT_RE.test(u)) return 'box';
  if (STRIP_UNIT_RE.test(u)) return 'strip';
  return 'satuan';
}

/** Angka di depan baris adalah nomor urut (1, 2, 3, …), bukan jumlah. */
function pakaiNomorUrut(lines: string[]): boolean {
  return lines.length >= 3 && lines.every((l, i) => new RegExp(`^\\s*${i + 1}\\s+\\D`).test(l));
}

function parseBulkLine(line: string, nomorUrut = false): { name: string; qty: number; unitType: 'box' | 'satuan' | 'strip' } | null {
  const cleaned = line
    .replace(/^[\s•\-*]+/, '')   // leading bullets
    .replace(/^\d+[.)]\s+/, '')  // "1. " or "1) " numbered list
    .replace(/[,;]+\s*$/, '')    // trailing comma or semicolon
    .trim();
  if (!cleaned) return null;

  // Explicit × separator: "Panadol x 5"  or  "5 x Panadol" — no unit info → strip (conservative)
  const xEnd   = cleaned.match(/^(.+?)\s+[xX]\s+(\d+)\s*$/);
  if (xEnd) return { name: xEnd[1].trim(), qty: parseInt(xEnd[2]), unitType: 'strip' };
  const xStart = cleaned.match(/^(\d+)\s*[xX]\s+(.+)$/);
  if (xStart) return { name: xStart[2].trim(), qty: parseInt(xStart[1]), unitType: 'strip' };

  // Jumlah di depan: "3 box meloxicam 15" → 3 box (15 itu dosis, bukan jumlah)
  const depan = cleaned.match(/^(\d+)\s*([a-z]+)\.?\s+(.+)$/i);
  if (depan && QTY_UNIT_RE.test(depan[2]) && +depan[1] > 0 && +depan[1] <= 9999) {
    return { name: depan[3].trim(), qty: parseInt(depan[1]), unitType: detectUnitType(depan[2]) };
  }
  // "1 ketoprofen 50" → 1. Tidak berlaku bila ada jumlah bersatuan di belakang atau angka depan hanya nomor urut.
  const polos = nomorUrut ? null : cleaned.match(/^(\d+)\s+([a-z].+)$/i);
  if (polos && !DOSAGE_UNIT.test(polos[2].split(/\s/)[0]) && +polos[1] > 0 && +polos[1] <= 9999
    && ![...polos[2].matchAll(/\d\s*([a-z]+)/gi)].some((x) => QTY_UNIT_RE.test(x[1]))) {
    return { name: polos[2].trim(), qty: parseInt(polos[1]), unitType: 'strip' };
  }

  // Handle "1boc", "3btl", "10tube" — number glued to qty unit without space
  const glued = cleaned.match(GLUED_QTY);
  if (glued) {
    const qty = parseInt(glued[1]);
    const detectedUnit = glued[2];
    const name = cleaned.replace(glued[0], '').replace(/\s+/g, ' ').trim();
    if (name.length >= 2 && qty > 0 && qty <= 9999) {
      return { name, qty, unitType: detectUnitType(detectedUnit) };
    }
  }

  // Classify all integers: dosage/size (skip) vs qty (keep)
  const allNums: Array<{ val: number; start: number; len: number; isQty: boolean; unitToken: string }> = [];
  const numRe = /(\d+)/g;
  let m: RegExpExecArray | null;
  while ((m = numRe.exec(cleaned)) !== null) {
    const idx        = m.index;
    const numStr     = m[1];
    const charBefore = idx > 0 ? cleaned[idx - 1] : ' ';
    const charAfter  = idx + numStr.length < cleaned.length ? cleaned[idx + numStr.length] : '';

    // Skip numbers that are part of Indonesian/standard decimals: "0,75" or "0.75"
    if (charAfter === ',' || charAfter === '.') {
      if (/^\d/.test(cleaned.slice(idx + numStr.length + 1))) continue;
    }
    if (charBefore === ',' || charBefore === '.') continue;

    // Skip numbers glued inside a word (e.g. "Vit-C1000")
    if (/[a-zA-Z]/.test(charBefore)) continue;

    const afterStr  = cleaned.slice(idx + numStr.length).trimStart();
    const nextToken = afterStr.split(/[\s,]/)[0].toLowerCase().replace(/[^a-z]/g, '');

    const isDosage  = DOSAGE_UNIT.test(nextToken);
    const isQtyUnit = QTY_UNIT_RE.test(nextToken);

    allNums.push({
      val: parseInt(numStr),
      start: idx,
      len: numStr.length,
      isQty: !isDosage || isQtyUnit,
      unitToken: nextToken,
    });
  }

  if (allNums.length === 0) return null;

  // Pick the last number classified as qty
  const qtyNums = allNums.filter(n => n.isQty);
  const chosen  = qtyNums.length > 0 ? qtyNums[qtyNums.length - 1] : allNums[allNums.length - 1];
  const chosenUnitType = QTY_UNIT_RE.test(chosen.unitToken) ? detectUnitType(chosen.unitToken) : 'strip';

  // Remove chosen number AND any qty unit word from the name
  // "pk"/"fls" hanya dibuang bila tepat setelah jumlah ("2 pk"), karena PK juga nama barang
  const name = (cleaned.slice(0, chosen.start) + cleaned.slice(chosen.start + chosen.len).replace(/^\s*(?:pk|fls|flas)\b/i, ''))
    .replace(/\b(?:boc|bov|bog|bqll|bwll|bju|ball|box|bx|bk|bok|kotak|pcs|btl|botol|sachet|sach|strip|str|tablet|kapsul|kap|bls|biji|unit|lembar|pak|paket|dus|karton|slop|lusin|lsn|roll|tube|tubr|tubd|tbr|amp|vial)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (name.length >= 2 && chosen.val > 0 && chosen.val <= 9999) {
    return { name, qty: chosen.val, unitType: chosenUnitType };
  }

  // Fallback: first number = qty (format "5 Panadol"), no unit info → strip
  const first = allNums[0];
  const nameFromFirst = cleaned.slice(first.start + first.len).trim();
  if (nameFromFirst.length >= 2 && first.val > 0 && first.val <= 9999) {
    return { name: nameFromFirst, qty: first.val, unitType: 'strip' };
  }

  return null;
}

// ─────────────────────────────────────────────────────────────────────────────

function handleBulkAdd() {
  if (!selectedOutlet) {
    showNotification("Pilih outlet terlebih dahulu", "error");
    return;
  }
  if (products.length === 0) {
    // Tanpa data barang, semua baris akan dianggap "tidak dikenali" — jangan diproses
    showNotification("Data barang belum termuat. Pastikan sudah login, lalu muat ulang halaman.", "error");
    return;
  }

  const lines = bulkText
    .split("\n")
    .filter((l) => l.trim().length > 0 && !l.toLowerCase().includes("list"));

  const notFound: { name: string; qty: number; suggestions: string[] }[] = [];
  const newRbk: Omit<RbkItem, 'lineNo'>[] = [];
  // Stok yang sudah terpakai di keranjang + baris sebelumnya pada teks yang sama
  const usedInBatch = new Map<string, number>();
  const qtyInCart = (productId: string) =>
    cart.filter((c) => !c.isCustom && c.product?.id === productId).reduce((sum, c) => sum + c.qty, 0)
    + (usedInBatch.get(productId) ?? 0);
  const autocorrected: { input: string; matched: string }[] = [];
  const ditolak: { line: string; nama: string }[] = [];
  let successCount = 0;

  // Kumpulkan semua item dalam urutan yang sama seperti teks bulk
  type BulkCartItem =
    | { isCustom: false; product: NonNullable<typeof products[0]>; qty: number; inputLine: string; bacaan: Bacaan }
    | { isCustom: true; customName: string; qty: number; inputLine: string };

  const orderedItems: BulkCartItem[] = [];

  const nomorUrut = pakaiNomorUrut(lines);
  lines.forEach((line) => {
    const parsed = parseBulkLine(line, nomorUrut);
    if (!parsed) return;

    const { name: productName, qty: rawQty, unitType } = parsed;
    const bacaan: Bacaan = { nama: productName, line: line.trim(), qty: rawQty, unitType };
    // Koreksi yang diingat → nama (takaran, satuan & varian diperhatikan) → kemiripan. Lihat lib/cocok-barang.ts
    const hasil = cocokkanBarang(productName, line, indeksBarang, aliasMap);
    const found = hasil.barang;
    // Order promo: barang yang bukan TP/FL ditolak (tidak masuk keranjang maupun RBK)
    if (found && !cocokJenis(found, jenisOrder)) {
      ditolak.push({ line: line.trim(), nama: found.name });
      return;
    }
    if (found && hasil.cara !== 'nama') autocorrected.push({ input: productName, matched: found.name });

    if (found) {
      const product = found;
      const qtyBase = unitType === 'box' ? rawQty * (product.isi_box || 1) : rawQty;
      const available = Math.max(0, (product.stock ?? 0) - qtyInCart(product.id));
      const take = Math.min(qtyBase, available);
      if (take > 0) {
        orderedItems.push({ isCustom: false, product, qty: take, inputLine: line.trim(), bacaan });
        usedInBatch.set(product.id, (usedInBatch.get(product.id) ?? 0) + take);
        successCount++;
      }
      if (take < qtyBase) {
        // Stok kosong / kurang → masuk RBK (stok yang ada tetap masuk order)
        newRbk.push(
          take === 0
            ? {
                product, inputName: productName, inputLine: line.trim(), qty: rawQty, unitType,
                satuanLabel: rbkUnitLabel(unitType, product),
                reason: (product.stock ?? 0) <= 0 ? 'stok_kosong' : 'stok_kurang', source: 'bulk',
              }
            : {
                product, inputName: productName, inputLine: line.trim(), qty: qtyBase - take, unitType: 'satuan',
                satuanLabel: product.satuan || 'unit', reason: 'stok_kurang', source: 'bulk',
              }
        );
      }
    } else {
      notFound.push({ name: productName, qty: rawQty, suggestions: hasil.saran.map((p) => p.name) });
      // Nama tidak dikenali → dicatat ke RBK sebagai "belum teridentifikasi" (tidak masuk invoice)
      // Tulisan yang pernah ditandai NSKU → langsung dikenali sebagai NSKU yang sama
      const nskuId = nskuAlias.get(normNsku(productName));
      const nskuDikenal = nskuId ? nskuList.find((n) => n.id === nskuId) : undefined;
      newRbk.push({
        product: null, inputName: productName, inputLine: line.trim(), qty: rawQty, unitType,
        satuanLabel: unitType === 'box' ? 'box' : unitType === 'strip' ? 'strip' : 'unit',
        reason: 'tidak_dikenali', source: 'bulk',
        nsku: !!nskuDikenal, nskuNama: nskuDikenal?.nama,
        suggestions: hasil.saran,
      });
    }
  });

  // Satu kali setCart — urutan sesuai teks bulk, produk duplikat di-merge in-place
  setCart((prev) => {
    const updatedPrev = [...prev];
    const toAppend: typeof prev = [];

    for (const item of orderedItems) {
      if (!item.isCustom) {
        const existingIdx = updatedPrev.findIndex(
          (c) => !c.isCustom && c.product && c.product.id === item.product.id
        );
        if (existingIdx !== -1) {
          const existing = updatedPrev[existingIdx];
          const newQty = existing.qty + item.qty;
          const newDiscount = getDiscount(selectedOutlet.cluster, item.product, newQty);
          const newSubtotal = newQty * (item.product.price - (item.product.price * newDiscount) / 100);
          updatedPrev[existingIdx] = {
            ...existing, qty: newQty, discount: newDiscount, subtotal: newSubtotal,
            inputLine: gabungInputLine(existing.inputLine, item.inputLine),
            bacaan: [...(existing.bacaan ?? []), item.bacaan],
          };
        } else {
          const appendIdx = toAppend.findIndex((c) => !c.isCustom && c.product?.id === item.product.id);
          if (appendIdx !== -1) {
            // Barang sama muncul dua kali di teks yang sama → gabung
            const ex = toAppend[appendIdx];
            const newQty = ex.qty + item.qty;
            const discount = getDiscount(selectedOutlet.cluster, item.product, newQty);
            const subtotal = newQty * (item.product.price - (item.product.price * discount) / 100);
            toAppend[appendIdx] = { ...ex, qty: newQty, discount, subtotal, inputLine: gabungInputLine(ex.inputLine, item.inputLine), bacaan: [...(ex.bacaan ?? []), item.bacaan] };
            continue;
          }
          const discount = getDiscount(selectedOutlet.cluster, item.product, item.qty);
          const subtotal = item.qty * (item.product.price - (item.product.price * discount) / 100);
          toAppend.push({ product: item.product, qty: item.qty, discount, subtotal, inputLine: item.inputLine, bacaan: [item.bacaan] });
        }
      } else {
        toAppend.push({
          product: null,
          customName: item.customName,
          customPrice: 0,
          qty: item.qty,
          discount: 0,
          subtotal: 0,
          isCustom: true,
          inputLine: item.inputLine,
        });
      }
    }

    return [...updatedPrev, ...toAppend];
  });

  // Show autocorrection summary (one notification, not per-item)
  if (autocorrected.length > 0) {
    const msg = autocorrected
      .map((c) => `"${c.input}" → "${c.matched}"`)
      .join('\n');
    showNotification(`${autocorrected.length} nama dicocokkan otomatis:\n${msg}`, "info");
  }

  if (notFound.length > 0) {
    let message = `${notFound.length} item tidak dikenali (masuk daftar Barang Kosong / RBK, perlu dikoreksi):\n`;
    notFound.forEach((item) => {
      message += `\n• "${item.name}"`;
      if (item.suggestions.length > 0) {
        message += `\n  Mirip dengan: ${item.suggestions.join(", ")}`;
      }
    });
    showNotification(message, "info");
  }

  if (successCount > 0) {
    showNotification(`${successCount} item berhasil ditambahkan ke keranjang`, "success");
  }

  if (newRbk.length > 0) {
    addRbkItems(newRbk);
    const kosong = newRbk.filter((r) => r.reason !== 'tidak_dikenali').length;
    if (kosong > 0 && notFound.length === 0) {
      showNotification(`${kosong} barang stok kosong/kurang masuk daftar Barang Kosong (RBK)`, "info");
    }
  }

  setDitolakPromo(ditolak);
  if (ditolak.length > 0) {
    showNotification(`${ditolak.length} barang bukan ${LABEL_JENIS[jenisOrder]} ditolak — lihat daftar di bawah kolom pesanan`, "error");
  }

  setBulkText("");
}

/** Ganti jenis order. Keranjang & daftar barang kosong dikosongkan karena jenis tidak boleh dicampur. */
function gantiJenisOrder(jenis: JenisOrder) {
  if (jenis === jenisOrder) return;
  if ((cart.length > 0 || rbkItems.length > 0) && !window.confirm(
    `Ganti jenis order ke ${LABEL_JENIS[jenis]}?\n\nSatu order tidak boleh mencampur Reguler, TP, dan FL, jadi keranjang (${cart.length} barang)` +
    `${rbkItems.length > 0 ? ` dan daftar barang kosong (${rbkItems.length})` : ''} akan dikosongkan.`
  )) return;
  setJenisOrder(jenis);
  setCart([]);
  setRbkItems([]);
  setRbkBatchId(newBatchId());
  rbkSeq.current = 1;
  setDitolakPromo([]);
  setSelectedProduct(null);
  setProductSearch("");
}

// ─── Rekap Barang Kosong (RBK) helpers ──────────────────────────────────────

function rbkUnitLabel(unitType: RbkItem['unitType'], product: Product | null): string {
  if (unitType === 'box') return 'box';
  return product?.satuan || (unitType === 'strip' ? 'strip' : 'unit');
}

function addRbkItems(items: Omit<RbkItem, 'lineNo'>[]) {
  const withLine = items.map((it) => ({ ...it, lineNo: rbkSeq.current++ }));
  setRbkItems((prev) => [...prev, ...withLine]);
}

function startEditRbk(item: RbkItem) {
  setRbkEditLine(item.lineNo);
  setRbkEditQty(item.qty);
  setRbkEditUnit(item.unitType);
  setRbkFixLine(null);
}

function saveEditRbk(lineNo: number) {
  if (!Number.isFinite(rbkEditQty) || rbkEditQty <= 0) {
    showNotification("Jumlah harus lebih dari 0", "error");
    return;
  }
  setRbkItems((prev) =>
    prev.map((r) =>
      r.lineNo === lineNo
        ? { ...r, qty: rbkEditQty, unitType: rbkEditUnit, satuanLabel: rbkUnitLabel(rbkEditUnit, r.product) }
        : r
    )
  );
  setRbkEditLine(null);
}

function removeRbkItem(lineNo: number) {
  setRbkItems((prev) => prev.filter((r) => r.lineNo !== lineNo));
}

/** Sistem belajar: tulisan pesanan ini = barang ini, untuk pesanan berikutnya. */
async function ingatKoreksi(nama: string, line: string, product: Product) {
  if (aliasMap.get(kunciAlias(nama, line)) === product.nomor_barang) return;
  const { kunci, error } = await simpanAlias(nama, line, product.id);
  if (error) {
    console.error("Gagal menyimpan alias:", error);
    showNotification(`Koreksi "${line || nama}" belum tersimpan di ingatan sistem: ${error}`, "error");
    return;
  }
  if (product.nomor_barang) setAliasMap((prev) => new Map(prev).set(kunci, product.nomor_barang!));
  showNotification(`Diingat: "${line || nama}" = ${product.name}`, "info");
}

/** Jumlah dalam satuan dasar untuk satu baris pesanan bila barangnya `product`. */
function qtyDasar(b: Bacaan, product: Product): number {
  return b.unitType === 'box' ? b.qty * (product.isi_box || 1) : b.qty;
}

function bukaEdit(index: number) {
  const item = cart[index];
  if (!item) return;
  setEditingId(`item-${index}`);
  setEditQty(item.qty);
  setEditDiscount(item.discount);
  setEditProduct(null);
  // Kotak cari dibiarkan kosong: dulu terisi nama barang lama sehingga barang lain tidak muncul
  setEditProductSearch("");
  setEditCustomName(item.customName || "");
  setEditCustomPrice(item.customPrice || 0);
}

function tutupEdit() {
  setEditingId(null);
  setEditProduct(null);
  setEditProductSearch("");
  setEditQty(1);
  setEditDiscount(0);
  setEditCustomName("");
  setEditCustomPrice(0);
}

/** Edit keranjang: barang diganti → hitung ulang jumlah (box → strip) & diskon sesuai barang baru. */
function pilihProdukEdit(item: CartItem, p: Product) {
  setEditProduct(p);
  setEditProductSearch("");
  const b = item.bacaan?.length === 1 ? item.bacaan[0] : undefined;
  // Hanya bila jumlahnya masih asli dari teks pesanan (belum diubah manual / dipotong stok)
  const qtyBaru = b && item.product && editQty === qtyDasar(b, item.product) ? qtyDasar(b, p) : editQty;
  setEditQty(qtyBaru);
  if (selectedOutlet) setEditDiscount(getDiscount(selectedOutlet.cluster, p, qtyBaru));
}

/** Koreksi barang "belum teridentifikasi" → pilih barang yang benar dari data barang. */
function fixRbkProduct(lineNo: number, product: Product) {
  const item = rbkItems.find((r) => r.lineNo === lineNo);
  // Sistem belajar: koreksi dari teks pesanan WA disimpan sebagai alias untuk pesanan berikutnya
  if (item && item.source === 'bulk' && item.inputName) {
    ingatKoreksi(item.inputName, item.inputLine, product);
  }
  setRbkItems((prev) =>
    prev.map((r) =>
      r.lineNo === lineNo
        ? {
            ...r,
            product,
            satuanLabel: rbkUnitLabel(r.unitType, product),
            reason: (product.stock ?? 0) <= 0 ? 'stok_kosong' : 'stok_kurang',
            suggestions: undefined,
            nsku: false,
          }
        : r
    )
  );
  setRbkFixLine(null);
  setRbkFixSearch("");
  // Barang hasil koreksi ternyata ada stoknya → langsung masuk keranjang (sisa yang tidak cukup tetap di RBK)
  if (item && (product.stock ?? 0) > 0) {
    moveRbkToCart({ ...item, product });
  }
}

/** Tambah ke keranjang dengan menggabung barang yang sama (diskon dihitung ulang). */
function addProductToCart(product: Product, addQty: number, inputLine?: string, bacaan?: Bacaan) {
  if (!selectedOutlet || addQty <= 0) return;
  setCart((prev) => {
    const idx = prev.findIndex((c) => !c.isCustom && c.product?.id === product.id);
    if (idx !== -1) {
      const newQty = prev[idx].qty + addQty;
      const discount = getDiscount(selectedOutlet.cluster, product, newQty);
      const subtotal = newQty * (product.price - (product.price * discount) / 100);
      return prev.map((c, i) => (i === idx ? { ...c, qty: newQty, discount, subtotal, inputLine: gabungInputLine(c.inputLine, inputLine), bacaan: bacaan ? [...(c.bacaan ?? []), bacaan] : c.bacaan } : c));
    }
    const discount = getDiscount(selectedOutlet.cluster, product, addQty);
    const subtotal = addQty * (product.price - (product.price * discount) / 100);
    return [...prev, { product, qty: addQty, discount, subtotal, inputLine, bacaan: bacaan ? [bacaan] : undefined }];
  });
}

/** Barang RBK yang ternyata ada stoknya (setelah dikoreksi) → pindahkan ke keranjang. */
function moveRbkToCart(item: RbkItem) {
  const product = item.product;
  if (!product) return;
  const qtyBase = item.unitType === 'box' ? item.qty * (product.isi_box || 1) : item.qty;
  const inCart = cart.filter((c) => !c.isCustom && c.product?.id === product.id).reduce((s, c) => s + c.qty, 0);
  const available = Math.max(0, (product.stock ?? 0) - inCart);
  const take = Math.min(qtyBase, available);
  if (take <= 0) {
    showNotification("Stok barang ini tidak cukup untuk dipindah ke keranjang", "error");
    return;
  }
  addProductToCart(
    product, take,
    item.source === 'bulk' ? item.inputLine : undefined,
    item.source === 'bulk' ? { nama: item.inputName, line: item.inputLine, qty: item.qty, unitType: item.unitType } : undefined,
  );
  if (take < qtyBase) {
    setRbkItems((prev) =>
      prev.map((r) =>
        r.lineNo === item.lineNo
          ? { ...r, qty: qtyBase - take, unitType: 'satuan', satuanLabel: product.satuan || 'unit', reason: 'stok_kurang' }
          : r
      )
    );
    showNotification(`${take} masuk keranjang, sisa ${qtyBase - take} tetap di RBK`, "info");
  } else {
    removeRbkItem(item.lineNo);
    showNotification(`${product.name} dipindah ke keranjang`, "success");
  }
}

/** Dari pencarian produk: barang stok 0 dicatat ke RBK (bukan ditolak begitu saja). */
function catatRbkManual(product: Product) {
  if (!selectedOutlet) {
    showNotification("Pilih outlet terlebih dahulu", "error");
    return;
  }
  const q = qty > 0 ? qty : 1;
  addRbkItems([{
    product, inputName: product.name, inputLine: '', qty: q, unitType: 'satuan',
    satuanLabel: product.satuan || 'unit', reason: 'stok_kosong', source: 'manual',
  }]);
  showNotification(`${product.name} dicatat ke daftar Barang Kosong (RBK)`, "info");
  setShowProductDropdown(false);
  setProductSearch("");
  setQty(1);
}

const MAX_FAKTUR_ITEMS = 22;

function handleAddItem() {
  if (!selectedProduct || !selectedOutlet) return;

  // Tidak ada batas — jika melebihi MAX_FAKTUR_ITEMS akan dipecah otomatis saat submit

  // Stok kurang → yang tersedia masuk keranjang, sisanya ke RBK
  const qtyInput = qtyState;
  const inCartQty = cart
    .filter((c) => !c.isCustom && c.product?.id === selectedProduct.id)
    .reduce((s, c) => s + c.qty, 0);
  const availableQty = Math.max(0, (selectedProduct.stock ?? 0) - inCartQty);
  const qty = Math.min(qtyInput, availableQty);
  if (qtyInput > availableQty) {
    addRbkItems([{
      product: selectedProduct, inputName: selectedProduct.name, inputLine: '',
      qty: qtyInput - availableQty, unitType: 'satuan', satuanLabel: selectedProduct.satuan || 'unit',
      reason: availableQty <= 0 && (selectedProduct.stock ?? 0) <= 0 ? 'stok_kosong' : 'stok_kurang', source: 'manual',
    }]);
    if (qty <= 0) {
      showNotification(`Stok ${selectedProduct.name} tidak cukup — dicatat ke daftar Barang Kosong (RBK)`, "info");
      setQty(1);
      setSelectedProduct(null);
      setProductSearch("");
      return;
    }
  }

  setCart((prev) => {
    const existing = prev.find(
      (item) => !item.isCustom && item.product && item.product.id === selectedProduct.id
    );

    const discount = getDiscount(
      selectedOutlet.cluster,
      selectedProduct,
      qty
    );

    if (existing) {
      const newQty = existing.qty + qty;

      const newDiscount = getDiscount(
        selectedOutlet.cluster,
        selectedProduct,
        newQty
      );

      const newSubtotal =
        newQty *
        (selectedProduct.price -
          (selectedProduct.price * newDiscount) / 100);

      return prev.map((item) =>
        !item.isCustom && item.product && item.product.id === selectedProduct.id
          ? {
              ...item,
              qty: newQty,
              discount: newDiscount,
              subtotal: newSubtotal,
            }
          : item
      );
    }

    const subtotal =
      qty *
      (selectedProduct.price -
        (selectedProduct.price * discount) / 100);

    return [
      ...prev,
      {
        product: selectedProduct,
        qty,
        discount,
        subtotal,
      },
    ];
  });

  showNotification(
    qty < qtyInput
      ? `${qty} ${selectedProduct.name} masuk keranjang, sisa ${qtyInput - qty} ke daftar Barang Kosong (RBK)`
      : `${selectedProduct.name} berhasil ditambahkan ke keranjang`,
    qty < qtyInput ? "info" : "success"
  );
  setQty(1);
  setSelectedProduct(null);
  setProductSearch("");
}

  // SHOW NOTIFICATION
  function showNotification(message: string, type: "success" | "error" | "info" = "success") {
    setNotification({ message, type });
    setTimeout(() => setNotification(null), 3000);
  }

  // REMOVE ITEM
  function handleRemove(index: number) {
    setCart((prev) => prev.filter((_, i) => i !== index));
  }

  // SAVE EDIT
  function handleSaveEdit(index: number) {
    const currentItem = cart[index];
    if (!currentItem) return;

    // Jika custom item yang di-convert ke regular (dipilih dari dropdown)
    if (currentItem.isCustom && editProduct) {
      const subtotal =
        editQty *
        (editProduct.price -
          (editProduct.price * editDiscount) / 100);

      setCart((prev) =>
        prev.map((item, i) =>
          i === index
            ? {
                product: editProduct,
                qty: editQty,
                discount: editDiscount,
                subtotal,
                isCustom: false,
              }
            : item
        )
      );
    }
    // Jika custom item yang tetap custom (manual input)
    else if (currentItem.isCustom && !editProduct) {
      const subtotal = (editCustomPrice || 0) * editQty;
      setCart((prev) =>
        prev.map((item, i) =>
          i === index
            ? {
                ...item,
                customName: editCustomName || item.customName,
                customPrice: editCustomPrice || item.customPrice,
                qty: editQty,
                subtotal,
              }
            : item
        )
      );
    }
    // Jika produk regular
    else {
      const selectedProductForEdit = editProduct || currentItem.product;
      if (!selectedProductForEdit) return;

      const diganti = selectedProductForEdit.id !== currentItem.product?.id;
      const bacaan = currentItem.bacaan ?? [];
      if (diganti) {
        // Sistem belajar dari koreksi di keranjang. Baris gabungan dari beberapa tulisan berbeda
        // tidak diingat, karena tidak jelas tulisan mana yang dikoreksi.
        const kunci = new Set(bacaan.map((b) => kunciAlias(b.nama, b.line)));
        if (kunci.size === 1) ingatKoreksi(bacaan[0].nama, bacaan[0].line, selectedProductForEdit);
        else if (kunci.size > 1) showNotification("Baris ini gabungan beberapa tulisan pesanan, jadi koreksinya tidak diingat", "info");
      }

      // Barang diganti: yang tidak cukup stoknya dicatat ke RBK, sama seperti saat menambah barang
      const diBarisLain = cart
        .filter((c, i) => i !== index && !c.isCustom && c.product?.id === selectedProductForEdit.id)
        .reduce((s, c) => s + c.qty, 0);
      const sisaStok = Math.max(0, (selectedProductForEdit.stock ?? 0) - diBarisLain);
      const qtyMasuk = diganti ? Math.min(editQty, sisaStok) : editQty;
      if (qtyMasuk < editQty) {
        addRbkItems([{
          product: selectedProductForEdit,
          inputName: bacaan[0]?.nama ?? selectedProductForEdit.name,
          inputLine: new Set(bacaan.map((b) => kunciAlias(b.nama, b.line))).size === 1 ? bacaan[0].line : '',
          qty: editQty - qtyMasuk, unitType: 'satuan', satuanLabel: selectedProductForEdit.satuan || 'unit',
          reason: (selectedProductForEdit.stock ?? 0) <= 0 ? 'stok_kosong' : 'stok_kurang',
          source: bacaan.length > 0 ? 'bulk' : 'manual',
        }]);
        showNotification(`Stok ${selectedProductForEdit.name} tidak cukup: ${editQty - qtyMasuk} dicatat ke RBK`, "info");
      }

      setCart((prev) => {
        // Barang pengganti sudah ada di baris lain → digabung ke sana
        const lain = diganti
          ? prev.findIndex((c, i) => i !== index && !c.isCustom && c.product?.id === selectedProductForEdit.id)
          : -1;
        const tujuan = lain !== -1 ? lain : index;
        const qtyAkhir = qtyMasuk + (lain !== -1 ? prev[lain].qty : 0);
        const discount = diganti && selectedOutlet
          ? getDiscount(selectedOutlet.cluster, selectedProductForEdit, qtyAkhir)
          : editDiscount;
        const baris: CartItem = {
          product: selectedProductForEdit,
          qty: qtyAkhir,
          discount,
          subtotal: qtyAkhir * (selectedProductForEdit.price - (selectedProductForEdit.price * discount) / 100),
          inputLine: lain !== -1 ? gabungInputLine(prev[lain].inputLine, currentItem.inputLine) : currentItem.inputLine,
          bacaan: lain !== -1 ? [...(prev[lain].bacaan ?? []), ...bacaan] : currentItem.bacaan,
        };
        return prev
          .map((item, i) => (i === tujuan ? baris : item))
          .filter((_, i) => (i !== index || lain === -1) && !(i === tujuan && qtyAkhir <= 0));
      });
    }

    tutupEdit();
  }

  // SUBMIT ORDER
  function resetAfterSubmit() {
    orderKey.current = newBatchId();
    setCart([]);
    setSelectedOutlet(null);
    setOutletSearch("");
    setProductSearch("");
    setSelectedProduct(null);
    setShippingRequest('REGULER ONGKIR');
    setOngkirExpress("");
    setQty(1);
    setRbkItems([]);
    setRbkBatchId(newBatchId());
    rbkSeq.current = 1;
    setRbkFixLine(null);
    setRbkFixSearch("");
    setJenisOrder('REGULER');
    setDitolakPromo([]);
  }

  /** Catat barang kosong ke RBK. Aman diulang: kunci batch + nomor baris. */
  async function catatRbk(outletId: string, orderId: string | null): Promise<{ count: number; error: string | null }> {
    if (rbkItems.length === 0) return { count: 0, error: null };
    const { data, error } = await cobaUlang<unknown>(() => supabase.rpc("rbk_catat", {
      p_batch_id: rbkBatchId,
      p_outlet_id: outletId,
      p_order_id: orderId,
      p_items: rbkItems.map((r) => ({
        line_no: r.lineNo,
        product_id: r.product?.id ?? null,
        input_name: r.inputName,
        input_line: r.inputLine,
        qty_input: r.qty,
        unit_type: r.unitType,
        satuan_input: r.satuanLabel,
        source: r.source === 'bulk' ? 'sales_order_wa' : 'sales_order_manual',
        jenis: !r.product && r.nsku ? 'nsku' : undefined,
      })),
    }));
    if (error) return { count: 0, error: error.message };
    const res = (data ?? {}) as { dicatat?: number; sudah_ada?: number };
    return { count: (res.dicatat ?? 0) + (res.sudah_ada ?? 0), error: null };
  }

  /** Ongkir sekali sehari per outlet: null = belum kena ongkir hari ini (atau fungsi DB belum ada). */
  async function cekOngkirHariIni(outletId: string): Promise<{ orderId: string } | null> {
    const { data, error } = await supabase.rpc('cek_ongkir_hari_ini', { p_outlet_id: outletId });
    if (error) { console.warn('cek_ongkir_hari_ini:', error.message); return null; }
    const res = (data ?? {}) as { sudah?: boolean; order_id?: string | null };
    return res.sudah && res.order_id ? { orderId: res.order_id } : null;
  }

  async function handleSubmitOrder() {
  if (submitting) return;
  if (!selectedOutlet || (cart.length === 0 && rbkItems.length === 0)) {
    setResultModal({
      type: "error",
      title: "Data Tidak Lengkap",
      message: "Pilih outlet dan tambahkan minimal 1 item ke keranjang atau ke daftar barang kosong"
    });
    return;
  }

  if (cart.length > 0 && shippingRequest === 'EXPRESS' && ongkir <= 0) {
    showNotification("Isi ongkir Express terlebih dahulu", "error");
    return;
  }

  const belumDikenali = rbkItems.filter((r) => !r.product && !r.nsku);
  if (belumDikenali.length > 0) {
    const daftar = belumDikenali.slice(0, 5).map((r) => `• ${r.inputName}`).join("\n");
    const lanjut = window.confirm(
      `Ada ${belumDikenali.length} barang BELUM TERIDENTIFIKASI:\n${daftar}\n\n` +
      `Barang ini mungkin sebenarnya ada (salah tulis/singkatan). Tekan BATAL untuk mengoreksi dulu ` +
      `dengan "🔍 Pilih barang", atau OK untuk tetap mencatatnya ke RBK.`
    );
    if (!lanjut) return;
  }

  // Catat penawaran pengganti SEKARANG (sebelum keranjang & daftar RBK dikosongkan)
  const penawaran = rbkItems.length > 0 ? barisPenawaran(rbkItems) : [];

  setSubmitting(true);
  try {
  // ---- Hanya barang kosong (tidak ada order) ----
  if (cart.length === 0) {
    const rbk = await catatRbk(selectedOutlet.id, null);
    if (rbk.error) {
      setResultModal({
        type: "error",
        title: "Gagal Mencatat RBK",
        message: `${rbk.error}. Daftar barang kosong masih tersimpan di layar — tekan simpan lagi.`,
      });
      return;
    }
    setResultModal({
      type: "success",
      title: "Barang Kosong Tercatat",
      message: `📋 ${rbk.count} barang kosong dari ${selectedOutlet.name} dicatat ke Rekap Barang Kosong.`,
      rbk: { outletName: selectedOutlet.name, cluster: selectedOutlet.cluster, baris: penawaran, gagal: false },
    });
    setTimeout(resetAfterSubmit, 100);
    return;
  }

  // Outlet ini baru saja punya order dengan isi yang sama? Minta konfirmasi dulu.
  const { data: kembar, error: kembarError } = await supabase.rpc('cek_order_kembar', {
    p_outlet_id: String(selectedOutlet.id),
    p_items: cart.filter((c) => !c.isCustom && c.product).map((c) => ({ product_id: c.product!.id, quantity: c.qty })),
  });
  if (kembarError) console.warn('cek_order_kembar:', kembarError.message);
  const daftarKembar = (kembar ?? []) as { dibuat: string; total: number; jumlah_barang: number; jumlah_sama: number }[];
  if (daftarKembar.length > 0) {
    const daftar = daftarKembar.map((k) =>
      `• ${new Date(k.dibuat).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' })} — ` +
      `Rp ${Math.round(k.total).toLocaleString('id-ID')} (${k.jumlah_sama} dari ${k.jumlah_barang} barang sama)`
    ).join("\n");
    const lanjut = window.confirm(
      `⚠️ KEMUNGKINAN ORDER DOBEL\n\n${selectedOutlet.name} sudah punya order dengan isi yang sama:\n${daftar}\n\n` +
      `Tekan BATAL untuk mengecek dulu di halaman Marketing, atau OK bila memang order baru.`
    );
    if (!lanjut) return;
  }

  // Cek ulang tepat sebelum simpan: mungkin ME lain baru saja order ke outlet ini dengan ongkir
  let ongkirOrder = ongkir;
  if (shippingRequest === 'REGULER ONGKIR') {
    const cek = await cekOngkirHariIni(selectedOutlet.id);
    if (cek) { ongkirOrder = 0; setOngkirHariIni(cek); }
  }

  // Pecah cart menjadi chunks maks MAX_FAKTUR_ITEMS
  // Ongkir dibebankan sekali, sebagai baris "Ongkos Kirim" di invoice pertama
  const chunks: CartItem[][] = [];
  const firstSize = ongkirOrder > 0 ? MAX_FAKTUR_ITEMS - 1 : MAX_FAKTUR_ITEMS;
  chunks.push(cart.slice(0, firstSize));
  for (let i = firstSize; i < cart.length; i += MAX_FAKTUR_ITEMS) {
    chunks.push(cart.slice(i, i + MAX_FAKTUR_ITEMS));
  }
  const ongkirLine = {
    product_id: null,
    product_name: `Ongkos Kirim (${shippingRequest})`,
    quantity: 1,
    price: ongkirOrder,
    discount: 0,
    is_custom: true,
    subtotal: ongkirOrder,
  };

  const toPayload = (items: CartItem[]) => items.map((item) => ({
    product_id: item.product?.id || null,
    product_name: item.isCustom ? item.customName : item.product?.name,
    quantity: item.qty,
    price: item.isCustom ? item.customPrice : item.product?.price,
    discount: item.discount,
    is_custom: item.isCustom || false,
    subtotal: item.subtotal,
    // Tanda order promo (TP / FL) — dibaca di detail invoice, PDF, ± Item
    ...(jenisOrder !== 'REGULER' && !item.isCustom ? { promo: jenisOrder } : {}),
  }));

  const daftarInvoice = chunks.map((chunk, i) => {
    const withOngkir = i === 0 && ongkirOrder > 0;
    return {
      total: chunk.reduce((acc, item) => acc + item.subtotal, 0) + (withOngkir ? ongkirOrder : 0),
      items: withOngkir ? [...toPayload(chunk), ongkirLine] : toPayload(chunk),
    };
  });

  const pesanGagal = (pesan: string) =>
    (pesan || "Terjadi kesalahan saat memproses order").replace(/Produk ID ([a-f0-9\-]+)/gi, (_match, uuid) => {
      const cartItem = cart.find(item => item.product?.id === uuid);
      return `Produk ${cartItem?.product?.name || uuid}`;
    });

  let firstOrderId: string | null = null;
  let sudahAda = false;
  let totalOrder = total + ongkirOrder;

  // Semua invoice disimpan sekaligus: satu gagal → semua batal. Kode yang sama tidak membuat order baru.
  const { data: hasil, error: batchError } = await supabase.rpc('create_sales_order_batch', {
    p_batch_key: orderKey.current,
    p_outlet_id: String(selectedOutlet.id),
    p_shipping_request: shippingRequest,
    p_orders: daftarInvoice,
  });

  if (!batchError) {
    const res = (hasil ?? {}) as { order_ids?: string[]; sudah_ada?: boolean; total?: number; ongkir?: number };
    firstOrderId = res.order_ids?.[0] ?? null;
    if (res.sudah_ada) {
      // Post sebelumnya ternyata sudah masuk: tampilkan nilai yang benar-benar tersimpan
      sudahAda = true;
      totalOrder = Number(res.total ?? totalOrder);
      ongkirOrder = Number(res.ongkir ?? ongkirOrder);
    }
  } else if (batchError.code === 'PGRST202') {
    // database/order-anti-dobel.sql belum dijalankan → cara lama, satu per satu.
    // Barang yang sudah masuk dikeluarkan dari keranjang supaya Post ulang tidak dobel.
    for (let i = 0; i < daftarInvoice.length; i++) {
      const { data, error } = await supabase.rpc("create_sales_order_v2", {
        p_outlet_id: selectedOutlet.id,
        p_total: daftarInvoice[i].total,
        p_items: daftarInvoice[i].items,
        p_shipping_request: shippingRequest,
      });
      if (error) {
        console.error(error);
        const masuk = new Set(chunks.slice(0, i).flat());
        if (masuk.size > 0) setCart((prev) => prev.filter((item) => !masuk.has(item)));
        setResultModal({
          type: "error",
          title: `Gagal Post Order (Invoice ${i + 1} dari ${chunks.length})`,
          message:
            (putusJaringan(error.message)
              ? "Sambungan terputus saat menyimpan, jadi belum pasti invoice ini masuk atau tidak. Cek dulu di halaman Marketing sebelum menekan Post Order lagi, supaya order tidak dobel."
              : pesanGagal(error.message)) +
            (masuk.size > 0 ? `\n\n${i} invoice pertama SUDAH masuk dan barangnya sudah dikeluarkan dari keranjang. Yang tersisa di keranjang belum masuk.${ongkirOrder > 0 ? ' Ongkir sudah ditagih di invoice pertama.' : ''}` : ''),
        });
        return;
      }
      if (!firstOrderId) {
        const row = (Array.isArray(data) ? data[0] : data) as { order_id?: string } | null;
        firstOrderId = row?.order_id ?? null;
      }
    }
  } else {
    console.error(batchError);
    let title = "Gagal Post Order";
    let message: string;
    if (batchError.message.includes('ORDER_SUDAH_MASUK_ISI_BEDA')) {
      orderKey.current = newBatchId();
      title = "Order Sebelumnya Sudah Masuk";
      message = "Post Order sebelumnya dari keranjang ini ternyata SUDAH masuk, sedangkan isi keranjang sekarang berbeda. Perubahan ini BELUM disimpan. Cek order tersebut di halaman Marketing dan ubah lewat ± Item, supaya order tidak dobel.";
    } else if (putusJaringan(batchError.message)) {
      message = "Sambungan terputus, jadi belum pasti order ini masuk atau tidak. Tekan Post Order lagi TANPA mengubah keranjang: bila ternyata sudah masuk, order tidak akan dibuat dua kali.";
    } else {
      message = `${pesanGagal(batchError.message)}\n\nTidak ada invoice yang tersimpan. Perbaiki keranjang, lalu Post Order lagi.`;
    }
    setResultModal({ type: "error", title, message });
    return;
  }
  // Keranjang ini sudah tersimpan: order berikutnya memakai kode baru
  orderKey.current = newBatchId();

  // Order sudah aman tersimpan → baru catat barang kosong ke RBK.
  // Jika RBK gagal, order TIDAK dibatalkan; daftar barang kosong dibiarkan agar bisa disimpan ulang.
  const rbk = await catatRbk(selectedOutlet.id, firstOrderId);

  // Store data sebelum clear
  const orderData = {
    outlet: selectedOutlet,
    items: cart,
    total: totalOrder,
    invoiceCount: chunks.length,
    shipping: shippingRequest,
    ongkir: ongkirOrder,
    jenis: jenisOrder,
  };

  const messages: string[] = [];
  if (sudahAda) messages.push('Order ini ternyata sudah masuk pada Post sebelumnya, jadi tidak dibuat dua kali.');
  if (chunks.length > 1) {
    messages.push(`${cart.length} item dipecah otomatis menjadi ${chunks.length} invoice untuk ${selectedOutlet.name}.`);
  }
  if (rbkItems.length > 0 && rbk.error) {
    messages.push(`⚠️ ${rbkItems.length} barang kosong GAGAL dicatat ke RBK (${rbk.error}). Daftar barang kosong masih ada di layar — tekan "Simpan ke RBK" lagi.`);
  }

  setResultModal({
    type: "success",
    title: chunks.length > 1
      ? `Order Berhasil! (${chunks.length} Invoice)`
      : "Order Berhasil!",
    message: messages.length > 0 ? messages.join("\n") : undefined,
    orderData: orderData,
    rbk: penawaran.length > 0 ? { outletName: selectedOutlet.name, cluster: selectedOutlet.cluster, baris: penawaran, gagal: !!rbk.error } : undefined,
  });

  // Kurangi stok produk secara lokal — tidak perlu full refetch
  setProducts(prev => {
    const soldMap = new Map(
      cart
        .filter(item => !item.isCustom && item.product)
        .map(item => [item.product!.id, item.qty])
    );
    return prev.map(p =>
      soldMap.has(p.id) ? { ...p, stock: Math.max(0, p.stock - soldMap.get(p.id)!) } : p
    );
  });

  // Clear state setelah disimpan di modal
  setTimeout(() => {
    if (rbk.error) {
      // Order sudah masuk: kosongkan keranjang saja, outlet & daftar RBK tetap untuk disimpan ulang
      setCart([]);
    } else {
      resetAfterSubmit();
    }
  }, 100);
  } finally {
    setSubmitting(false);
  }
}

  // TOTAL
  const total = useMemo(() => {
    return cart.reduce((acc, item) => {
      const itemPrice = item.isCustom ? item.customPrice : item.product?.price;
      const priceAfterDiscount = (itemPrice || 0) * (1 - item.discount / 100);

      return acc + priceAfterDiscount * item.qty;
    }, 0);
  }, [cart]);

  // Ongkos kirim: Reguler Ongkir Rp 5.000, Express diisi manual, lainnya gratis
  const ONGKIR_REGULER = 5000;
  const ongkir =
    shippingRequest === 'REGULER ONGKIR'
      ? (ongkirHariIni ? 0 : ONGKIR_REGULER)
      : shippingRequest === 'EXPRESS'
      ? Math.max(0, Math.round(Number(ongkirExpress.replace(/\D/g, '')) || 0))
      : 0;

// Saat outlet dipilih: cek apakah hari ini outlet ini sudah kena ongkir di order lain
const outletIdTerpilih = selectedOutlet?.id;
useEffect(() => {
  setOngkirHariIni(null);
  if (!outletIdTerpilih) return;
  let batal = false;
  cekOngkirHariIni(outletIdTerpilih).then((r) => { if (!batal) setOngkirHariIni(r); });
  return () => { batal = true; };
}, [outletIdTerpilih]);

const filteredOutlets = useMemo(() => {
  if (!outletSearch) return [];
  const kw = outletSearch.toLowerCase();
  return outlets.filter(o => o.name.toLowerCase().includes(kw));
}, [outlets, outletSearch]);

// Kunci komposisi (sama dengan Si Joni): huruf kecil, tanpa akhiran "(GEN)", spasi dirapikan.
// Forte / Pot tetap berbeda karena teksnya berbeda.
const kunciKomposisi = (k: string | null | undefined) =>
  (k || '').trim().replace(/\s*\(\s*gen\s*\)\s*$/i, '').replace(/\s+/g, ' ').toLowerCase();

// Barang aktif (punya HJR) yang stoknya ready, dikelompokkan per komposisi — untuk saran pengganti di RBK
// Barang yang boleh dipilih untuk jenis order ini (Reguler = semua, Promo = hanya TP / FL)
const produkAktif = useMemo(
  () => (jenisOrder === 'REGULER' ? products : products.filter((p) => cocokJenis(p, jenisOrder))),
  [products, jenisOrder]
);

const readyByKomposisi = useMemo(() => {
  const m = new Map<string, Product[]>();
  for (const p of produkAktif) {
    if ((p.stock ?? 0) <= 0 || (p.price ?? 0) <= 0) continue;
    const key = kunciKomposisi(p.komposisi);
    if (!key) continue;
    const list = m.get(key) ?? [];
    list.push(p);
    m.set(key, list);
  }
  for (const list of m.values()) list.sort((a, b) => (b.stock ?? 0) - (a.stock ?? 0));
  return m;
}, [produkAktif]);

/** Kekuatan dosis dari nama barang, mis. "300MG", "5%", "125MG/5ML" → dirapikan untuk dibandingkan */
const kekuatanDosis = (nama: string) =>
  (nama.match(/\d+(?:[.,]\d+)?\s*(?:mg|mcg|g|gr|gram|ml|%|iu)(?:\s*\/\s*\d*(?:[.,]\d+)?\s*(?:ml|g|gr))?/gi) ?? [])
    .map((t) => t.toLowerCase().replace(/\s+/g, '').replace(',', '.').replace(/gram|gr/, 'g'))
    .join('+');

/** Saran pengganti: komposisi sama, stok ready (dikurangi yang sudah di keranjang), bukan barang itu sendiri */
function saranPengganti(item: RbkItem): { product: Product; sisa: number; dosisBeda: boolean; diskon: number; hargaNet: number }[] {
  const product = item.product;
  if (!product) return [];
  const key = kunciKomposisi(product.komposisi);
  if (!key) return [];
  const kuatAsli = kekuatanDosis(product.name);
  // Urutan: kekuatan dosis sama (mis. 300MG / 5%) → bukan barang ED → stok terbanyak
  const skor = (p: Product) => (kuatAsli && kekuatanDosis(p.name) === kuatAsli ? 0 : 2) + (/^ED\d/i.test(p.name) ? 1 : 0);
  return (readyByKomposisi.get(key) ?? [])
    .filter((p) => p.id !== product.id && p.nomor_barang !== product.nomor_barang)
    .sort((a, b) => skor(a) - skor(b) || (b.stock ?? 0) - (a.stock ?? 0))
    .map((p) => ({
      product: p,
      dosisBeda: !!kuatAsli && !!kekuatanDosis(p.name) && kekuatanDosis(p.name) !== kuatAsli,
      sisa: (p.stock ?? 0) - cart.filter((c) => !c.isCustom && c.product?.id === p.id).reduce((s, c) => s + c.qty, 0),
    }))
    .filter((x) => x.sisa > 0)
    .slice(0, 5)
    .map((x) => {
      // Harga sesuai cluster outlet & qty yang akan masuk keranjang (sama dengan rumus keranjang)
      const qtyMinta = item.unitType === 'box' ? item.qty * (x.product.isi_box || 1) : item.qty;
      const diskon = getDiscount(selectedOutlet?.cluster ?? null, x.product, Math.max(1, Math.min(qtyMinta, x.sisa)));
      return { ...x, diskon, hargaNet: Math.round(x.product.price * (1 - diskon / 100)) };
    });
}

/** Ringkas barang kosong + pengganti (harga sesuai cluster outlet) untuk penawaran. */
function barisPenawaran(items: RbkItem[]): PenawaranBaris[] {
  return items.map((item) => ({
    nama: item.product?.name ?? item.nskuNama ?? item.inputName,
    qtyLabel: `${item.qty.toLocaleString('id-ID')} ${item.satuanLabel}`,
    alasan: item.reason,
    nsku: !item.product && !!item.nsku,
    pengganti: saranPengganti(item).map(({ product: p, hargaNet, diskon, dosisBeda, sisa }) => ({
      nama: p.name, hargaNet, satuan: p.satuan, diskon, dosisBeda, stok: sisa,
    })),
  }));
}

/** Copy teks penawaran ke clipboard (untuk dikirim ke outlet lewat WhatsApp). */
function copyPenawaran(namaOutlet: string, baris: PenawaranBaris[]) {
  const teks = teksPenawaran(namaOutlet, baris);
  if (!teks) return;
  const jumlah = baris.filter((b) => b.pengganti.length > 0).length;
  navigator.clipboard.writeText(teks).then(
    () => showNotification(jumlah > 1 ? `Penawaran pengganti untuk ${jumlah} barang disalin` : "Penawaran pengganti disalin", "success"),
    () => showNotification("Gagal menyalin teks", "error")
  );
}

/** Salin penawaran barang pengganti (nama + harga sesuai cluster outlet) untuk dikirim ke outlet. */
function salinPengganti(items: RbkItem[]) {
  copyPenawaran(selectedOutlet?.name ?? '', barisPenawaran(items));
}

/** Outlet setuju barang pengganti → masuk keranjang, barang asli keluar dari RBK
 *  (bila stok pengganti tidak cukup untuk semua, sisanya tetap di RBK). */
function tambahPengganti(item: RbkItem, pengganti: Product) {
  const qtyMinta = item.unitType === 'box' ? item.qty * (pengganti.isi_box || 1) : item.qty;
  const inCart = cart.filter((c) => !c.isCustom && c.product?.id === pengganti.id).reduce((s, c) => s + c.qty, 0);
  const take = Math.min(qtyMinta, Math.max(0, (pengganti.stock ?? 0) - inCart));
  if (take <= 0) {
    showNotification("Stok barang pengganti tidak cukup", "error");
    return;
  }
  const namaAsli = item.product?.name ?? item.inputName;
  addProductToCart(pengganti, take, `pengganti ${namaAsli}${item.inputLine ? ` (${item.inputLine})` : ''}`);
  if (take < qtyMinta) {
    const satuan = item.product?.satuan || pengganti.satuan || 'unit';
    setRbkItems((prev) =>
      prev.map((r) =>
        r.lineNo === item.lineNo
          ? { ...r, qty: qtyMinta - take, unitType: 'satuan', satuanLabel: satuan, reason: 'stok_kurang' }
          : r
      )
    );
    showNotification(
      `Berhasil menambahkan barang pengganti "${pengganti.name}" x ${take}. Stok pengganti hanya cukup ${take} dari ${qtyMinta}, sisa ${qtyMinta - take} ${satuan} ${namaAsli} tetap di RBK.`,
      "success"
    );
  } else {
    removeRbkItem(item.lineNo);
    showNotification(
      `Berhasil menambahkan barang pengganti "${pengganti.name}" x ${take}. ${namaAsli} dihapus dari RBK.`,
      "success"
    );
  }
}

// Data barang yang sudah disiapkan untuk pencocokan teks pesanan
const indeksBarang = useMemo(
  () => buatIndeks(products, (p) => ({
    nama: p.name, nb: p.nomor_barang, satuan: p.satuan, stok: p.stock ?? 0, harga: p.price ?? 0, komposisi: p.komposisi,
  })),
  [products]
);

// Pencarian barang (cari satu barang, ganti barang, koreksi RBK) hanya dari barang jenis order ini
const indeksAktif = useMemo(
  () => (jenisOrder === 'REGULER' ? indeksBarang : buatIndeks(produkAktif, (p) => ({
    nama: p.name, nb: p.nomor_barang, satuan: p.satuan, stok: p.stock ?? 0, harga: p.price ?? 0, komposisi: p.komposisi,
  }))),
  [jenisOrder, indeksBarang, produkAktif]
);

const filteredProducts = useMemo(() => cariBarang(productSearch, indeksAktif, 60), [productSearch, indeksAktif]);

  return (
    <div className="min-h-screen bg-gray-100 text-gray-800 sm:p-6" style={{ colorScheme: 'light' }}>
      <div className="max-w-3xl mx-auto">

        {/* HEADER */}
        <header className="sticky top-0 z-20 bg-white border-b border-gray-200 sm:static sm:border sm:rounded-xl px-3 sm:px-5 py-2.5 flex items-center gap-2">
          <button
            type="button"
            onClick={() => router.push('/marketing')}
            aria-label="Kembali ke Marketing"
            className="h-10 w-10 shrink-0 rounded-lg text-xl text-gray-700 hover:bg-gray-100"
          >
            ←
          </button>
          <div className="min-w-0">
            <h1 className="text-lg font-bold leading-tight">Sales Order</h1>
            {selectedOutlet && <div className="text-xs text-gray-600 truncate">{selectedOutlet.name}</div>}
          </div>
        </header>

        {/* NOTIFICATION TOAST */}
        {notification && (
          <div
            role="status"
            className={`fixed top-16 inset-x-3 sm:left-auto sm:right-4 sm:top-4 sm:max-w-md max-h-48 overflow-y-auto px-4 py-3 rounded-lg shadow-lg text-white text-sm font-medium whitespace-pre-line break-words z-[60] ${
              notification.type === "success" ? "bg-green-700" :
              notification.type === "error" ? "bg-red-600" :
              "bg-blue-700"
            }`}
          >
            {notification.message}
          </div>
        )}

        <div className="p-3 sm:px-0 sm:py-4 space-y-3">

        {/* PERINGATAN: data barang tidak termuat */}
        {(productsStatus === 'empty' || productsStatus === 'error') && (
          <div className="bg-red-50 border border-red-400 text-red-700 rounded-xl p-3 text-sm">
            <strong>⚠️ Data barang tidak termuat.</strong> Periksa sinyal dan pastikan sudah login, lalu muat ulang halaman.
            Selama data barang kosong, Proses Bulk dinonaktifkan agar pesanan tidak salah masuk ke Barang Kosong.
          </div>
        )}

        {/* OUTLET & PENGIRIMAN */}
        <section className="bg-white border border-gray-200 rounded-xl p-3 sm:p-5 space-y-3">
          <div ref={outletRef}>
            <label htmlFor="so-outlet" className="block mb-1 text-sm font-semibold">Outlet</label>
            <input
              id="so-outlet"
              type="text"
              autoComplete="off"
              placeholder="Ketik nama outlet..."
              value={outletSearch}
              onFocus={() => setShowOutletDropdown(true)}
              onChange={(e) => {
                setOutletSearch(e.target.value);
                setSelectedOutlet(null);
                setShowOutletDropdown(true);
              }}
              className={kelasInput}
            />
            {showOutletDropdown && outletSearch && !selectedOutlet && (
              <div className="mt-1 max-h-64 overflow-y-auto border border-gray-300 rounded-lg bg-white divide-y divide-gray-100">
                {filteredOutlets.slice(0, 50).map((o) => (
                  <button
                    type="button"
                    key={o.id}
                    onClick={() => {
                      setSelectedOutlet(o);
                      setOutletSearch(o.name);
                      setShowOutletDropdown(false);
                    }}
                    className="block w-full text-left px-3 py-2.5 hover:bg-blue-50"
                  >
                    <span className="font-medium">{o.name}</span>
                    {o.status === 'OFF' && (
                      <span className="ml-2 text-xs px-1.5 py-0.5 rounded bg-red-100 text-red-700 font-semibold">OFF</span>
                    )}
                    <span className="block text-xs text-gray-500">{o.nio || '-'} · {o.me || '-'}</span>
                  </button>
                ))}
                {filteredOutlets.length === 0 && (
                  <div className="px-3 py-3 text-sm text-gray-500">Outlet tidak ditemukan</div>
                )}
              </div>
            )}
          </div>

          {/* OUTLET INFO */}
          {selectedOutlet && (
            <div className="bg-blue-50 rounded-lg p-3 text-sm space-y-2">
              {selectedOutlet.status === 'OFF' && (
                <div className="px-2 py-1 rounded bg-red-100 text-red-700 font-semibold">
                  ⚠️ Outlet berstatus OFF (tidak aktif) di data outlet
                </div>
              )}
              <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
                <div>
                  <dt className="text-xs text-gray-600">Limit tersedia</dt>
                  <dd className="font-bold">Rp {(limitEfektif(selectedOutlet.limit_rupiah, selectedOutlet.hc) - (selectedOutlet.current_saldo || 0)).toLocaleString('id-ID')}</dd>
                </div>
                <div>
                  <dt className="text-xs text-gray-600">Saldo piutang</dt>
                  <dd className="font-bold">Rp {(selectedOutlet.current_saldo || 0).toLocaleString('id-ID')}</dd>
                </div>
              </dl>
              <div className="text-gray-700">
                {[
                  `${selectedOutlet.me || '-'}${selectedOutlet.rayon ? ` ${selectedOutlet.rayon}` : ''}`,
                  `Cluster ${selectedOutlet.cluster || '-'}`,
                  `TOP ${selectedOutlet.top_label && !/^\d+$/.test(selectedOutlet.top_label) ? selectedOutlet.top_label : `${selectedOutlet.top_hari || '-'} hari`}`,
                  selectedOutlet.hc ? `HC ${selectedOutlet.hc}${['A', 'B'].includes(selectedOutlet.hc) ? ' (limit +10%)' : ''}` : null,
                  selectedOutlet.due ? `DUE ${selectedOutlet.due} hari` : null,
                ].filter(Boolean).join(' · ')}
              </div>
              {(selectedOutlet.list_merah || 0) > 0 && (
                <div className="text-red-700 font-semibold">
                  🔴 List merah: Rp {Number(selectedOutlet.list_merah).toLocaleString('id-ID')}
                </div>
              )}
            </div>
          )}

          <div>
            <label htmlFor="so-kirim" className="block mb-1 text-sm font-semibold">Pengiriman</label>
            <select
              id="so-kirim"
              value={shippingRequest}
              onChange={(e) => setShippingRequest(e.target.value as 'OTS' | 'REGULER ONGKIR' | 'REGULER FREE ONGKIR' | 'EXPRESS' | 'SAME DAY')}
              className={kelasInput}
            >
              <option value="OTS">OTS</option>
              <option value="REGULER ONGKIR">Reguler Ongkir (Rp {ONGKIR_REGULER.toLocaleString('id-ID')})</option>
              <option value="REGULER FREE ONGKIR">Reguler Free Ongkir</option>
              <option value="EXPRESS">Express</option>
              <option value="SAME DAY">Same Day</option>
            </select>
            {shippingRequest === 'REGULER ONGKIR' && ongkirHariIni && (
              <p className="mt-2 text-sm text-green-800 bg-green-50 border border-green-200 rounded-lg px-3 py-2">
                ✓ Ongkir sudah dikenakan di order hari ini (order {ongkirHariIni.orderId.slice(0, 8).toUpperCase()}), order ini tidak kena ongkir lagi.
              </p>
            )}
            {shippingRequest === 'EXPRESS' && (
              <div className="mt-2">
                <label htmlFor="so-ongkir" className="block mb-1 text-sm font-semibold">Ongkir Express (Rp) *</label>
                <input
                  id="so-ongkir"
                  type="text"
                  inputMode="numeric"
                  placeholder="contoh: 25000"
                  value={ongkirExpress ? Number(ongkirExpress.replace(/\D/g, '') || 0).toLocaleString('id-ID') : ''}
                  onChange={(e) => setOngkirExpress(e.target.value.replace(/\D/g, ''))}
                  className={kelasInput}
                />
              </div>
            )}
          </div>
        </section>

        {/* JENIS ORDER */}
        <section className="bg-white border border-gray-200 rounded-xl p-3 sm:p-5" aria-labelledby="so-jenis">
          <div id="so-jenis" className="mb-2 text-sm font-semibold">Jenis order</div>
          <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-labelledby="so-jenis">
            {(['REGULER', 'TP', 'FL'] as JenisOrder[]).map((j) => {
              const aktif = jenisOrder === j;
              const warna = j === 'REGULER' ? 'bg-blue-600 border-blue-600' : j === 'TP' ? 'bg-orange-600 border-orange-600' : 'bg-red-600 border-red-600';
              return (
                <button
                  key={j}
                  type="button"
                  role="radio"
                  aria-checked={aktif}
                  onClick={() => gantiJenisOrder(j)}
                  className={`min-h-11 px-2 rounded-lg border text-sm font-semibold ${aktif ? `${warna} text-white` : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'}`}
                >
                  {LABEL_JENIS[j]}
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-xs text-gray-600">
            {jenisOrder === 'REGULER'
              ? 'Semua barang, harga sesuai cluster outlet.'
              : `Hanya barang berkode ${jenisOrder} (${produkAktif.length} barang). Diskon promo: F1 25% · F2 22,5% · F3 20% · F4 15% (CG/ED & stripan tetap). Tidak bisa dicampur dengan jenis lain.`}
          </p>
        </section>

        {/* TAMBAH BARANG */}
        <section className="bg-white border border-gray-200 rounded-xl p-3 sm:p-5 space-y-4">
          <div>
            <label htmlFor="so-bulk" className="block mb-1 text-sm font-semibold">Tempel pesanan (Bulk)</label>
            <textarea
              id="so-bulk"
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              placeholder={`Satu barang per baris, contoh:\nKolicgon 1 box\nVesperum tab 1 box\nLambucid sy 60ml 2 btl`}
              className={kelasInput}
              rows={5}
            />
            <button
              type="button"
              onClick={handleBulkAdd}
              disabled={productsStatus !== 'ok' || !bulkText.trim()}
              className="mt-2 w-full sm:w-auto min-h-11 px-5 rounded-lg bg-purple-600 text-white font-semibold hover:bg-purple-700 disabled:opacity-50"
            >
              {productsStatus === 'loading' ? 'Memuat data barang...' : 'Proses Bulk'}
            </button>
            {ditolakPromo.length > 0 && (
              <div className="mt-3 rounded-lg border border-red-300 bg-red-50 p-3 text-sm" role="alert">
                <div className="flex justify-between items-start gap-2">
                  <div className="font-semibold text-red-800">
                    {ditolakPromo.length} barang ditolak — bukan barang {LABEL_JENIS[jenisOrder]}:
                  </div>
                  <button type="button" onClick={() => setDitolakPromo([])} aria-label="Tutup daftar barang ditolak"
                    className="shrink-0 min-h-9 px-2 rounded text-red-700 hover:bg-red-100">✕</button>
                </div>
                <ul className="mt-1 space-y-0.5 text-red-900">
                  {ditolakPromo.map((d, i) => (
                    <li key={i} className="break-words">• {d.line} <span className="text-red-700">→ {d.nama}</span></li>
                  ))}
                </ul>
                <p className="mt-2 text-xs text-red-700">Barang ini tidak masuk keranjang maupun RBK. Buat order Reguler terpisah untuk barang tersebut.</p>
                <button type="button"
                  onClick={() => navigator.clipboard.writeText(ditolakPromo.map((d) => d.line).join('\n')).then(() => showNotification('Daftar barang ditolak disalin', 'success'))}
                  className="mt-2 min-h-10 px-3 rounded-lg border border-red-400 bg-white text-sm font-semibold text-red-800 hover:bg-red-100">
                  📋 Copy baris yang ditolak
                </button>
              </div>
            )}
          </div>

          <div className="border-t border-gray-200 pt-4">
            <label htmlFor="so-barang" className="block mb-1 text-sm font-semibold">Atau cari satu barang</label>
            <input
              id="so-barang"
              type="text"
              autoComplete="off"
              placeholder="Cari nama barang..."
              value={productSearch}
              onFocus={() => setShowProductDropdown(true)}
              onChange={(e) => {
                setProductSearch(e.target.value);
                setSelectedProduct(null);
                setShowProductDropdown(true);
              }}
              className={kelasInput}
            />
            {showProductDropdown && !selectedProduct && productSearch.trim().length >= 2 && (
              <DaftarBarang
                barang={filteredProducts}
                onPilih={(p) => ((p.stock ?? 0) > 0 ? handleSelectProduct(p) : catatRbkManual(p))}
                labelKosong={`Habis · ketuk untuk catat ${qty > 0 ? qty : 1} ke RBK`}
              />
            )}
            <div className="mt-2 flex gap-2">
              <input
                type="number"
                inputMode="numeric"
                min={1}
                aria-label="Jumlah"
                value={qty}
                onChange={(e) => setQty(Number(e.target.value))}
                className="w-24 min-h-11 border border-gray-300 rounded-lg px-3 text-base bg-white"
              />
              <span className="self-center text-sm text-gray-600 min-w-8">{selectedProduct?.satuan || ''}</span>
              <button
                type="button"
                onClick={handleAddItem}
                disabled={!selectedProduct || !selectedOutlet}
                className="flex-1 min-h-11 px-4 rounded-lg bg-blue-600 text-white font-semibold hover:bg-blue-700 disabled:opacity-50"
              >
                Tambah
              </button>
            </div>
            {selectedProduct && !selectedOutlet && (
              <p className="mt-1 text-sm text-red-700">Pilih outlet dulu di bagian atas.</p>
            )}
          </div>
        </section>

        {/* KERANJANG */}
        {cart.length > 0 && (
          <section className="bg-white border border-gray-200 rounded-xl overflow-hidden">
            <div className="flex items-baseline justify-between gap-2 px-3 sm:px-5 py-3 border-b border-gray-200">
              <h2 className="font-bold">
                Keranjang
                {jenisOrder !== 'REGULER' && (
                  <span className={`ml-2 align-middle px-2 py-0.5 rounded text-xs font-bold text-white ${jenisOrder === 'TP' ? 'bg-orange-600' : 'bg-red-600'}`}>
                    {LABEL_JENIS[jenisOrder].toUpperCase()}
                  </span>
                )}
              </h2>
              <span className={`text-sm ${cart.length > MAX_FAKTUR_ITEMS ? 'text-blue-700 font-semibold' : 'text-gray-600'}`}>
                {cart.length} barang
                {cart.length > MAX_FAKTUR_ITEMS && ` · jadi ${Math.ceil(cart.length / MAX_FAKTUR_ITEMS)} invoice`}
              </span>
            </div>
            <ul className="divide-y divide-gray-200">
              {cart.map((item, index) => {
                const harga = (item.isCustom ? item.customPrice : item.product?.price) || 0;
                const net = harga * (1 - item.discount / 100);
                const info = [
                  item.product?.gol && `Gol ${item.product.gol}`,
                  item.product?.pro && `TP ${item.product.pro}`,
                  item.product && `Stok ${(item.product.stock ?? 0).toLocaleString('id-ID')}`,
                ].filter(Boolean).join(' · ');
                return (
                  <li key={index} className={`px-3 sm:px-5 py-3 ${item.isCustom ? 'bg-yellow-50' : ''}`}>
                    <div className="font-semibold leading-snug break-words">
                      {item.isCustom ? item.customName : item.product?.name}
                    </div>
                    {item.inputLine && (
                      <div className="text-sm text-gray-600 break-words">Dari teks: “{item.inputLine}”</div>
                    )}
                    {info && <div className="text-xs text-gray-500 mt-0.5">{info}</div>}
                    <div className="mt-1.5 flex items-end justify-between gap-3">
                      <div className="text-sm text-gray-700">
                        <span className="text-base font-bold text-gray-900">{item.qty.toLocaleString('id-ID')} {item.product?.satuan || ''}</span>
                        {' '}× Rp {Math.round(net).toLocaleString('id-ID')}
                        {item.discount > 0 && <span className="text-green-700"> (−{item.discount.toLocaleString('id-ID')}%)</span>}
                      </div>
                      <div className="font-bold whitespace-nowrap">Rp {Math.round(net * item.qty).toLocaleString('id-ID')}</div>
                    </div>
                    <div className="mt-2 flex gap-2">
                      <button
                        type="button"
                        onClick={() => bukaEdit(index)}
                        className="min-h-10 px-4 rounded-lg border border-blue-300 text-blue-700 text-sm font-semibold hover:bg-blue-50"
                      >
                        Ubah / ganti barang
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRemove(index)}
                        className="min-h-10 px-4 rounded-lg text-red-700 text-sm font-semibold hover:bg-red-50"
                      >
                        Hapus
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {/* EDIT: lembar dari bawah di HP, jendela di laptop */}
        {editingId && (() => {
          const index = parseInt(editingId.split("-")[1]);
          const item = cart[index];
          if (!item) return null;
          const dipilih = editProduct ?? item.product;
          const harga = dipilih ? dipilih.price : editCustomPrice;
          return (
            <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" aria-label="Ubah barang">
              <div className="bg-white w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl flex flex-col max-h-[92dvh]">
                <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200">
                  <h2 className="text-lg font-bold">Ubah barang</h2>
                  <button type="button" onClick={tutupEdit} aria-label="Tutup" className="h-10 w-10 rounded-lg text-xl text-gray-600 hover:bg-gray-100">✕</button>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-4">
                  <div>
                    {item.inputLine && <div className="text-sm text-gray-600 break-words">Dari teks: “{item.inputLine}”</div>}
                    <div className="font-semibold break-words">{dipilih ? dipilih.name : item.customName}</div>
                    {dipilih && (
                      <div className="text-sm text-gray-600">
                        Rp {dipilih.price?.toLocaleString('id-ID')}{dipilih.satuan ? `/${dipilih.satuan}` : ''} · Stok {(dipilih.stock ?? 0).toLocaleString('id-ID')}
                        {dipilih.gol ? ` · Gol ${dipilih.gol}` : ''}
                      </div>
                    )}
                    {editProduct && editProduct.id !== item.product?.id && (
                      <div className="mt-1 text-sm font-semibold text-green-700">✓ Akan diganti ke barang ini</div>
                    )}
                  </div>

                  <div>
                    <label htmlFor="edit-cari" className="block mb-1 text-sm font-semibold">Ganti dengan barang lain</label>
                    <input
                      id="edit-cari"
                      type="text"
                      autoComplete="off"
                      placeholder="Ketik nama barang yang benar..."
                      value={editProductSearch}
                      onChange={(e) => setEditProductSearch(e.target.value)}
                      className={kelasInput}
                    />
                    {editProductSearch.trim().length >= 2 && (
                      <DaftarBarang
                        barang={cariBarang(editProductSearch, indeksAktif)}
                        onPilih={(p) => pilihProdukEdit(item, p)}
                        labelKosong="Habis · akan dicatat ke RBK"
                      />
                    )}
                  </div>

                  {item.isCustom && !editProduct && (
                    <div>
                      <label htmlFor="edit-harga" className="block mb-1 text-sm font-semibold">Harga (Rp)</label>
                      <input
                        id="edit-harga"
                        type="number"
                        inputMode="numeric"
                        value={editCustomPrice}
                        onChange={(e) => setEditCustomPrice(Number(e.target.value))}
                        className={kelasInput}
                      />
                    </div>
                  )}

                  <div>
                    <label htmlFor="edit-qty" className="block mb-1 text-sm font-semibold">Jumlah{dipilih?.satuan ? ` (${dipilih.satuan})` : ''}</label>
                    <input
                      id="edit-qty"
                      type="number"
                      inputMode="numeric"
                      min="1"
                      value={editQty || ''}
                      onChange={(e) => {
                        const newQty = Number(e.target.value);
                        setEditQty(newQty);
                        if (selectedOutlet && dipilih) setEditDiscount(getDiscount(selectedOutlet.cluster, dipilih, newQty));
                      }}
                      className={kelasInput}
                    />
                    <div className="mt-2 flex justify-between text-sm">
                      <span className="text-gray-600">Diskon {editDiscount.toLocaleString('id-ID')}%</span>
                      <span className="font-bold">Rp {Math.round((harga || 0) * (1 - editDiscount / 100) * editQty).toLocaleString('id-ID')}</span>
                    </div>
                  </div>
                </div>

                <div className="flex gap-2 px-4 py-3 border-t border-gray-200 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
                  <button type="button" onClick={tutupEdit} className="flex-1 min-h-12 rounded-lg border border-gray-300 font-semibold text-gray-700 hover:bg-gray-50">
                    Batal
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSaveEdit(index)}
                    disabled={!(editQty > 0)}
                    className="flex-1 min-h-12 rounded-lg bg-green-700 text-white font-semibold hover:bg-green-800 disabled:opacity-50"
                  >
                    Simpan
                  </button>
                </div>
              </div>
            </div>
          );
        })()}

{/* REKAP BARANG KOSONG (RBK) */}
{rbkItems.length > 0 && (
  <div className="border border-orange-300 bg-orange-50 rounded-xl p-3 sm:p-5">
    <h3 className="font-bold text-orange-800">📋 Barang Kosong → dicatat ke RBK ({rbkItems.length})</h3>
    <p className="text-xs text-orange-700 mt-1 mb-3">
      Barang di bawah <strong>tidak masuk order/invoice</strong>. Saat disimpan, semuanya dicatat ke Rekap Barang Kosong
      agar bisa ditawarkan lagi ketika stok tersedia.
    </p>
    {rbkItems.filter((r) => saranPengganti(r).length > 0).length > 1 && (
      <button
        type="button"
        onClick={() => salinPengganti(rbkItems)}
        className="mb-3 w-full sm:w-auto min-h-11 px-4 rounded-lg bg-green-700 text-white text-sm font-semibold hover:bg-green-800"
      >
        📋 Copy semua penawaran pengganti
      </button>
    )}
    <div className="space-y-2">
      {rbkItems.map((item) => {
        const isNsku = !item.product && !!item.nsku;
        const unidentified = !item.product && !item.nsku;
        const hasStockNow = !!item.product && (item.product.stock ?? 0) > 0;
        const fixing = rbkFixLine === item.lineNo;
        const fixOptions = fixing && rbkFixSearch.trim().length >= 2
          ? cariBarang(rbkFixSearch, indeksAktif)
          : [];
        return (
          <div key={item.lineNo} className="bg-white border border-orange-200 rounded-lg p-3">
            <div className="flex justify-between gap-2">
              <div className="min-w-0">
                <div className="font-semibold text-gray-800 break-words">
                  {item.product ? item.product.name : `"${item.inputName}"`}
                </div>
                <div className="text-xs text-gray-500 mt-0.5 flex flex-wrap gap-x-2">
                  {item.product ? (
                    <>
                      <span>NB {item.product.nomor_barang || '-'} · </span>
                      <span>Stok {item.product.stock ?? 0} · </span>
                    </>
                  ) : null}
                  {item.inputLine && item.product && item.inputName.toLowerCase() !== item.product.name.toLowerCase() && (
                    <span className="italic">dari pesanan: &quot;{item.inputLine}&quot;</span>
                  )}
                </div>
              </div>
              <div className="text-right shrink-0">
                <div className="font-bold text-orange-700">{item.qty} <span className="text-xs font-normal">{item.satuanLabel}</span></div>
                <span className={`inline-block mt-1 text-[11px] px-2 py-0.5 rounded ${
                  isNsku ? 'bg-purple-100 text-purple-700' : unidentified ? 'bg-red-100 text-red-700' : item.reason === 'stok_kurang' ? 'bg-yellow-100 text-yellow-800' : 'bg-gray-200 text-gray-700'
                }`}>
                  {isNsku ? `🆕 NSKU: ${item.nskuNama ?? 'barang baru'}` : unidentified ? 'Belum teridentifikasi' : item.reason === 'stok_kurang' ? 'Sisa (stok kurang)' : 'Stok kosong'}
                </span>
              </div>
            </div>

            {item.product && !fixing && (() => {
              const saran = saranPengganti(item);
              if (saran.length === 0) return null;
              return (
                <div className="mt-2 rounded-lg bg-green-50 border border-green-200 p-2">
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <div className="text-xs font-semibold text-green-800">💊 Pengganti (komposisi sama, stok ready) — klik bila outlet setuju (masuk keranjang, keluar dari RBK):</div>
                    <button
                      type="button"
                      onClick={() => salinPengganti([item])}
                      className="shrink-0 min-h-10 px-3 rounded-lg border border-green-600 bg-white text-sm font-semibold text-green-800 hover:bg-green-100"
                    >
                      📋 Copy
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {saran.map(({ product: sp, sisa, dosisBeda, hargaNet }) => (
                      <button
                        key={sp.id}
                        type="button"
                        onClick={() => tambahPengganti(item, sp)}
                        className="text-left px-2 py-1 rounded bg-white border border-green-300 text-xs text-gray-800 hover:bg-green-100"
                      >
                        <span className="font-semibold">{sp.name}</span>
                        {dosisBeda && <span className="ml-1 text-[10px] px-1 rounded bg-orange-100 text-orange-700">⚠ dosis beda</span>}
                        <span className="text-gray-500"> · stok {sisa.toLocaleString('id-ID')} · Rp {hargaNet.toLocaleString('id-ID')}{sp.satuan ? `/${sp.satuan}` : ''}</span>
                      </button>
                    ))}
                  </div>
                </div>
              );
            })()}

            {unidentified && item.suggestions && item.suggestions.length > 0 && !fixing && (
              <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
                <span className="text-gray-500">Mungkin maksudnya:</span>
                {item.suggestions.map((sp) => (
                  <button
                    key={sp.id}
                    type="button"
                    onClick={() => fixRbkProduct(item.lineNo, sp)}
                    className="px-2 py-1 rounded bg-blue-50 border border-blue-200 text-blue-700 hover:bg-blue-100"
                  >
                    {sp.name}
                  </button>
                ))}
              </div>
            )}

            {fixing && (
              <div className="mt-2">
                <input
                  type="text"
                  autoFocus
                  value={rbkFixSearch}
                  onChange={(e) => setRbkFixSearch(e.target.value)}
                  placeholder="Ketik nama barang yang benar..."
                  className="w-full border rounded-lg p-2 text-base sm:text-sm"
                />
                {rbkFixSearch.trim().length >= 2 && (
                  <DaftarBarang barang={fixOptions} onPilih={(p) => fixRbkProduct(item.lineNo, p)} labelKosong="Habis · tetap di RBK" />
                )}
              </div>
            )}

            {rbkEditLine === item.lineNo && (
              <div className="mt-2 flex flex-wrap items-end gap-2 bg-gray-50 border rounded-lg p-2">
                <label className="text-xs text-gray-600">
                  Jumlah
                  <input
                    type="number"
                    min={1}
                    value={rbkEditQty}
                    onChange={(e) => setRbkEditQty(Number(e.target.value))}
                    className="block w-24 border rounded p-2 text-base sm:text-sm"
                  />
                </label>
                <label className="text-xs text-gray-600">
                  Satuan
                  <select
                    value={rbkEditUnit}
                    onChange={(e) => setRbkEditUnit(e.target.value as RbkItem['unitType'])}
                    className="block border rounded p-2 text-base sm:text-sm bg-white"
                  >
                    <option value="box">Box</option>
                    <option value="strip">Strip</option>
                    <option value="satuan">{item.product?.satuan || 'Satuan'}</option>
                  </select>
                </label>
                <button
                  type="button"
                  onClick={() => saveEditRbk(item.lineNo)}
                  className="text-xs px-3 py-2 rounded bg-green-600 text-white hover:bg-green-700"
                >
                  Simpan
                </button>
                <button
                  type="button"
                  onClick={() => setRbkEditLine(null)}
                  className="text-xs px-3 py-2 rounded bg-gray-200 text-gray-700"
                >
                  Batal
                </button>
              </div>
            )}

            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => (rbkEditLine === item.lineNo ? setRbkEditLine(null) : startEditRbk(item))}
                className="text-sm px-3 min-h-10 rounded-lg border border-gray-400 bg-white text-gray-800 hover:bg-gray-100"
              >
                ✏️ Edit jumlah
              </button>
              <button
                type="button"
                onClick={() => {
                  setRbkEditLine(null);
                  setRbkFixLine(fixing ? null : item.lineNo);
                  setRbkFixSearch(fixing ? "" : item.inputName);
                }}
                className="text-sm px-3 min-h-10 rounded-lg bg-blue-600 text-white hover:bg-blue-700"
              >
                {fixing ? 'Batal' : !item.product ? '🔍 Pilih barang' : '🔄 Ganti barang'}
              </button>
              {item.reason !== 'stok_kurang' && (
                <button
                  type="button"
                  onClick={() => {
                    if (isNsku) {
                      setRbkItems((prev) => prev.map((r) => (r.lineNo === item.lineNo ? { ...r, nsku: false, nskuNama: undefined } : r)));
                    } else {
                      setNskuPickLine(nskuPickLine === item.lineNo ? null : item.lineNo);
                    }
                  }}
                  className={`text-sm px-3 min-h-10 rounded-lg border ${
                    isNsku
                      ? 'border-purple-400 bg-white text-purple-700 hover:bg-purple-50'
                      : 'border-purple-600 bg-purple-600 text-white hover:bg-purple-700'
                  }`}
                >
                  {isNsku ? 'Batal NSKU' : '🆕 Barang baru (NSKU)'}
                </button>
              )}
              {hasStockNow && (
                <button
                  type="button"
                  onClick={() => moveRbkToCart(item)}
                  className="text-sm px-3 min-h-10 rounded-lg bg-green-600 text-white hover:bg-green-700"
                >
                  🛒 Pindah ke keranjang
                </button>
              )}
              <button
                type="button"
                onClick={() => removeRbkItem(item.lineNo)}
                className="text-sm px-3 min-h-10 rounded-lg bg-gray-200 text-gray-700 hover:bg-gray-300"
              >
                Hapus
              </button>
            </div>
            {nskuPickLine === item.lineNo && item.reason !== 'stok_kurang' && (
              <NskuPicker
                tulisan={item.inputName}
                daftar={nskuList}
                onBatal={() => setNskuPickLine(null)}
                onPilih={(n) => {
                  // Barang yang tadinya cocok ke NB dilepas: outlet ternyata minta barang lain (NSKU)
                  setRbkItems((prev) => prev.map((r) => (r.lineNo === item.lineNo
                    ? { ...r, product: null, reason: 'tidak_dikenali', suggestions: [], nsku: true, nskuNama: n.nama,
                        satuanLabel: r.unitType === 'box' ? 'box' : r.unitType === 'strip' ? 'strip' : 'unit' }
                    : r)));
                  setNskuAlias((m) => new Map(m).set(normNsku(item.inputName), n.id));
                  setNskuPickLine(null);
                  muatNsku().then(({ list, alias }) => { setNskuList(list); setNskuAlias(alias); });
                }}
              />
            )}
          </div>
        );
      })}
    </div>
  </div>
)}

        </div>

        {/* TOTAL & POST — selalu terlihat di bawah layar */}
        <div className="sticky bottom-0 z-20 bg-white border-t border-gray-200 sm:border sm:rounded-xl px-3 sm:px-5 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="flex items-baseline justify-between gap-2 mb-2">
            <span className="text-sm text-gray-600">
              Total{ongkir > 0 && cart.length > 0 ? ` (termasuk ongkir Rp ${ongkir.toLocaleString('id-ID')})` : ''}
            </span>
            <span className="text-xl font-bold whitespace-nowrap">
              Rp {Math.round(total + (cart.length > 0 ? ongkir : 0)).toLocaleString('id-ID')}
            </span>
          </div>
          <button
            type="button"
            onClick={handleSubmitOrder}
            disabled={submitting || !selectedOutlet || (cart.length === 0 && rbkItems.length === 0)}
            className={`w-full min-h-12 rounded-lg text-white text-lg font-bold disabled:opacity-50 ${
              cart.length === 0 && rbkItems.length > 0 ? 'bg-orange-600 hover:bg-orange-700' : 'bg-green-700 hover:bg-green-800'
            }`}
          >
            {submitting
              ? 'Menyimpan...'
              : cart.length === 0 && rbkItems.length > 0
              ? `Simpan ${rbkItems.length} ke RBK`
              : rbkItems.length > 0
              ? `Post Order + ${rbkItems.length} RBK`
              : 'Post Order'}
          </button>
        </div>

        {/* HASIL: gagal / berhasil */}
        {resultModal && (
          <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" aria-label={resultModal.title}>
            <div className="bg-white w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl flex flex-col max-h-[92dvh]">
              <div className="flex-1 min-h-0 overflow-y-auto px-4 py-5 space-y-4">
                <div className="text-center">
                  <div className="text-4xl" aria-hidden="true">{resultModal.type === 'success' ? '✅' : '⚠️'}</div>
                  <h2 className={`mt-2 text-xl font-bold ${resultModal.type === 'success' ? 'text-green-700' : 'text-red-700'}`}>{resultModal.title}</h2>
                  {resultModal.message && (
                    <p className="mt-2 text-gray-700 whitespace-pre-line break-words">{resultModal.message}</p>
                  )}
                </div>

                {resultModal.orderData && (() => {
                  const od = resultModal.orderData;
                  const hargaAsli = (it: CartItem) => (it.isCustom ? it.customPrice : it.product?.price) || 0;
                  const hemat = od.items.reduce((s, it) => s + hargaAsli(it) * (it.discount / 100) * it.qty, 0);
                  return (
                    <div className="grid grid-cols-2 gap-2 text-sm">
                      <div className="col-span-2 rounded-xl bg-green-50 border border-green-200 px-3 py-2.5">
                        <div className="text-gray-600">Total order</div>
                        <div className="text-2xl font-bold text-green-800">{rupiah(od.total)}</div>
                        {hemat > 0 && <div className="text-green-700">Hemat diskon {rupiah(hemat)}</div>}
                      </div>
                      <div className="rounded-xl border border-gray-200 px-3 py-2">
                        <div className="text-gray-600">Barang</div>
                        <div className="font-bold">{od.items.length} item</div>
                      </div>
                      <div className="rounded-xl border border-gray-200 px-3 py-2">
                        <div className="text-gray-600">Invoice</div>
                        <div className="font-bold">{od.invoiceCount ?? 1} invoice</div>
                      </div>
                      <div className="rounded-xl border border-gray-200 px-3 py-2">
                        <div className="text-gray-600">Jenis order</div>
                        <div className={`font-bold ${od.jenis === 'TP' ? 'text-orange-700' : od.jenis === 'FL' ? 'text-red-700' : ''}`}>{LABEL_JENIS[od.jenis ?? 'REGULER']}</div>
                      </div>
                      <div className="rounded-xl border border-gray-200 px-3 py-2">
                        <div className="text-gray-600">Pengiriman</div>
                        <div className="font-bold">
                          {od.shipping || '-'}{(od.ongkir ?? 0) > 0 ? ` · ongkir ${rupiah(od.ongkir!)}` : ''}
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {resultModal.rbk && (() => {
                  const { outletName, cluster, baris, gagal } = resultModal.rbk;
                  const adaPengganti = baris.filter((b) => b.pengganti.length > 0);
                  const labelAlasan = (b: PenawaranBaris) =>
                    b.nsku ? 'NSKU' : b.alasan === 'stok_kurang' ? 'Stok kurang' : b.alasan === 'tidak_dikenali' ? 'Belum dikenali' : 'Kosong';
                  return (
                    <div className={`rounded-xl border overflow-hidden ${gagal ? 'border-red-300' : 'border-amber-300'}`}>
                      <div className={`px-3 py-2.5 border-b ${gagal ? 'bg-red-50 border-red-200' : 'bg-amber-50 border-amber-200'}`}>
                        <div className="font-bold">
                          {gagal ? `⚠️ ${baris.length} barang kosong belum tercatat` : `📋 ${baris.length} barang kosong dicatat ke RBK`}
                        </div>
                        <div className="text-sm text-gray-700">
                          {adaPengganti.length > 0
                            ? `${adaPengganti.length} barang punya pengganti (komposisi sama, stok ready). Harga sudah sesuai cluster ${cluster || 'outlet'}.`
                            : 'Belum ada pengganti dengan komposisi sama yang stoknya ready.'}
                        </div>
                        {adaPengganti.length > 0 && (
                          <button
                            type="button"
                            onClick={() => copyPenawaran(outletName, baris)}
                            className="mt-2 w-full min-h-11 rounded-lg bg-green-700 text-white text-sm font-semibold hover:bg-green-800"
                          >
                            📋 Copy teks penawaran {adaPengganti.length > 1 ? `(${adaPengganti.length} barang)` : ''}
                          </button>
                        )}
                      </div>
                      <ul className="divide-y divide-gray-200">
                        {baris.map((b, i) => (
                          <li key={i} className="px-3 py-2.5">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="text-sm font-semibold break-words">{b.nama}</div>
                                <div className="text-xs text-gray-600">
                                  {b.qtyLabel} ·{' '}
                                  <span className={b.alasan === 'stok_kurang' ? 'text-amber-700 font-semibold' : 'text-red-700 font-semibold'}>{labelAlasan(b)}</span>
                                </div>
                              </div>
                              {b.pengganti.length > 0 && adaPengganti.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() => copyPenawaran(outletName, [b])}
                                  className="shrink-0 min-h-9 px-3 rounded-lg border border-green-600 bg-white text-xs font-semibold text-green-800 hover:bg-green-50"
                                >
                                  📋 Copy
                                </button>
                              )}
                            </div>
                            {b.pengganti.length > 0 && (
                              <ul className="mt-1.5 space-y-1">
                                {b.pengganti.map((p, j) => (
                                  <li key={j} className="flex justify-between gap-3 rounded-lg bg-green-50 px-2 py-1.5 text-xs">
                                    <span className="min-w-0 break-words">
                                      <span className="font-semibold text-green-900">{p.nama}</span>
                                      {p.dosisBeda && <span className="ml-1 text-amber-700">(dosis beda)</span>}
                                      <span className="block text-gray-500">stok {p.stok.toLocaleString('id-ID')}{p.diskon > 0 ? ` · disc ${p.diskon.toLocaleString('id-ID')}%` : ''}</span>
                                    </span>
                                    <span className="font-semibold whitespace-nowrap text-green-800">{rupiah(p.hargaNet)}{p.satuan ? `/${p.satuan}` : ''}</span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })()}

                {resultModal.orderData && (
                  <div className="border border-gray-200 rounded-xl overflow-hidden">
                    <div className="bg-gray-50 px-3 py-2.5 border-b border-gray-200">
                      <div className="font-bold">{resultModal.orderData.outlet.name}</div>
                      <div className="text-sm text-gray-600">
                        {resultModal.orderData.outlet.me || '-'} · Cluster {resultModal.orderData.outlet.cluster || '-'} · Tempo {resultModal.orderData.outlet.top_hari || '-'} hari
                      </div>
                    </div>
                    <ul className="divide-y divide-gray-200">
                      {resultModal.orderData.items.map((item, i) => {
                        const net = ((item.isCustom ? item.customPrice : item.product?.price) || 0) * (1 - item.discount / 100);
                        return (
                          <li key={i} className="px-3 py-2.5">
                            <div className="text-sm font-semibold break-words">{item.isCustom ? item.customName : item.product?.name}</div>
                            <div className="flex justify-between gap-3 text-sm">
                              <span className="text-gray-600">
                                {item.qty.toLocaleString('id-ID')} {item.product?.satuan || ''} × {rupiah(net)}
                                {item.discount > 0 && ` (−${item.discount.toLocaleString('id-ID')}%)`}
                              </span>
                              <span className="font-semibold whitespace-nowrap">{rupiah(net * item.qty)}</span>
                            </div>
                          </li>
                        );
                      })}
                      {(resultModal.orderData.ongkir ?? 0) > 0 && (
                        <li className="px-3 py-2.5 flex justify-between gap-3 text-sm">
                          <span className="text-gray-600">Ongkos Kirim ({resultModal.orderData.shipping})</span>
                          <span className="font-semibold whitespace-nowrap">{rupiah(resultModal.orderData.ongkir!)}</span>
                        </li>
                      )}
                    </ul>
                    <div className="flex justify-between items-baseline px-3 py-3 bg-green-50 border-t border-gray-200">
                      <span className="font-semibold">Total order</span>
                      <span className="text-xl font-bold text-green-800">{rupiah(resultModal.orderData.total)}</span>
                    </div>
                  </div>
                )}
              </div>
              <div className="px-4 py-3 border-t border-gray-200 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
                <button type="button" onClick={() => setResultModal(null)} className="w-full min-h-12 rounded-lg bg-gray-800 text-white font-semibold hover:bg-gray-900">
                  Tutup
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const kelasInput = 'w-full min-h-11 border border-gray-300 rounded-lg px-3 py-2 text-base bg-white text-gray-900 placeholder:text-gray-500';

/** Daftar hasil cari barang. Tampil di alur halaman (bukan melayang) supaya tidak terpotong di HP. */
function DaftarBarang({ barang, onPilih, labelKosong }: { barang: Product[]; onPilih: (p: Product) => void; labelKosong: string }) {
  if (barang.length === 0) {
    return <div className="mt-1 px-3 py-3 text-sm text-gray-600 border border-gray-300 rounded-lg">Barang tidak ditemukan. Coba ketik sebagian nama saja.</div>;
  }
  return (
    <div className="mt-1 max-h-72 overflow-y-auto border border-gray-300 rounded-lg bg-white divide-y divide-gray-100">
      {barang.map((p) => {
        const habis = (p.stock ?? 0) <= 0;
        return (
          <button key={p.id} type="button" onClick={() => onPilih(p)} className="block w-full text-left px-3 py-2.5 hover:bg-blue-50">
            <span className="block text-sm font-semibold break-words">{p.name}</span>
            <span className="block text-xs text-gray-600">
              Rp {(p.price ?? 0).toLocaleString('id-ID')}{p.satuan ? `/${p.satuan}` : ''} ·{' '}
              {habis ? <span className="text-red-700 font-semibold">{labelKosong}</span> : `Stok ${p.stock.toLocaleString('id-ID')}`}
              {p.gol ? ` · Gol ${p.gol}` : ''}{p.pro ? ` · TP ${p.pro}` : ''}
            </span>
            {p.komposisi && <span className="block text-xs text-gray-500 truncate">{p.komposisi}</span>}
          </button>
        );
      })}
    </div>
  );
}
