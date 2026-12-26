'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { logOut } from '@/lib/auth';
import { getInvoicesByMarketing, updateInvoice, getPendingInvoicesByMarketing } from '@/lib/orders';
import { waktuDb } from '@/lib/waktu';
import { getOutlets } from '@/lib/export';
import type { ExportRow } from '@/lib/export';
import { useAuth, useRoleCheck, useAutoRefresh } from '@/lib/hooks';
import { LoadingSpinner, PageHeader } from '@/app/components/UIComponents';
import ShippingBadge from '@/app/components/ShippingBadge';
import { isBelumRelease, parseInvoiceItemsForPDF } from '@/lib/invoice-pdf';
import LihatInvoice from '@/app/components/LihatInvoice';
import { getFakturImages, FakturImage } from '@/lib/faktur-images';
import { createDiscountRequest, getDiscountRequests, type DiscountRequest, getInvoiceFilterOptionsReadOnly, getFilteredInvoiceHistoryReadOnly, type InvoiceHistory } from '@/lib/discount-requests';
import { getSalesReport } from '@/lib/sales-report';
import InvoiceAgingTable from '@/app/components/InvoiceAgingTable';
import DaftarHargaTable from '@/app/components/DaftarHargaTable';
import RekapBarangKosong from '@/app/components/RekapBarangKosong';
import BarangPromo from '@/app/components/BarangPromo';
import LabelPromo from '@/app/components/LabelPromo';
import UbahItemOrder from '@/app/components/UbahItemOrder';

type MarketingInvoice = {
  id: string;
  amount?: number;
  notes?: string;
  pb?: boolean;
  outlet?: { name?: string; NIO?: string; nio?: string; me?: string; cluster?: string; top_hari?: number };
  invoice_number?: string;
  faktur_number?: string;
  order_created_at?: string;
  created_at?: string;
  released_at?: string;
  status?: string;
  logistik_in_status?: string;
  packing_officer_name?: string;
  packing_notes?: string;
  faktur_status?: string;
  faktur_officer_name?: string;
  faktur_notes?: string;
  keuangan_notes?: string;
  outlet_id?: string;
  order_id?: string;
  shipping_request?: string;
  shipment_status?: string;
  packing_verified_at?: string;
  faktur_verified_at?: string;
  expedisi_officer_name?: string;
  shipment_plan?: string;
  shipment_date?: string;
  delivery_notes?: string;
  delivery_date?: string;
  items?: Array<{ product_name?: string; qty?: number; price?: number; discount?: number; subtotal?: number; [key: string]: unknown }>;
};

type Product = {
  id: string;
  nama_barang: string;
  harga_jual_ragasi?: number;
  stok?: number;
  golongan_barang?: string;
  komposisi?: string;
};

type DiscountItem = {
  key: string;
  productId: string;
  productSearch: string;
  productData: Product | null;
  discountPercentage: string;
  quantity: string;
  showDropdown: boolean;
};

type SalesReportRowMkt = {
  no_outlet: string; nama_outlet: string; status: string; me: string;
  cluster: string; kelompok: string; target: number; pencapaian: number;
  pt_persen: number; pt_selisih: number; t_poin: number; p_poin: number; poin_persen: number;
};

const MONTH_NAMES_MKT = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const blnLabelMkt = (bln: number): string => {
  if (bln >= 100) {
    const month = bln % 100;
    const yr = Math.floor(bln / 100);
    return `${MONTH_NAMES_MKT[month] || `${month}`} '${yr}`;
  }
  return MONTH_NAMES_MKT[bln] || `Bln ${bln}`;
};

function SearchableSelectMkt({
  value, onChange, options, placeholder, icon,
}: {
  value: string;
  onChange: (v: string) => void;
  options: string[];
  placeholder: string;
  icon?: string;
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
        setQuery('');
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const filtered = query.trim()
    ? options.filter(o => o.toLowerCase().includes(query.toLowerCase()))
    : options;

  return (
    <div ref={ref} className="relative w-full">
      <div className="flex items-center gap-2 px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg">
        {icon && <span className="flex-shrink-0">{icon}</span>}
        <input
          className="bg-transparent text-white text-sm outline-none flex-1 min-w-0 placeholder-gray-400"
          placeholder={value === 'all' ? placeholder : ''}
          value={open ? query : (value === 'all' ? '' : value)}
          onChange={e => { setQuery(e.target.value); setOpen(true); }}
          onFocus={() => { setOpen(true); setQuery(''); }}
        />
        {value !== 'all' && !open && (
          <button
            className="text-gray-500 hover:text-gray-300 flex-shrink-0 text-xs"
            onMouseDown={e => { e.preventDefault(); onChange('all'); }}
          >✕</button>
        )}
        <span className="text-gray-500 text-xs flex-shrink-0">{open ? '▲' : '▼'}</span>
      </div>
      {open && (
        <div className="absolute top-full left-0 right-0 mt-1 bg-gray-800 border border-gray-700 rounded-lg z-30 max-h-64 overflow-y-auto shadow-xl">
          <div
            className="px-3 py-2 text-sm text-gray-400 hover:bg-gray-700 cursor-pointer border-b border-gray-700"
            onMouseDown={() => { onChange('all'); setQuery(''); setOpen(false); }}
          >
            {icon} {placeholder}
          </div>
          {filtered.slice(0, 300).map(o => (
            <div
              key={o}
              className={`px-3 py-2 text-sm cursor-pointer hover:bg-gray-700 ${value === o ? 'bg-blue-900 text-blue-200' : 'text-gray-300'}`}
              onMouseDown={() => { onChange(o); setQuery(''); setOpen(false); }}
            >
              {o}
            </div>
          ))}
          {filtered.length === 0 && (
            <div className="px-3 py-2 text-sm text-gray-500 italic">Tidak ditemukan</div>
          )}
          {filtered.length > 300 && (
            <div className="px-3 py-2 text-xs text-gray-500">Ketik untuk mempersempit ({filtered.length} hasil)</div>
          )}
        </div>
      )}
    </div>
  );
}

const MENU_TAB = [
  { key: 'sales', label: 'Sales Pending', icon: '🕒' },
  { key: 'invoices', label: 'Invoices', icon: '🧾' },
  { key: 'barang-kosong', label: 'Barang Kosong', icon: '📋' },
  { key: 'barang-promo', label: 'Barang Promo', icon: '🏷️' },
  { key: 'pengajuan-diskon', label: 'Pengajuan Diskon', icon: '💰' },
  { key: 'pengajuan-limit', label: 'Limit', icon: '📊' },
  { key: 'data-outlet', label: 'Outlet', icon: '🏪' },
  { key: 'historis-pengambilan', label: 'Historis', icon: '📈' },
  { key: 'report-sales', label: 'Report Sales', icon: '📊' },
  { key: 'cek-faktur', label: 'Cek Faktur', icon: '🔎' },
  { key: 'daftar-harga', label: 'Daftar Harga', icon: '💵' },
] as const;

export default function MarketingDashboard() {
  const router = useRouter();
  const { user, userProfile, loading } = useAuth();
  const { hasAccess } = useRoleCheck(['marketing', 'super_admin']);

  const [tab, setTab] = useState<'sales' | 'invoices' | 'pengajuan-diskon' | 'pengajuan-limit' | 'data-outlet' | 'historis-pengambilan' | 'report-sales' | 'cek-faktur' | 'daftar-harga' | 'barang-kosong' | 'barang-promo'>('sales');
  // Menu samping: laci di HP (tertutup awalnya), kolom di layar lebar (terbuka awalnya)
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuDesktop, setMenuDesktop] = useState(true);
  const [pendingInvoices, setPendingInvoices] = useState<MarketingInvoice[]>([]);
  const [invoices, setInvoices] = useState<MarketingInvoice[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  
  // Search state
  const [searchSalesOrder, setSearchSalesOrder] = useState('');
  // Periode ringkasan Release / Reject / Pending di tab Sales Pending
  const [periodeRingkas, setPeriodeRingkas] = useState<'today' | 'month' | 'all'>('month');
  const [searchInvoices, setSearchInvoices] = useState('');
  
  // Edit invoice modal state
  const [showEditModal, setShowEditModal] = useState(false);
  const [editingInvoice, setEditingInvoice] = useState<MarketingInvoice | null>(null);
  // Invoice yang barangnya sedang diubah (± Item)
  const [ubahItemInvoice, setUbahItemInvoice] = useState<MarketingInvoice | null>(null);
  // Tampilan invoice berbentuk gambar (Download PDF / Kirim Gambar ke outlet)
  const [lihatInvoice, setLihatInvoice] = useState<MarketingInvoice | null>(null);
  const [editNotes, setEditNotes] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  // Detail modal state for released invoices
  const [showDetailModal, setShowDetailModal] = useState(false);
  const [detailInvoice, setDetailInvoice] = useState<MarketingInvoice | null>(null);

  // Faktur images modal state
  const [showFakturPhotosModal, setShowFakturPhotosModal] = useState(false);
  const [fakturPhotos, setFakturPhotos] = useState<FakturImage[]>([]);
  const [loadingFakturPhotos, setLoadingFakturPhotos] = useState(false);

  // Date filter state for invoices
  const [dateFilter, setDateFilter] = useState<'today' | '1week' | '1month' | '1q' | 'all'>('all');

  // New Features - Modal states
  const [showDiscountRequestModal, setShowDiscountRequestModal] = useState(false);
  const [showLimitRequestModal, setShowLimitRequestModal] = useState(false);
  const [showOutletDataModal, setShowOutletDataModal] = useState(false);
  const [showHistoryModal, setShowHistoryModal] = useState(false);

  // New Features - Form states
  const [discountReason, setDiscountReason] = useState('');
  const [discountPercentage, setDiscountPercentage] = useState('');
  const [limitAmount, setLimitAmount] = useState('');
  const [limitReason, setLimitReason] = useState('');

  // Data Outlet states
  const [outlets, setOutlets] = useState<ExportRow[]>([]);
  const [outletSearchQuery, setOutletSearchQuery] = useState('');
  const [loadingOutlets, setLoadingOutlets] = useState(false);

  // Pengajuan Diskon - Dropdown states
  const [products, setProducts] = useState<Product[]>([]);
  const [loadingProducts, setLoadingProducts] = useState(false);
  const [selectedOutletDiscount, setSelectedOutletDiscount] = useState<string>('');
  const [outletSearchDiscount, setOutletSearchDiscount] = useState('');
  const [showOutletDropdown, setShowOutletDropdown] = useState(false);
  const [startDateDiscount, setStartDateDiscount] = useState('');
  const [endDateDiscount, setEndDateDiscount] = useState('');
  const [submittingDiscount, setSubmittingDiscount] = useState(false);
  const [discountItems, setDiscountItems] = useState<DiscountItem[]>([
    { key: '0', productId: '', productSearch: '', productData: null, discountPercentage: '', quantity: '1', showDropdown: false },
  ]);

  // Pengajuan Diskon - List states
  const [discountRequests, setDiscountRequests] = useState<DiscountRequest[]>([]);
  const [loadingDiscountRequests, setLoadingDiscountRequests] = useState(false);

  // Historis Penjualan Pivot states
  const [invoiceCount, setInvoiceCount] = useState<number>(-1);
  const [filteredInvoiceHistory, setFilteredInvoiceHistory] = useState<InvoiceHistory[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [loadingFilter, setLoadingFilter] = useState(false);
  const [filterOutlet, setFilterOutlet] = useState('all');
  const [filterNamaBarang, setFilterNamaBarang] = useState('all');
  const [filterPrinciple, setFilterPrinciple] = useState('all');
  const [filterME, setFilterME] = useState('all');
  const [filterKomposisi, setFilterKomposisi] = useState('all');
  // Refs to track active filters so fetchInvoiceHistory can re-apply them after auth re-trigger
  const filterOutletRef = useRef('all');
  const filterNamaBarangRef = useRef('all');
  const filterPrincipleRef = useRef('all');
  const filterMERef = useRef('all');
  const filterKomposisiRef = useRef('all');
  const [outletOptions, setOutletOptions] = useState<string[]>([]);
  const [namaBarangOptions, setNamaBarangOptions] = useState<string[]>([]);
  const [principleOptions, setPrincipleOptions] = useState<string[]>([]);
  const [meOptions, setMEOptions] = useState<string[]>([]);
  const [komposisiOptions, setKomposisiOptions] = useState<string[]>([]);
  const fetchingHistoryRef = useRef(false);

  // Report Sales (in-memory CSV)
  const [salesReportMkt, setSalesReportMkt] = useState<SalesReportRowMkt[]>([]);
  const [salesFileNameMkt, setSalesFileNameMkt] = useState('');
  const [salesLoadingMkt, setSalesLoadingMkt] = useState(false);
  const [salesFilterMEMkt, setSalesFilterMEMkt] = useState('all');
  const [salesFilterClusterMkt, setSalesFilterClusterMkt] = useState('all');
  const [salesFilterStatusMkt, setSalesFilterStatusMkt] = useState('all');
  const [salesFilterKelompokMkt, setSalesFilterKelompokMkt] = useState('all');
  const [salesSortKeyMkt, setSalesSortKeyMkt] = useState<keyof SalesReportRowMkt | ''>('');
  const [salesSortDirMkt, setSalesSortDirMkt] = useState<'asc' | 'desc'>('asc');

  // Helper function to get date range based on filter
  const getDateRange = (filter: 'today' | '1week' | '1month' | '1q' | 'all'): { start: Date; end: Date } => {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    
    switch (filter) {
      case 'today':
        return { start: today, end: now };
      case '1week':
        const sevenDaysAgo = new Date(today);
        sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
        return { start: sevenDaysAgo, end: now };
      case '1month':
        const thirtyDaysAgo = new Date(today);
        thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
        return { start: thirtyDaysAgo, end: now };
      case '1q':
        const ninetyDaysAgo = new Date(today);
        ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);
        return { start: ninetyDaysAgo, end: now };
      default:
        return { start: new Date(2020, 0, 1), end: now };
    }
  };

  // Filter invoices based on date filter
  const getFilteredInvoices = (invoiceList: MarketingInvoice[], searchTerm: string): MarketingInvoice[] => {
    const { start, end } = getDateRange(dateFilter);
    
    return invoiceList.filter((invoice) => {
      // Date filter
      const invoiceDate = waktuDb(invoice.created_at || invoice.order_created_at);
      const isInDateRange = invoiceDate >= start && invoiceDate <= end;
      
      // Search filter
      const searchLower = searchTerm.toLowerCase();
      const outletName = invoice.outlet?.name?.toLowerCase() || '';
      const orderId = invoice.order_id?.toLowerCase() || '';
      const matchesSearch = outletName.includes(searchLower) || orderId.includes(searchLower);
      
      return isInDateRange && matchesSearch;
    });
  };

  // Total nilai invoice yang di-release (termasuk paid). Invoice yang di-reject TIDAK dihitung.
  const calculateTotalAmount = (invoiceList: MarketingInvoice[], searchTerm: string): number => {
    return getFilteredInvoices(invoiceList, searchTerm)
      .filter((invoice) => invoice.status !== 'rejected')
      .reduce((sum, invoice) => sum + (invoice.amount || 0), 0);
  };

  // Ringkasan Release / Reject / Pending (berdasarkan tanggal order)
  const ringkasan = useMemo(() => {
    const sekarang = new Date();
    const awal =
      periodeRingkas === 'today' ? new Date(sekarang.getFullYear(), sekarang.getMonth(), sekarang.getDate())
      : periodeRingkas === 'month' ? new Date(sekarang.getFullYear(), sekarang.getMonth(), 1)
      : null;
    const masuk = (inv: MarketingInvoice) => !awal || waktuDb(inv.order_created_at || inv.created_at) >= awal;
    const hitung = (list: MarketingInvoice[]) => ({
      jumlah: list.length,
      total: list.reduce((s, inv) => s + (inv.amount || 0), 0),
    });
    const selesai = invoices.filter(masuk);
    return {
      release: hitung(selesai.filter((inv) => inv.status === 'released' || inv.status === 'paid')),
      reject: hitung(selesai.filter((inv) => inv.status === 'rejected')),
      pending: hitung(pendingInvoices.filter(masuk)),
    };
  }, [invoices, pendingInvoices, periodeRingkas]);

  const fetchOrders = useCallback(async () => {
    if (!user) return;

    setIsLoading(true);
    try {
      if (tab === 'sales') {
        // Pending (draft/posted) + released/rejected/paid untuk ringkasan Release / Reject / Pending
        const [pending, selesai] = await Promise.all([
          getPendingInvoicesByMarketing(user.id),
          getInvoicesByMarketing(user.id),
        ]);
        if (pending.error) console.error(pending.error);
        else setPendingInvoices(pending.data || []);
        if (selesai.error) console.error(selesai.error);
        else setInvoices(selesai.data || []);
      } else {
        // Fetch released/rejected/paid invoices
        const result = await getInvoicesByMarketing(user.id);

        if (result.error) {
          console.error(result.error);
        } else {
          setInvoices(result.data || []);
        }
      }
    } finally {
      setIsLoading(false);
    }
  }, [tab, user]);

  const fetchOutletData = useCallback(async () => {
    setLoadingOutlets(true);
    try {
      const result = await getOutlets();
      if (result.error) {
        console.error('Error fetching outlets:', result.error);
        setOutlets([]);
      } else {
        setOutlets(result.data || []);
      }
    } finally {
      setLoadingOutlets(false);
    }
  }, []);

  const fetchProducts = useCallback(async () => {
    setLoadingProducts(true);
    try {
      let allProducts: Product[] = [];
      let from = 0;
      const batchSize = 1000;
      let done = false;

      while (!done) {
        const { data, error } = await supabase
          .from('products')
          .select('id, nama_barang, harga_jual_ragasi, stok, golongan_barang, komposisi')
          .order('nama_barang', { ascending: true })
          .range(from, from + batchSize - 1);

        if (error) {
          console.error('Error fetching products:', error);
          done = true;
        } else if (data && data.length > 0) {
          allProducts = [...allProducts, ...(data as Product[])];
          from += batchSize;
        } else {
          done = true;
        }
      }

      setProducts(allProducts);
    } catch (error) {
      console.error('Error in fetchProducts:', error);
      setProducts([]);
    } finally {
      setLoadingProducts(false);
    }
  }, []);

  const fetchDiscountRequests = useCallback(async () => {
    setLoadingDiscountRequests(true);
    try {
      const result = await getDiscountRequests();
      if (result.error) {
        console.error('Error fetching discount requests:', result.error);
        setDiscountRequests([]);
      } else {
        setDiscountRequests(result.data || []);
      }
    } catch (error) {
      console.error('Error in fetchDiscountRequests:', error);
      setDiscountRequests([]);
    } finally {
      setLoadingDiscountRequests(false);
    }
  }, []);

  const fetchInvoiceHistory = useCallback(async () => {
    if (fetchingHistoryRef.current) return;
    fetchingHistoryRef.current = true;
    try {
      setLoadingHistory(true);
      const result = await getInvoiceFilterOptionsReadOnly();
      if (result.error) {
        console.error('Error fetching invoice filter options:', result.error);
        setInvoiceCount(0);
        return;
      }
      setInvoiceCount(result.count ?? 0);
      setOutletOptions(result.outlets ?? []);
      setNamaBarangOptions(result.namaBarang ?? []);
      setPrincipleOptions(result.principles ?? []);
      setMEOptions(result.mes ?? []);
      setKomposisiOptions(result.komposisi ?? []);

      const hasActiveFilter =
        filterOutletRef.current !== 'all' ||
        filterNamaBarangRef.current !== 'all' ||
        filterPrincipleRef.current !== 'all' ||
        filterMERef.current !== 'all' ||
        filterKomposisiRef.current !== 'all';

      if (hasActiveFilter) {
        setLoadingFilter(true);
        try {
          const filtered = await getFilteredInvoiceHistoryReadOnly({
            outlet_name: filterOutletRef.current !== 'all' ? filterOutletRef.current : undefined,
            nama_barang: filterNamaBarangRef.current !== 'all' ? filterNamaBarangRef.current : undefined,
            principle: filterPrincipleRef.current !== 'all' ? filterPrincipleRef.current : undefined,
            me: filterMERef.current !== 'all' ? filterMERef.current : undefined,
            komposisi: filterKomposisiRef.current !== 'all' ? filterKomposisiRef.current : undefined,
          });
          setFilteredInvoiceHistory(filtered.error ? [] : (filtered.data || []));
        } catch {
          setFilteredInvoiceHistory([]);
        } finally {
          setLoadingFilter(false);
        }
      } else {
        setFilteredInvoiceHistory([]);
      }
    } finally {
      setLoadingHistory(false);
      fetchingHistoryRef.current = false;
    }
  }, []);

  const fetchSalesReportMkt = useCallback(async () => {
    setSalesLoadingMkt(true);
    try {
      const result = await getSalesReport();
      if (result.error) { console.error('fetchSalesReportMkt:', result.error); return; }
      const rows = (result.data || []).map(r => ({
        no_outlet: r.no_outlet ?? '',
        nama_outlet: r.nama_outlet ?? '',
        status: r.status ?? '',
        me: r.me ?? '',
        cluster: r.cluster ?? '',
        kelompok: r.kelompok ?? '',
        target: r.target ?? 0,
        pencapaian: r.pencapaian ?? 0,
        pt_persen: r.pt_persen ?? 0,
        pt_selisih: r.pt_selisih ?? 0,
        t_poin: r.t_poin ?? 0,
        p_poin: r.p_poin ?? 0,
        poin_persen: r.poin_persen ?? 0,
      }));
      setSalesReportMkt(rows);
      setSalesFileNameMkt(result.reportName || '');
    } finally {
      setSalesLoadingMkt(false);
    }
  }, []);

  const handleFilterChangeMkt = async (type: 'outlet' | 'namaBarang' | 'principle' | 'me' | 'komposisi', value: string) => {
    let newOutlet = filterOutlet;
    let newNamaBarang = filterNamaBarang;
    let newPrinciple = filterPrinciple;
    let newME = filterME;
    let newKomposisi = filterKomposisi;

    switch (type) {
      case 'outlet':     newOutlet = value;     setFilterOutlet(value);     filterOutletRef.current = value;     break;
      case 'namaBarang': newNamaBarang = value; setFilterNamaBarang(value); filterNamaBarangRef.current = value; break;
      case 'principle':  newPrinciple = value;  setFilterPrinciple(value);  filterPrincipleRef.current = value;  break;
      case 'me':         newME = value;          setFilterME(value);         filterMERef.current = value;         break;
      case 'komposisi':  newKomposisi = value;   setFilterKomposisi(value);  filterKomposisiRef.current = value;  break;
    }

    if (newOutlet === 'all' && newNamaBarang === 'all' && newPrinciple === 'all' && newME === 'all' && newKomposisi === 'all') {
      setFilteredInvoiceHistory([]);
      return;
    }

    setLoadingFilter(true);
    try {
      const result = await getFilteredInvoiceHistoryReadOnly({
        outlet_name: newOutlet !== 'all' ? newOutlet : undefined,
        nama_barang: newNamaBarang !== 'all' ? newNamaBarang : undefined,
        principle: newPrinciple !== 'all' ? newPrinciple : undefined,
        me: newME !== 'all' ? newME : undefined,
        komposisi: newKomposisi !== 'all' ? newKomposisi : undefined,
      });
      setFilteredInvoiceHistory(result.error ? [] : (result.data || []));
    } finally {
      setLoadingFilter(false);
    }
  };

  const pivotDataMkt = useMemo(() => {
    const data = filteredInvoiceHistory;
    if (data.length === 0) return null;

    const isByOutlet = filterNamaBarang !== 'all';

    const getPeriod = (r: InvoiceHistory): number | null => {
      if (typeof r.bln === 'number' && r.bln >= 100) return r.bln;
      if (r.tgl) {
        const d = new Date(r.tgl);
        const yr = d.getFullYear() % 100;
        const mo = d.getMonth() + 1;
        return yr * 100 + mo;
      }
      return null;
    };

    const months = [...new Set(data.map(r => getPeriod(r)).filter((b): b is number => b !== null))].sort((a, b) => a - b);
    const rowTotals = new Map<string, number>();
    const rowMonths = new Map<string, Map<number, number>>();

    for (const record of data) {
      const rowKey = isByOutlet
        ? (record.outlet_name || (record.no_outlet ? `Outlet ${record.no_outlet}` : 'Unknown'))
        : (record.nama_barang || 'Unknown');
      const value = record.penjualan || 0;

      rowTotals.set(rowKey, (rowTotals.get(rowKey) || 0) + value);

      const period = getPeriod(record);
      if (period !== null) {
        if (!rowMonths.has(rowKey)) rowMonths.set(rowKey, new Map());
        const monthMap = rowMonths.get(rowKey)!;
        monthMap.set(period, (monthMap.get(period) || 0) + value);
      }
    }

    const rows = [...rowTotals.entries()]
      .map(([name, total]) => ({ name, monthData: rowMonths.get(name) || new Map<number, number>(), total }))
      .sort((a, b) => b.total - a.total);

    const colTotals = new Map<number, number>();
    for (const m of months) {
      colTotals.set(m, rows.reduce((s, r) => s + (r.monthData.get(m) || 0), 0));
    }
    const grandTotal = rows.reduce((s, r) => s + r.total, 0);

    return { rows, months, colTotals, grandTotal, isByOutlet };
  }, [filteredInvoiceHistory, filterNamaBarang]);

  // Report Sales derived data
  const salesFilteredMkt = useMemo(() => {
    let rows = salesReportMkt;
    if (salesFilterMEMkt !== 'all') rows = rows.filter(r => r.me === salesFilterMEMkt);
    if (salesFilterClusterMkt !== 'all') rows = rows.filter(r => r.cluster === salesFilterClusterMkt);
    if (salesFilterStatusMkt !== 'all') rows = rows.filter(r => r.status.toLowerCase() === salesFilterStatusMkt);
    if (salesFilterKelompokMkt !== 'all') rows = rows.filter(r => r.kelompok === salesFilterKelompokMkt);
    if (salesSortKeyMkt) {
      rows = [...rows].sort((a, b) => {
        const av = a[salesSortKeyMkt], bv = b[salesSortKeyMkt];
        const cmp = typeof av === 'number' ? (av as number) - (bv as number) : String(av).localeCompare(String(bv));
        return salesSortDirMkt === 'asc' ? cmp : -cmp;
      });
    }
    return rows;
  }, [salesReportMkt, salesFilterMEMkt, salesFilterClusterMkt, salesFilterStatusMkt, salesFilterKelompokMkt, salesSortKeyMkt, salesSortDirMkt]);

  const salesOptionsMkt = useMemo(() => ({
    mes: [...new Set(salesReportMkt.map(r => r.me).filter(Boolean))].sort(),
    clusters: [...new Set(salesReportMkt.map(r => r.cluster).filter(Boolean))].sort(),
    kelompoks: [...new Set(salesReportMkt.map(r => r.kelompok).filter(Boolean))].sort(),
  }), [salesReportMkt]);

  const salesSummaryMkt = useMemo(() => {
    const rows = salesFilteredMkt;
    const aktif = rows.filter(r => r.status.toLowerCase() === 'on').length;
    const totalTarget = rows.reduce((s, r) => s + r.target, 0);
    const totalPencapaian = rows.reduce((s, r) => s + r.pencapaian, 0);
    const totalTPoin = rows.reduce((s, r) => s + r.t_poin, 0);
    const totalPPoin = rows.reduce((s, r) => s + r.p_poin, 0);
    return {
      total: rows.length, aktif, totalTarget, totalPencapaian,
      ptPersen: totalTarget > 0 ? (totalPencapaian / totalTarget) * 100 : 0,
      totalTPoin, totalPPoin,
      pointPersen: totalTPoin > 0 ? (totalPPoin / totalTPoin) * 100 : 0,
    };
  }, [salesFilteredMkt]);

  useEffect(() => {
    if (loading || !hasAccess || !user) return;

    // Fetch outlets ketika tab adalah data-outlet
    if (tab === 'data-outlet') {
      fetchOutletData();
    } else if (tab === 'pengajuan-diskon') {
      fetchDiscountRequests();
    } else if (tab === 'historis-pengambilan') {
      fetchInvoiceHistory();
    } else if (tab === 'report-sales') {
      fetchSalesReportMkt();
    } else {
      fetchOrders();
    }

    // Fetch products ketika discount modal dibuka
    if (showDiscountRequestModal && products.length === 0) {
      fetchProducts();
    }

    // Fetch outlets ketika discount modal dibuka (jika belum ada)
    if (showDiscountRequestModal && outlets.length === 0) {
      fetchOutletData();
    }
  }, [loading, hasAccess, user, tab, showDiscountRequestModal]);

  useAutoRefresh(fetchOrders, { enabled: !loading && hasAccess && !!user });

  // Show loading while auth is checking
  if (loading) {
    return <LoadingSpinner />;
  }

  // Show access denied if user is authenticated but doesn't have access
  if (!hasAccess || !user) {
    return (
      <div className="min-h-screen bg-black text-white flex items-center justify-center p-4">
        <div className="text-center">
          <h1 className="text-4xl font-bold mb-4 text-red-500">🔒 Access Denied</h1>
          <p className="text-gray-400 mb-8">Anda tidak memiliki akses ke halaman ini</p>
          <button
            onClick={() => router.push('/dashboard')}
            className="bg-blue-600 hover:bg-blue-700 px-6 py-2 rounded text-white transition"
          >
            Kembali ke Dashboard
          </button>
        </div>
      </div>
    );
  }

  const handleLogout = async () => {
    await logOut();
    router.push('/');
  };

  const openEditModal = (invoice: MarketingInvoice) => {
    setEditingInvoice(invoice);
    setEditNotes(invoice.notes || '');
    setShowEditModal(true);
  };

  const closeEditModal = () => {
    setShowEditModal(false);
    setEditingInvoice(null);
    setEditNotes('');
  };

  const openDetailModal = (invoice: MarketingInvoice) => {
    setDetailInvoice(invoice);
    setShowDetailModal(true);
  };

  const closeDetailModal = () => {
    setShowDetailModal(false);
    setDetailInvoice(null);
  };

  const openFakturPhotosModal = async (invoiceId: string) => {
    setShowFakturPhotosModal(true);
    setLoadingFakturPhotos(true);
    try {
      const result = await getFakturImages(invoiceId);
      if (result.error) {
        console.error('Error fetching faktur images:', result.error);
        setFakturPhotos([]);
      } else {
        setFakturPhotos(result.data || []);
      }
    } finally {
      setLoadingFakturPhotos(false);
    }
  };

  const closeFakturPhotosModal = () => {
    setShowFakturPhotosModal(false);
    setFakturPhotos([]);
  };

  const handleSaveInvoice = async () => {
    if (!editingInvoice) return;

    setIsSaving(true);
    try {
      // Hanya catatan. Nilai invoice mengikuti barang (diubah lewat ± Item).
      const result = await updateInvoice(editingInvoice.id, {
        notes: editNotes,
      });

      if (result.error) {
        alert('Gagal menyimpan catatan: ' + result.error);
      } else {
        alert('Catatan tersimpan');
        closeEditModal();
        fetchOrders(); // Refresh data
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleDownloadPDF = (invoice: MarketingInvoice) => {
    setLihatInvoice(invoice);
  };

  const handleShareWhatsApp = (invoice: MarketingInvoice) => {
    const message = `
Halo, berikut adalah detail invoice:

Invoice #${invoice.invoice_number}
Outlet: ${invoice.outlet?.name || invoice.outlet_id}
NIO: ${invoice.outlet?.nio || '-'}
Jumlah: Rp ${invoice.amount?.toLocaleString('id-ID') || 0}
Status: ${isBelumRelease(invoice) ? 'BELUM RELEASE (menunggu persetujuan keuangan)' : invoice.status}

Terima kasih!
    `.trim();

    const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(message)}`;
    window.open(whatsappUrl, '_blank');
  };

  const resetDiscountForm = () => {
    setSelectedOutletDiscount('');
    setOutletSearchDiscount('');
    setDiscountItems([{ key: '0', productId: '', productSearch: '', productData: null, discountPercentage: '', quantity: '1', showDropdown: false }]);
    setDiscountReason('');
    setStartDateDiscount('');
    setEndDateDiscount('');
  };

  const handleSubmitDiscountRequest = async () => {
    if (!selectedOutletDiscount) {
      alert('Pilih outlet terlebih dahulu');
      return;
    }
    const validItems = discountItems.filter(
      item => item.productId && item.discountPercentage && parseFloat(item.discountPercentage) > 0
    );
    if (validItems.length === 0) {
      alert('Tambah minimal 1 barang dengan diskon yang valid (> 0%)');
      return;
    }
    if (!discountReason.trim()) {
      alert('Alasan diskon harus diisi');
      return;
    }
    if (!startDateDiscount || !endDateDiscount) {
      alert('Periode berlaku harus diisi');
      return;
    }
    if (new Date(startDateDiscount) >= new Date(endDateDiscount)) {
      alert('Tanggal mulai harus sebelum tanggal akhir');
      return;
    }

    setSubmittingDiscount(true);
    try {
      const errors: string[] = [];
      for (const item of validItems) {
        const result = await createDiscountRequest(
          selectedOutletDiscount,
          item.productId,
          parseFloat(item.discountPercentage),
          discountReason,
          startDateDiscount,
          endDateDiscount,
          parseFloat(item.quantity) || 1
        );
        if (result.error) errors.push(result.error);
      }

      if (errors.length > 0) {
        alert(`Beberapa item gagal diajukan: ${errors.join(', ')}`);
      } else {
        alert(`Pengajuan diskon berhasil untuk ${validItems.length} item! Menunggu persetujuan admin.`);
        setShowDiscountRequestModal(false);
        resetDiscountForm();
        fetchDiscountRequests();
      }
    } catch (err) {
      alert(`Error: ${err instanceof Error ? err.message : 'Unknown error'}`);
    } finally {
      setSubmittingDiscount(false);
    }
  };

  if (loading || !hasAccess) return <LoadingSpinner />;

  return (
    <div className="min-h-screen bg-black text-white">
      {/* Header: tombol menu (kiri), judul tab aktif, logout (ikon) */}
      <header className="bg-gray-900 border-b border-gray-800 sticky top-0 z-30">
        <div className="px-3 sm:px-6 py-2.5 sm:py-3 flex items-center gap-3">
          <button
            onClick={() => {
              // Layar lebar: sembunyikan/tampilkan kolom menu. HP: buka/tutup laci menu.
              if (window.matchMedia('(min-width: 1024px)').matches) setMenuDesktop((v) => !v);
              else setMenuOpen((v) => !v);
            }}
            aria-label="Buka/tutup menu"
            className="p-2 -ml-1 rounded-lg text-gray-300 hover:bg-gray-800 hover:text-white"
          >
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="w-6 h-6">
              <path d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="text-base sm:text-xl font-bold leading-tight truncate">{MENU_TAB.find((m) => m.key === tab)?.label ?? 'Marketing'}</h1>
            <p className="text-gray-400 text-[11px] sm:text-xs leading-tight">Marketing Dashboard</p>
          </div>
          <button
            onClick={handleLogout}
            aria-label="Logout"
            title="Logout"
            className="p-2 rounded-lg text-red-400 hover:bg-red-600 hover:text-white"
          >
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-6 h-6">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
              <path d="M16 17l5-5-5-5" />
              <path d="M21 12H9" />
            </svg>
          </button>
        </div>
      </header>

      {/* Latar gelap saat menu terbuka di HP */}
      {menuOpen && (
        <div className="fixed inset-0 bg-black/60 z-30 lg:hidden" onClick={() => setMenuOpen(false)} />
      )}

      <div className="flex">
        {/* Menu samping kiri: laci di HP, kolom yang bisa disembunyikan di layar lebar */}
        <aside
          className={`fixed lg:sticky top-0 lg:top-16 lg:self-start left-0 z-40 lg:z-10 h-full lg:h-[calc(100vh-4rem)] w-64 shrink-0 bg-gray-900 border-r border-gray-800 overflow-y-auto transition-transform duration-200
            ${menuOpen ? 'translate-x-0' : '-translate-x-full'} lg:translate-x-0 ${menuDesktop ? 'lg:block' : 'lg:hidden'}`}
        >
          <div className="flex items-center justify-between px-4 py-3 border-b border-gray-800 lg:hidden">
            <span className="font-bold">Menu</span>
            <button onClick={() => setMenuOpen(false)} aria-label="Tutup menu" className="p-1.5 rounded-lg text-gray-400 hover:bg-gray-800 hover:text-white text-xl leading-none">✕</button>
          </div>
          <nav className="p-2 space-y-0.5">
            {MENU_TAB.map(({ key, label, icon }) => (
              <button
                key={key}
                onClick={() => { setTab(key); setMenuOpen(false); }}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-left transition-colors ${
                  tab === key ? 'bg-blue-600 text-white' : 'text-gray-300 hover:bg-gray-800'
                }`}
              >
                <span className="w-5 text-center">{icon}</span>
                {label}
              </button>
            ))}
            <div className="my-2 border-t border-gray-800" />
            <button
              onClick={() => router.push('/ai-assistant')}
              className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-left text-purple-300 hover:bg-gray-800"
            >
              <span className="w-5 text-center">🤖</span>
              Si Joni
            </button>
            <button
              onClick={() => router.push(userProfile?.role === 'super_admin' ? '/admin-super' : '/dashboard')}
              className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-left text-gray-300 hover:bg-gray-800"
            >
              <span className="w-5 text-center">←</span>
              {userProfile?.role === 'super_admin' ? 'Super Admin' : 'Dashboard'}
            </button>
          </nav>
        </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 max-w-7xl mx-auto px-3 sm:px-6 py-4 sm:py-6">
        {/* Tombol utama */}
        <button
          onClick={() => router.push('/sales')}
          className="w-full sm:w-auto mb-4 sm:mb-6 py-2.5 px-4 rounded-lg font-semibold text-sm bg-green-600 hover:bg-green-700 text-white transition-colors"
        >
          + Sales Order Baru
        </button>

        {/* Sales Orders Tab (Pending Invoices) */}
        {tab === 'sales' && (
          <div>
            <PageHeader
              title="Sales Orders - Pending Review"
              subtitle={`Total: ${pendingInvoices.length} invoice pending`}
            />

            {/* Ringkasan Release / Reject / Pending */}
            <div className="mb-6">
              <div className="flex flex-wrap items-center gap-2 mb-3">
                <span className="text-sm text-gray-400">Periode:</span>
                {([['today', 'Hari ini'], ['month', 'Bulan ini'], ['all', 'Semua']] as const).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setPeriodeRingkas(k)}
                    className={`min-h-9 px-3 rounded-lg text-sm font-medium transition-colors ${
                      periodeRingkas === k ? 'bg-blue-600 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {([
                  { key: 'release', label: '✓ Release', data: ringkasan.release, warna: 'border-green-700 bg-green-950/40 text-green-400', ke: 'invoices' },
                  { key: 'reject', label: '✗ Reject', data: ringkasan.reject, warna: 'border-red-800 bg-red-950/40 text-red-400', ke: 'invoices' },
                  { key: 'pending', label: '⏳ Pending', data: ringkasan.pending, warna: 'border-yellow-700 bg-yellow-950/30 text-yellow-400', ke: null },
                ] as const).map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    disabled={!c.ke}
                    onClick={() => c.ke && setTab(c.ke)}
                    className={`text-left rounded-lg border p-4 ${c.warna} ${c.ke ? 'hover:brightness-125 cursor-pointer' : 'cursor-default'}`}
                  >
                    <div className="text-sm font-semibold">{c.label}</div>
                    <div className="text-2xl font-bold text-white mt-1">Rp {Math.round(c.data.total).toLocaleString('id-ID')}</div>
                    <div className="text-xs text-gray-400 mt-0.5">{c.data.jumlah} invoice</div>
                  </button>
                ))}
              </div>
              <p className="text-xs text-gray-500 mt-2">Dihitung dari tanggal order. Invoice yang di-reject tidak ikut dalam total sales.</p>
            </div>

            {/* Search Input */}
            <div className="mb-6">
              <input
                type="text"
                placeholder="Cari berdasarkan nama outlet atau order ID..."
                value={searchSalesOrder}
                onChange={(e) => setSearchSalesOrder(e.target.value)}
                className="w-full px-4 py-2 bg-gray-800 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:border-blue-500"
              />
            </div>

            {isLoading ? (
              <div className="text-center py-8 text-gray-400">Loading...</div>
            ) : pendingInvoices.length === 0 ? (
              <div className="text-center py-8 text-gray-400">
                Semua invoice sudah di-review oleh finance. Klik tombol Buat Sales Order Baru untuk membuat order baru.
              </div>
            ) : (
              <div className="space-y-4">
                {pendingInvoices
                  .filter((invoice) => {
                    const searchLower = searchSalesOrder.toLowerCase();
                    const outletName = invoice.outlet?.name?.toLowerCase() || '';
                    const orderId = invoice.order_id?.toLowerCase() || '';
                    return outletName.includes(searchLower) || orderId.includes(searchLower);
                  })
                  .map((invoice) => {
                  const orderDate = waktuDb(invoice.order_created_at || invoice.created_at);
                  const formattedDate = orderDate.toLocaleDateString('id-ID', { 
                    day: '2-digit', 
                    month: 'short', 
                    year: 'numeric' 
                  });
                  const formattedTime = orderDate.toLocaleTimeString('id-ID', { 
                    hour: '2-digit', 
                    minute: '2-digit' 
                  });

                  return (
                  <div
                    key={invoice.id}
                    className="bg-gray-900 border border-gray-800 rounded-lg p-4 cursor-pointer hover:border-blue-600 transition-colors"
                  >
                    <div className="flex justify-between items-start mb-3">
                      <div className="flex-1">
                        <h3 className="text-base font-semibold text-white">
                          {invoice.outlet?.name || invoice.outlet_id}
                        </h3>
                        <p className="text-xs text-gray-400 mt-1">
                          {formattedDate} {formattedTime} • Order ID: {invoice.order_id?.slice(0, 8).toUpperCase()}
                          {invoice.outlet?.nio && ` • NIO: ${invoice.outlet.nio}`}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <LabelPromo items={invoice.items} />
                        {invoice.pb && (
                          <span className="px-1.5 py-0.5 rounded text-xs font-bold bg-purple-700 text-white tracking-widest">PB</span>
                        )}
                        <span
                          className={`px-2 py-1 rounded-full text-xs font-semibold uppercase tracking-wide ${
                            invoice.status === 'draft'
                              ? 'bg-purple-900 text-purple-200'
                              : 'bg-yellow-900 text-yellow-200'
                          }`}
                        >
                          {invoice.status === 'draft' ? 'Draft' : 'Posted'}
                        </span>
                      </div>
                    </div>

                    <div className="mb-3 pb-3 border-b border-gray-800 text-sm grid grid-cols-2 gap-4">
                      <div>
                        <p className="text-gray-400">Amount</p>
                        <p className="text-white font-semibold">
                          Rp {invoice.amount?.toLocaleString('id-ID') || 0}
                        </p>
                      </div>
                      <div>
                        <p className="text-gray-400">Created</p>
                        <p className="text-white">
                          {waktuDb(invoice.created_at).toLocaleDateString('id-ID')}
                        </p>
                      </div>
                    </div>

                    {/* Show notes if exists */}
                    {invoice.notes && (
                      <div className="mb-4 p-3 bg-gray-800 rounded border border-gray-700">
                        <p className="text-xs text-gray-400 mb-1">Catatan:</p>
                        <p className="text-sm text-gray-300">{invoice.notes}</p>
                      </div>
                    )}

                    {/* Action buttons */}
                    <div className="flex gap-3 flex-wrap">
                      {/* Edit button - only for draft/posted invoices */}
                      {(invoice.status === 'draft' || invoice.status === 'posted') && (
                        <button
                          onClick={() => openEditModal(invoice)}
                          className="flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors text-sm"
                        >
                          📝 Catatan
                        </button>
                      )}
                      <button
                        onClick={() => openDetailModal(invoice)}
                        className="flex items-center gap-2 px-4 py-2 bg-gray-700 hover:bg-gray-600 text-white rounded-lg transition-colors text-sm"
                      >
                        👁 Lihat Invoice
                      </button>
                      <button
                        onClick={() => handleDownloadPDF(invoice)}
                        className="flex items-center gap-2 px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg transition-colors text-sm"
                      >
                        📄 Invoice
                      </button>
                      {isBelumRelease(invoice) && (
                        <button
                          onClick={() => setUbahItemInvoice(invoice)}
                          className="flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg transition-colors text-sm font-semibold"
                        >
                          ± Item
                        </button>
                      )}
                    </div>
                  </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {lihatInvoice && <LihatInvoice invoice={lihatInvoice} onTutup={() => setLihatInvoice(null)} />}

        {ubahItemInvoice && (
          <UbahItemOrder
            invoice={ubahItemInvoice}
            onClose={() => setUbahItemInvoice(null)}
            onSaved={(pesan) => {
              setUbahItemInvoice(null);
              alert(pesan);
              fetchOrders();
            }}
          />
        )}

        {/* Invoices Tab */}
        {tab === 'invoices' && (
          <div>
            <PageHeader
              title="Invoices - Released/Rejected"
              subtitle={`Total: ${invoices.length} invoice`}
            />

            {/* Search Input */}
            <div className="mb-6">
              <input
                type="text"
                placeholder="Cari berdasarkan nama outlet atau order ID..."
                value={searchInvoices}
                onChange={(e) => setSearchInvoices(e.target.value)}
                className="w-full px-4 py-2 bg-gray-800 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:border-blue-500"
              />
            </div>

            {/* Date Filter Buttons */}
            <div className="mb-6">
              <p className="text-gray-400 text-sm mb-3">Filter Tanggal:</p>
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => setDateFilter('all')}
                  className={`px-4 py-2 rounded-lg font-medium transition-colors ${
                    dateFilter === 'all'
                      ? 'bg-blue-600 text-white'
                      : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
                  }`}
                >
                  All
                </button>
                <button
                  onClick={() => setDateFilter('today')}
                  className={`px-4 py-2 rounded-lg font-medium transition-colors ${
                    dateFilter === 'today'
                      ? 'bg-blue-600 text-white'
                      : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
                  }`}
                >
                  📅 Today
                </button>
                <button
                  onClick={() => setDateFilter('1week')}
                  className={`px-4 py-2 rounded-lg font-medium transition-colors ${
                    dateFilter === '1week'
                      ? 'bg-blue-600 text-white'
                      : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
                  }`}
                >
                  📆 1 Week
                </button>
                <button
                  onClick={() => setDateFilter('1month')}
                  className={`px-4 py-2 rounded-lg font-medium transition-colors ${
                    dateFilter === '1month'
                      ? 'bg-blue-600 text-white'
                      : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
                  }`}
                >
                  📊 1 Month
                </button>
                <button
                  onClick={() => setDateFilter('1q')}
                  className={`px-4 py-2 rounded-lg font-medium transition-colors ${
                    dateFilter === '1q'
                      ? 'bg-blue-600 text-white'
                      : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
                  }`}
                >
                  📈 1 Quarter
                </button>
              </div>
            </div>

            {/* Total Amount Display */}
            <div className="mb-6 bg-gradient-to-r from-gray-900 to-gray-800 border border-gray-700 rounded-lg p-4">
              <p className="text-gray-400 text-sm mb-1">Total Nilai Orderan Release (tanpa yang di-reject):</p>
              <p className="text-3xl font-bold text-green-400">
                Rp {calculateTotalAmount(invoices, searchInvoices).toLocaleString('id-ID')}
              </p>
            </div>

            {isLoading ? (
              <div className="text-center py-8 text-gray-400">Loading...</div>
            ) : invoices.length === 0 ? (
              <div className="text-center py-8 text-gray-400">
                Tidak ada invoice yang sudah di-release atau di-reject
              </div>
            ) : (
              <div className="space-y-4">
                {getFilteredInvoices(invoices, searchInvoices)
                  .map((invoice) => {
                  // Use order created_at if available, otherwise use invoice created_at
                  const orderDate = invoice.order_created_at || invoice.created_at;
                  const createdDate = waktuDb(orderDate);
                  const formattedDate = createdDate.toLocaleDateString('id-ID', { 
                    day: '2-digit', 
                    month: 'short', 
                    year: 'numeric' 
                  });
                  const formattedTime = createdDate.toLocaleTimeString('id-ID', { 
                    hour: '2-digit', 
                    minute: '2-digit' 
                  });

                  return (
                  <div
                    key={invoice.id}
                    onClick={() => openDetailModal(invoice)}
                    className="bg-gray-900 border border-gray-800 rounded-lg p-4 cursor-pointer hover:border-blue-600 transition-colors"
                  >
                    {/* Header Section */}
                    <div className="flex justify-between items-start mb-3">
                      <div className="flex-1">
                        <h3 className="text-base font-semibold text-white">
                          {invoice.outlet?.name || invoice.outlet_id}
                        </h3>
                        <p className="text-xs text-gray-400 mt-1">
                          Order: {invoice.order_id?.slice(0, 8).toUpperCase()} • {formattedDate} {formattedTime}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 ml-2">
                        <LabelPromo items={invoice.items} />
                        {invoice.pb && (
                          <span className="px-1.5 py-0.5 rounded text-xs font-bold bg-purple-700 text-white tracking-widest">PB</span>
                        )}
                        <span
                          className={`px-2 py-1 rounded-full text-xs font-semibold whitespace-nowrap ${
                            invoice.status === 'released'
                              ? 'bg-green-900 text-green-200'
                              : invoice.status === 'rejected'
                              ? 'bg-red-900 text-red-200'
                              : invoice.status === 'paid'
                              ? 'bg-blue-900 text-blue-200'
                              : 'bg-gray-700 text-gray-200'
                          }`}
                        >
                          {invoice.status === 'released'
                            ? '✓ Released'
                            : invoice.status === 'rejected'
                            ? '✗ Rejected'
                            : invoice.status === 'paid'
                            ? '💰 Paid'
                            : invoice.status}
                        </span>
                      </div>
                    </div>

                    {/* Amount Section */}
                    <div className="mb-3 pb-3 border-b border-gray-800">
                      <p className="text-white font-bold text-lg">
                        Rp {invoice.amount?.toLocaleString('id-ID') || 0}
                      </p>
                      {invoice.status === 'posted' && (
                        <p className="text-xs text-gray-400 mt-2">
                          Posted: <span className="text-white">{waktuDb(invoice.created_at).toLocaleDateString('id-ID')} {waktuDb(invoice.created_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}</span>
                        </p>
                      )}
                    </div>

                    {/* Status Badges - Compact */}
                    <div className="flex flex-wrap gap-2">
                      {/* Packing Status Badge */}
                      {invoice.logistik_in_status && (
                        <span className={`px-2 py-1 rounded text-xs font-semibold whitespace-nowrap ${
                          invoice.logistik_in_status === 'terpacking'
                            ? 'bg-blue-900 text-blue-200'
                            : 'bg-gray-800 text-gray-300'
                        }`}>
                          {invoice.logistik_in_status === 'terpacking' ? '📦 Packed' : '⏳ Packing'}
                        </span>
                      )}
                      
                      {/* Faktur Status Badge */}
                      {invoice.faktur_status && (
                        <span className={`px-2 py-1 rounded text-xs font-semibold whitespace-nowrap ${
                          invoice.faktur_status === 'terfaktur'
                            ? 'bg-purple-900 text-purple-200'
                            : 'bg-gray-800 text-gray-300'
                        }`}>
                          {invoice.faktur_status === 'terfaktur' ? '📄 Invoiced' : '⏳ Invoicing'}
                        </span>
                      )}
                      
                      {/* Shipping Request Badge */}
                      <ShippingBadge shippingRequest={invoice.shipping_request} size="sm" />

                      {/* Shipment Status Badge */}
                      {invoice.shipment_status && (
                        <span className={`px-2 py-1 rounded text-xs font-semibold whitespace-nowrap ${
                          invoice.shipment_status === 'ready'
                            ? 'bg-amber-900 text-amber-200'
                            : invoice.shipment_status === 'planned'
                            ? 'bg-orange-900 text-orange-200'
                            : invoice.shipment_status === 'completed'
                            ? 'bg-green-900 text-green-200'
                            : 'bg-gray-800 text-gray-300'
                        }`}>
                          {invoice.shipment_status === 'ready' 
                            ? '🚚 Ready' 
                            : invoice.shipment_status === 'planned' 
                            ? '📋 Planned' 
                            : invoice.shipment_status === 'completed' 
                            ? '✓ Shipped' 
                            : 'Pending'}
                        </span>
                      )}
                    </div>
                  </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Pengajuan Diskon Tab */}
        {tab === 'pengajuan-diskon' && (
          <div>
            <div className="flex justify-between items-center mb-6">
              <div>
                <h2 className="text-2xl font-bold text-white">Pengajuan Diskon</h2>
                <p className="text-gray-400">Ajukan diskon untuk outlet tertentu</p>
              </div>
              <button
                onClick={() => setShowDiscountRequestModal(true)}
                className="bg-green-600 hover:bg-green-700 text-white font-medium py-2 px-4 rounded-lg transition-colors"
              >
                + Ajukan Diskon Baru
              </button>
            </div>

            {loadingDiscountRequests ? (
              <div className="flex justify-center items-center py-12">
                <div className="text-gray-400">Loading...</div>
              </div>
            ) : discountRequests.length === 0 ? (
              <div className="bg-gray-900 border border-gray-800 rounded-lg p-12 text-center">
                <div className="text-5xl mb-4">💰</div>
                <h3 className="text-xl font-semibold text-white mb-2">Belum ada pengajuan diskon</h3>
                <p className="text-gray-400 mb-6">Klik tombol "Ajukan Diskon Baru" untuk membuat pengajuan diskon</p>
              </div>
            ) : (
              <div className="space-y-3">
                {discountRequests.map((request) => {
                  const hjr = request.product?.harga_jual_ragasi || 0;
                  const nilaiSatuan = hjr > 0
                    ? Math.round(hjr * (1 - request.discount_percentage / 100))
                    : null;

                  return (
                    <div key={request.id} className="bg-gray-900 border border-gray-800 rounded-lg p-4">
                      {/* Header */}
                      <div className="flex items-start justify-between mb-3">
                        <div>
                          <h3 className="text-base font-semibold text-white">
                            {request.outlet?.name || 'Outlet'}
                          </h3>
                          <p className="text-xs text-gray-500 mt-0.5">
                            {new Date(request.start_date).toLocaleDateString('id-ID')} s/d {new Date(request.end_date).toLocaleDateString('id-ID')}
                            {' · '}{new Date(request.created_at).toLocaleDateString('id-ID')}
                          </p>
                        </div>
                        <span className={`px-2.5 py-1 rounded-full text-xs font-semibold whitespace-nowrap ml-2 ${
                          request.status === 'approved'
                            ? 'bg-green-900 text-green-200'
                            : request.status === 'rejected'
                            ? 'bg-red-900 text-red-200'
                            : 'bg-yellow-900 text-yellow-200'
                        }`}>
                          {request.status === 'approved' ? '✓ Disetujui' : request.status === 'rejected' ? '✗ Ditolak' : '⏳ Menunggu'}
                        </span>
                      </div>

                      {/* Item row */}
                      <div className="bg-gray-800 rounded-lg overflow-hidden">
                        <div className="grid grid-cols-12 gap-2 px-3 py-1.5 text-xs text-gray-500 font-medium border-b border-gray-700">
                          <span className="col-span-5">Nama Barang</span>
                          <span className="col-span-2 text-center">Diskon</span>
                          <span className="col-span-2 text-center">HJR Satuan</span>
                          <span className="col-span-3 text-right">Nilai Net/Satuan</span>
                        </div>
                        <div className="grid grid-cols-12 gap-2 px-3 py-2.5 text-sm items-center">
                          <span className="col-span-5 text-white font-medium truncate">
                            {request.product?.nama_barang || '-'}
                          </span>
                          <span className="col-span-2 text-center text-yellow-400 font-bold">
                            {request.discount_percentage}%
                          </span>
                          <span className="col-span-2 text-center text-gray-300 text-xs">
                            {hjr > 0 ? `Rp ${hjr.toLocaleString('id-ID')}` : '-'}
                          </span>
                          <span className="col-span-3 text-right font-semibold">
                            {nilaiSatuan !== null
                              ? <span className="text-green-400">Rp {nilaiSatuan.toLocaleString('id-ID')}</span>
                              : <span className="text-gray-600">—</span>
                            }
                          </span>
                        </div>
                      </div>

                      {/* Alasan */}
                      <p className="text-gray-400 text-xs mt-2">
                        Alasan: <span className="text-gray-300">{request.reason}</span>
                      </p>

                      {/* Approval notes */}
                      {request.status !== 'pending' && request.approval_notes && (
                        <div className="mt-2 pt-2 border-t border-gray-800">
                          <p className="text-xs text-gray-400 mb-1">
                            {request.status === 'approved' ? 'Catatan Persetujuan:' : 'Alasan Penolakan:'}
                          </p>
                          <p className="text-xs text-gray-300 bg-gray-800 rounded px-3 py-2">
                            {request.approval_notes}
                          </p>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Pengajuan Limit Tab */}
        {tab === 'pengajuan-limit' && (
          <div>
            <div className="flex justify-between items-center mb-6">
              <div>
                <h2 className="text-2xl font-bold text-white">Pengajuan Limit</h2>
                <p className="text-gray-400">Ajukan peningkatan limit kredit untuk outlet</p>
              </div>
              <button
                onClick={() => setShowLimitRequestModal(true)}
                className="bg-green-600 hover:bg-green-700 text-white font-medium py-2 px-4 rounded-lg transition-colors"
              >
                + Ajukan Limit Baru
              </button>
            </div>

            {/* Placeholder - Empty State */}
            <div className="bg-gray-900 border border-gray-800 rounded-lg p-12 text-center">
              <div className="text-5xl mb-4">📊</div>
              <h3 className="text-xl font-semibold text-white mb-2">Belum ada pengajuan limit</h3>
              <p className="text-gray-400 mb-6">Klik tombol "Ajukan Limit Baru" untuk membuat pengajuan limit</p>
            </div>
          </div>
        )}

        {/* Data Outlet Tab */}
        {tab === 'data-outlet' && (
          <div>
            <div className="mb-6">
              <h2 className="text-2xl font-bold text-white mb-2">Data Outlet</h2>
              <p className="text-gray-400">Total: {outlets.length} outlet terdaftar</p>
            </div>

            {/* Search */}
            <div className="mb-6">
              <input
                type="text"
                placeholder="🔍 Cari berdasarkan NIO, Nama Outlet, Cluster, atau ME..."
                value={outletSearchQuery}
                onChange={(e) => setOutletSearchQuery(e.target.value)}
                className="w-full px-4 py-3 bg-gray-800 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:border-blue-500 transition-colors"
              />
            </div>

            {/* Loading State */}
            {loadingOutlets ? (
              <div className="text-center py-12">
                <div className="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-white"></div>
                <p className="text-gray-400 mt-4">Loading data outlet...</p>
              </div>
            ) : outlets.length === 0 ? (
              <div className="bg-gray-900 border border-gray-800 rounded-lg p-12 text-center">
                <div className="text-5xl mb-4">🏪</div>
                <h3 className="text-xl font-semibold text-white mb-2">Tidak ada outlet</h3>
                <p className="text-gray-400">Silakan tambahkan outlet di halaman Admin Keuangan terlebih dahulu</p>
              </div>
            ) : (
              <div className="bg-gray-900 border border-gray-800 rounded-lg overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead>
                      <tr className="bg-gray-800 border-b border-gray-700">
                        <th className="px-6 py-3 text-left text-sm font-medium">NIO</th>
                        <th className="px-6 py-3 text-left text-sm font-medium">Nama</th>
                        <th className="px-6 py-3 text-left text-sm font-medium">Cluster</th>
                        <th className="px-6 py-3 text-left text-sm font-medium">Tempo</th>
                        <th className="px-6 py-3 text-left text-sm font-medium">DUE</th>
                        <th className="px-6 py-3 text-left text-sm font-medium">Credit Limit</th>
                        <th className="px-6 py-3 text-left text-sm font-medium">Saldo</th>
                      </tr>
                    </thead>
                    <tbody>
                      {outlets
                        .filter((outlet) => {
                          const searchLower = outletSearchQuery.toLowerCase();
                          const name = (outlet.name || '').toString().toLowerCase();
                          const nio = (outlet.nio || '').toString().toLowerCase();
                          const cluster = (outlet.cluster || '').toString().toLowerCase();
                          const me = (outlet.me || '').toString().toLowerCase();
                          return name.includes(searchLower) || nio.includes(searchLower) || cluster.includes(searchLower) || me.includes(searchLower);
                        })
                        .map((outlet, idx) => (
                          <tr key={idx} className="border-b border-gray-700 hover:bg-gray-800">
                            <td className="px-6 py-4 text-sm font-mono">{outlet.nio ? String(outlet.nio) : '-'}</td>
                            <td className="px-6 py-4 text-sm">{outlet.name ? String(outlet.name) : '-'}</td>
                            <td className="px-6 py-4 text-sm">{outlet.cluster ? String(outlet.cluster) : '-'}</td>
                            <td className="px-6 py-4 text-sm">{outlet.top_hari ? String(outlet.top_hari) : '-'} hari</td>
                            <td className="px-6 py-4 text-sm">{outlet.due != null ? `${String(outlet.due)} hari` : '-'}</td>
                            <td className="px-6 py-4 text-sm">Rp {Number(outlet.limit_rupiah || 0).toLocaleString('id-ID') || '-'}</td>
                            <td className="px-6 py-4 text-sm">Rp {Number(outlet.current_saldo || 0).toLocaleString('id-ID') || '-'}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Historis Penjualan Pivot Tab */}
        {tab === 'historis-pengambilan' && (
          <div className="space-y-6">
            <div>
              <h2 className="text-lg sm:text-2xl font-bold text-white mb-1 sm:mb-2">📋 Historis Penjualan (Faktur)</h2>
              <p className="text-gray-400 text-sm sm:text-base">Riwayat penjualan dan faktur dari semua outlet</p>
            </div>

            {/* Filters */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 sm:gap-3">
              <SearchableSelectMkt
                value={filterOutlet}
                onChange={(v) => handleFilterChangeMkt('outlet', v)}
                options={outletOptions}
                placeholder="Semua Outlet"
                icon="📦"
              />
              <SearchableSelectMkt
                value={filterNamaBarang}
                onChange={(v) => handleFilterChangeMkt('namaBarang', v)}
                options={namaBarangOptions}
                placeholder="Semua Barang"
                icon="📋"
              />
              <SearchableSelectMkt
                value={filterPrinciple}
                onChange={(v) => handleFilterChangeMkt('principle', v)}
                options={principleOptions}
                placeholder="Semua Principle"
                icon="🏢"
              />
              <SearchableSelectMkt
                value={filterME}
                onChange={(v) => handleFilterChangeMkt('me', v)}
                options={meOptions}
                placeholder="Semua ME"
                icon="👤"
              />
              <SearchableSelectMkt
                value={filterKomposisi}
                onChange={(v) => handleFilterChangeMkt('komposisi', v)}
                options={komposisiOptions}
                placeholder="Semua Komposisi"
                icon="🧪"
              />
            </div>

            {/* Data */}
            {loadingHistory || loadingFilter ? (
              <div className="flex justify-center py-12">
                <LoadingSpinner />
              </div>
            ) : invoiceCount === 0 ? (
              <div className="bg-gray-900 border border-gray-800 rounded-lg p-12 text-center">
                <div className="text-5xl mb-4">📋</div>
                <h3 className="text-xl font-semibold text-white mb-2">Belum ada data historis penjualan</h3>
                <p className="text-gray-400">Data akan tersedia setelah admin mengupload CSV penjualan</p>
              </div>
            ) : filterOutlet === 'all' && filterNamaBarang === 'all' && filterPrinciple === 'all' && filterME === 'all' && filterKomposisi === 'all' ? (
              <div className="bg-gray-900 border border-gray-800 rounded-lg p-12 text-center">
                <div className="text-5xl mb-4">🔍</div>
                <h3 className="text-xl font-semibold text-white mb-2">Pilih filter untuk melihat data pivot</h3>
                <p className="text-gray-400">Pilih Outlet, Nama Barang, Principle, ME, atau Komposisi untuk memuat data ({invoiceCount.toLocaleString('id-ID')}+ record tersedia)</p>
              </div>
            ) : filteredInvoiceHistory.length === 0 ? (
              <div className="bg-gray-900 border border-gray-800 rounded-lg p-12 text-center">
                <div className="text-5xl mb-4">📭</div>
                <h3 className="text-xl font-semibold text-white mb-2">Tidak ada data untuk filter ini</h3>
                <p className="text-gray-400">Coba ubah atau hapus filter yang dipilih</p>
              </div>
            ) : pivotDataMkt ? (
              <div className="bg-gray-900 border border-gray-800 rounded-lg p-4">
                <div className="text-sm text-gray-400 mb-3 flex items-center gap-3 flex-wrap">
                  {pivotDataMkt.isByOutlet && (
                    <button
                      onClick={() => handleFilterChangeMkt('namaBarang', 'all')}
                      className="text-blue-400 hover:text-blue-300 hover:underline"
                    >
                      ← Kembali ke daftar barang
                    </button>
                  )}
                  <span>
                    {pivotDataMkt.isByOutlet
                      ? `Nama Barang: "${filterNamaBarang}" → Dikelompokkan per Outlet`
                      : filterOutlet !== 'all'
                      ? `Outlet: "${filterOutlet}" → Dikelompokkan per Barang`
                      : 'Semua Barang → Dikelompokkan per Bulan'}
                  </span>
                  <span className="text-gray-500">({pivotDataMkt.rows.length} baris | {filteredInvoiceHistory.length.toLocaleString('id-ID')} record)</span>
                  {!pivotDataMkt.isByOutlet && (
                    <span className="text-gray-500 italic">Klik nama barang untuk melihat rincian per outlet</span>
                  )}
                </div>
                <div className="overflow-x-auto">
                  <table className="min-w-full text-sm border-collapse">
                    <thead>
                      <tr className="bg-gray-800">
                        <th className="px-4 py-3 text-left text-gray-200 font-semibold border border-gray-700 sticky left-0 bg-gray-800 min-w-[220px] z-10">
                          {pivotDataMkt.isByOutlet ? 'Nama Outlet' : 'Nama Barang'}
                        </th>
                        {pivotDataMkt.months.map(m => (
                          <th key={m} className="px-4 py-3 text-right text-gray-200 font-semibold border border-gray-700 whitespace-nowrap min-w-[120px]">
                            {blnLabelMkt(m)}
                          </th>
                        ))}
                        <th className="px-4 py-3 text-right text-blue-400 font-semibold border border-gray-700 whitespace-nowrap min-w-[130px]">
                          Grand Total
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {pivotDataMkt.rows.map((row, idx) => (
                        <tr key={idx} className={`hover:bg-gray-800/60 ${idx % 2 === 0 ? '' : 'bg-gray-900/60'}`}>
                          <td
                            onClick={pivotDataMkt.isByOutlet ? undefined : () => handleFilterChangeMkt('namaBarang', row.name)}
                            className={`px-4 py-2 text-gray-200 border border-gray-800 sticky left-0 bg-gray-900 font-medium z-10 text-sm ${pivotDataMkt.isByOutlet ? '' : 'cursor-pointer hover:text-blue-300 hover:underline'}`}
                          >
                            {row.name}
                          </td>
                          {pivotDataMkt.months.map(m => (
                            <td key={m} className="px-4 py-2 text-right text-gray-300 border border-gray-800 tabular-nums text-sm">
                              {row.monthData.has(m) ? row.monthData.get(m)!.toLocaleString('id-ID') : ''}
                            </td>
                          ))}
                          <td className="px-4 py-2 text-right text-blue-400 font-semibold border border-gray-800 tabular-nums text-sm">
                            {row.total.toLocaleString('id-ID')}
                          </td>
                        </tr>
                      ))}
                      <tr className="bg-gray-800 font-semibold border-t-2 border-gray-600">
                        <td className="px-4 py-3 text-gray-100 border border-gray-700 sticky left-0 bg-gray-800 z-10">
                          Grand Total
                        </td>
                        {pivotDataMkt.months.map(m => (
                          <td key={m} className="px-4 py-3 text-right text-gray-100 border border-gray-700 tabular-nums">
                            {(pivotDataMkt.colTotals.get(m) || 0).toLocaleString('id-ID')}
                          </td>
                        ))}
                        <td className="px-4 py-3 text-right text-blue-400 border border-gray-700 tabular-nums">
                          {pivotDataMkt.grandTotal.toLocaleString('id-ID')}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}
          </div>
        )}

        {/* REPORT SALES TAB */}
        {tab === 'report-sales' && (
          <div className="space-y-5 sm:space-y-6">
            {/* Header */}
            <div>
              <h2 className="text-lg sm:text-2xl font-bold text-white">📊 Report Sales</h2>
              <p className="text-gray-400 text-xs sm:text-sm mt-0.5">Laporan pencapaian sales dari database — diupload oleh admin</p>
            </div>

            {salesLoadingMkt ? (
              <div className="flex justify-center py-12">
                <LoadingSpinner />
              </div>
            ) : salesReportMkt.length === 0 ? (
              <div className="bg-gray-900 border-2 border-dashed border-gray-700 rounded-xl p-12 text-center">
                <div className="text-5xl mb-4">📊</div>
                <h3 className="text-lg font-semibold text-white mb-2">Belum ada data report</h3>
                <p className="text-gray-400 text-sm">Data akan tersedia setelah admin mengupload CSV report sales</p>
              </div>
            ) : (
              <>
                {/* File info */}
                <div className="flex items-center gap-2 text-sm text-gray-400">
                  <span>📄</span>
                  <span className="text-green-400 font-medium">{salesFileNameMkt}</span>
                  <span>—</span>
                  <span>{salesReportMkt.length.toLocaleString('id-ID')} outlet</span>
                </div>

                {/* Summary Cards */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3">
                  {[
                    { label: 'Total Outlet', value: salesSummaryMkt.total.toLocaleString('id-ID'), sub: `${salesSummaryMkt.aktif} aktif`, color: 'blue' },
                    { label: 'Total Target', value: `Rp ${salesSummaryMkt.totalTarget.toLocaleString('id-ID')}`, sub: 'dari filter aktif', color: 'gray' },
                    { label: 'Total Pencapaian', value: `Rp ${salesSummaryMkt.totalPencapaian.toLocaleString('id-ID')}`, sub: `selisih: Rp ${(salesSummaryMkt.totalPencapaian - salesSummaryMkt.totalTarget).toLocaleString('id-ID')}`, color: salesSummaryMkt.totalPencapaian >= salesSummaryMkt.totalTarget ? 'green' : 'red' },
                    { label: 'P/T %', value: `${salesSummaryMkt.ptPersen.toFixed(1)}%`, sub: `Poin: ${salesSummaryMkt.pointPersen.toFixed(1)}%`, color: salesSummaryMkt.ptPersen >= 100 ? 'green' : salesSummaryMkt.ptPersen >= 80 ? 'yellow' : 'red' },
                  ].map(card => (
                    <div key={card.label} className="bg-gray-900 rounded-xl p-3 sm:p-4 border border-gray-800">
                      <p className="text-gray-400 text-xs mb-1">{card.label}</p>
                      <p className={`text-base sm:text-lg font-bold ${card.color === 'green' ? 'text-green-400' : card.color === 'red' ? 'text-red-400' : card.color === 'yellow' ? 'text-yellow-400' : card.color === 'blue' ? 'text-blue-400' : 'text-white'}`}>{card.value}</p>
                      <p className="text-gray-500 text-xs mt-0.5">{card.sub}</p>
                    </div>
                  ))}
                </div>

                {/* Filters */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <select value={salesFilterStatusMkt} onChange={e => setSalesFilterStatusMkt(e.target.value)} className="bg-gray-900 border border-gray-800 text-white text-sm rounded-lg px-3 py-2 focus:outline-none focus:border-green-500">
                    <option value="all">Semua Status</option>
                    <option value="on">Aktif (ON)</option>
                    <option value="off">Non-Aktif (OFF)</option>
                  </select>
                  <select value={salesFilterMEMkt} onChange={e => setSalesFilterMEMkt(e.target.value)} className="bg-gray-900 border border-gray-800 text-white text-sm rounded-lg px-3 py-2 focus:outline-none focus:border-green-500">
                    <option value="all">Semua ME</option>
                    {salesOptionsMkt.mes.map(v => <option key={v} value={v}>{v}</option>)}
                  </select>
                  <select value={salesFilterClusterMkt} onChange={e => setSalesFilterClusterMkt(e.target.value)} className="bg-gray-900 border border-gray-800 text-white text-sm rounded-lg px-3 py-2 focus:outline-none focus:border-green-500">
                    <option value="all">Semua Cluster</option>
                    {salesOptionsMkt.clusters.map(v => <option key={v} value={v}>{v}</option>)}
                  </select>
                  <select value={salesFilterKelompokMkt} onChange={e => setSalesFilterKelompokMkt(e.target.value)} className="bg-gray-900 border border-gray-800 text-white text-sm rounded-lg px-3 py-2 focus:outline-none focus:border-green-500">
                    <option value="all">Semua Kelompok</option>
                    {salesOptionsMkt.kelompoks.map(v => <option key={v} value={v}>{v}</option>)}
                  </select>
                </div>

                {/* Table */}
                <div className="overflow-auto max-h-[60vh] rounded-xl border border-gray-800">
                  <table className="min-w-full text-sm">
                    <thead className="bg-gray-900 text-gray-400 text-xs uppercase sticky top-0 z-10">
                      <tr>
                        {(
                          [
                            ['no_outlet', 'No Outlet'], ['nama_outlet', 'Nama Outlet'],
                            ['status', 'Status'], ['me', 'ME'], ['cluster', 'Cluster'], ['kelompok', 'Kelompok'],
                            ['target', 'Target'], ['pencapaian', 'Pencapaian'],
                            ['pt_persen', 'P/T %'], ['pt_selisih', 'P-T'],
                            ['t_poin', 'T Poin'], ['p_poin', 'P Poin'], ['poin_persen', 'P Poin/T Poin %'],
                          ] as [keyof SalesReportRowMkt, string][]
                        ).map(([key, label]) => (
                          <th key={key} className="px-3 py-3 text-left cursor-pointer hover:text-white select-none whitespace-nowrap"
                            onClick={() => {
                              if (salesSortKeyMkt === key) setSalesSortDirMkt(d => d === 'asc' ? 'desc' : 'asc');
                              else { setSalesSortKeyMkt(key); setSalesSortDirMkt('asc'); }
                            }}>
                            {label} {salesSortKeyMkt === key ? (salesSortDirMkt === 'asc' ? '▲' : '▼') : ''}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {salesFilteredMkt.map((row, idx) => {
                        const ptColor = row.pt_persen >= 100 ? 'text-green-400' : row.pt_persen >= 80 ? 'text-yellow-400' : 'text-red-400';
                        const poinColor = row.poin_persen >= 100 ? 'text-green-400' : row.poin_persen >= 80 ? 'text-yellow-400' : 'text-red-400';
                        const isAktif = row.status.toLowerCase() === 'on';
                        return (
                          <tr key={idx} className="border-t border-gray-800 hover:bg-gray-800/40">
                            <td className="px-3 py-2.5 text-gray-300">{row.no_outlet}</td>
                            <td className="px-3 py-2.5 text-white font-medium whitespace-nowrap">{row.nama_outlet}</td>
                            <td className="px-3 py-2.5">
                              <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${isAktif ? 'bg-green-900/50 text-green-300' : 'bg-gray-700 text-gray-400'}`}>
                                {isAktif ? 'ON' : 'OFF'}
                              </span>
                            </td>
                            <td className="px-3 py-2.5 text-gray-300 whitespace-nowrap">{row.me}</td>
                            <td className="px-3 py-2.5 text-gray-300">{row.cluster}</td>
                            <td className="px-3 py-2.5 text-gray-300 whitespace-nowrap">{row.kelompok}</td>
                            <td className="px-3 py-2.5 text-gray-300 text-right">{row.target.toLocaleString('id-ID')}</td>
                            <td className="px-3 py-2.5 text-gray-300 text-right">{row.pencapaian.toLocaleString('id-ID')}</td>
                            <td className={`px-3 py-2.5 text-right font-semibold ${ptColor}`}>{row.pt_persen.toFixed(1)}%</td>
                            <td className={`px-3 py-2.5 text-right ${row.pt_selisih >= 0 ? 'text-green-400' : 'text-red-400'}`}>{row.pt_selisih.toLocaleString('id-ID')}</td>
                            <td className="px-3 py-2.5 text-gray-300 text-right">{row.t_poin.toLocaleString('id-ID')}</td>
                            <td className="px-3 py-2.5 text-gray-300 text-right">{row.p_poin.toLocaleString('id-ID')}</td>
                            <td className={`px-3 py-2.5 text-right font-semibold ${poinColor}`}>{row.poin_persen.toFixed(1)}%</td>
                          </tr>
                        );
                      })}
                      {/* Summary row */}
                      <tr className="border-t-2 border-gray-600 bg-gray-900 font-semibold text-xs">
                        <td className="px-3 py-2.5 text-gray-400" colSpan={6}>TOTAL ({salesFilteredMkt.length} outlet)</td>
                        <td className="px-3 py-2.5 text-white text-right">{salesSummaryMkt.totalTarget.toLocaleString('id-ID')}</td>
                        <td className="px-3 py-2.5 text-white text-right">{salesSummaryMkt.totalPencapaian.toLocaleString('id-ID')}</td>
                        <td className={`px-3 py-2.5 text-right ${salesSummaryMkt.ptPersen >= 100 ? 'text-green-400' : salesSummaryMkt.ptPersen >= 80 ? 'text-yellow-400' : 'text-red-400'}`}>{salesSummaryMkt.ptPersen.toFixed(1)}%</td>
                        <td className={`px-3 py-2.5 text-right ${salesSummaryMkt.totalPencapaian - salesSummaryMkt.totalTarget >= 0 ? 'text-green-400' : 'text-red-400'}`}>{(salesSummaryMkt.totalPencapaian - salesSummaryMkt.totalTarget).toLocaleString('id-ID')}</td>
                        <td className="px-3 py-2.5 text-white text-right">{salesSummaryMkt.totalTPoin.toLocaleString('id-ID')}</td>
                        <td className="px-3 py-2.5 text-white text-right">{salesSummaryMkt.totalPPoin.toLocaleString('id-ID')}</td>
                        <td className={`px-3 py-2.5 text-right ${salesSummaryMkt.pointPersen >= 100 ? 'text-green-400' : salesSummaryMkt.pointPersen >= 80 ? 'text-yellow-400' : 'text-red-400'}`}>{salesSummaryMkt.pointPersen.toFixed(1)}%</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        )}

        {tab === 'cek-faktur' && (
          <div>
            <h2 className="text-lg sm:text-2xl font-bold text-white mb-1">🧾 Cek Faktur</h2>
            <p className="text-gray-400 text-xs sm:text-sm mb-4">Filter faktur piutang per outlet &amp; konfirmasi yang sudah lewat jatuh tempo</p>
            <InvoiceAgingTable canUpload={false} />
          </div>
        )}

        {/* Daftar Harga Tab */}
        {tab === 'daftar-harga' && (
          <div>
            <DaftarHargaTable />
          </div>
        )}

        {/* Barang Promo Tab */}
        {tab === 'barang-promo' && (
          <div className="bg-gray-50 rounded-xl p-3 sm:p-4">
            <BarangPromo />
          </div>
        )}

        {/* Rekap Barang Kosong Tab */}
        {tab === 'barang-kosong' && (
          <div className="bg-gray-50 rounded-xl p-3 sm:p-4">
            <RekapBarangKosong />
          </div>
        )}
      </main>
      </div>

      {/* Pengajuan Diskon Modal */}
      {showDiscountRequestModal && (
        <div className="fixed inset-0 bg-black/60 flex items-end sm:items-center justify-center z-50">
          <div className="bg-gray-900 border-t sm:border border-gray-800 rounded-t-2xl sm:rounded-2xl p-5 sm:p-6 w-full sm:max-w-2xl max-h-[92vh] overflow-y-auto">
            <div className="sm:hidden w-10 h-1 bg-gray-600 rounded-full mx-auto -mt-2 mb-4" />
            <h2 className="text-xl font-bold mb-5 text-white">Ajukan Pengajuan Diskon</h2>

            <div className="space-y-4 mb-5">
              {/* Outlet Dropdown */}
              <div>
                <label className="block text-sm font-medium text-white mb-1.5">Pilih Outlet *</label>
                <div className="relative">
                  <input
                    type="text"
                    placeholder="Cari outlet..."
                    value={outletSearchDiscount}
                    onChange={(e) => setOutletSearchDiscount(e.target.value)}
                    onFocus={() => setShowOutletDropdown(true)}
                    className="w-full bg-gray-800 border border-gray-700 rounded px-3 py-2 text-white placeholder-gray-500 focus:outline-none focus:border-blue-600 text-sm"
                  />
                  {showOutletDropdown && (
                    <div className="absolute top-full left-0 right-0 mt-1 bg-gray-800 border border-gray-700 rounded max-h-40 overflow-y-auto z-20 shadow-xl">
                      {outlets
                        .filter((outlet) => {
                          const search = outletSearchDiscount.toLowerCase();
                          return (
                            (outlet.name || '').toString().toLowerCase().includes(search) ||
                            (outlet.nio || '').toString().toLowerCase().includes(search)
                          );
                        })
                        .map((outlet, idx) => (
                          <div
                            key={idx}
                            onMouseDown={() => {
                              setSelectedOutletDiscount(String(outlet.id || outlet.nio || ''));
                              setOutletSearchDiscount(`${outlet.nio} - ${outlet.name}`);
                              setShowOutletDropdown(false);
                            }}
                            className="px-3 py-2 hover:bg-gray-700 cursor-pointer text-white text-sm"
                          >
                            {outlet.nio} - {outlet.name}
                          </div>
                        ))}
                      {outlets.filter((o) => (o.name || '').toString().toLowerCase().includes(outletSearchDiscount.toLowerCase())).length === 0 && (
                        <div className="px-3 py-2 text-gray-400 text-sm">Tidak ada outlet ditemukan</div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Daftar Item Barang */}
              <div>
                <div className="flex justify-between items-center mb-2">
                  <label className="block text-sm font-medium text-white">Daftar Item Barang *</label>
                  <button
                    type="button"
                    onClick={() => setDiscountItems(prev => [...prev, {
                      key: String(Date.now()),
                      productId: '', productSearch: '', productData: null,
                      discountPercentage: '', quantity: '1', showDropdown: false,
                    }])}
                    className="text-xs bg-blue-600 hover:bg-blue-700 text-white px-3 py-1 rounded transition-colors"
                  >
                    + Tambah Item
                  </button>
                </div>

                {/* Table header — Nama Barang | HJR | Diskon% | Qty | Nilai */}
                <div className="hidden sm:grid grid-cols-12 gap-2 mb-1 text-xs text-gray-500 font-medium px-1">
                  <span className="col-span-3">Nama Barang</span>
                  <span className="col-span-2">HJR</span>
                  <span className="col-span-2 text-center">Diskon (%)</span>
                  <span className="col-span-2 text-center">Qty</span>
                  <span className="col-span-2 text-right">Nilai</span>
                  <span className="col-span-1" />
                </div>

                <div className="space-y-2">
                  {discountItems.map((item) => {
                    const hjr = item.productData?.harga_jual_ragasi || 0;
                    const qty = parseFloat(item.quantity) || 0;
                    const disc = parseFloat(item.discountPercentage) || 0;
                    const nilai = (hjr - hjr * disc / 100) * qty;

                    return (
                      <div key={item.key} className="grid grid-cols-12 gap-2 items-center">
                        {/* Barang dropdown */}
                        <div className="col-span-12 sm:col-span-3 relative">
                          <input
                            type="text"
                            placeholder="Cari barang..."
                            value={item.productSearch}
                            onChange={(e) => setDiscountItems(prev => prev.map(it =>
                              it.key === item.key ? { ...it, productSearch: e.target.value, showDropdown: true } : it
                            ))}
                            onFocus={() => setDiscountItems(prev => prev.map(it =>
                              it.key === item.key ? { ...it, showDropdown: true } : it
                            ))}
                            disabled={loadingProducts}
                            className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-white text-sm placeholder-gray-500 focus:outline-none focus:border-blue-600"
                          />
                          {item.showDropdown && (
                            <div className="absolute top-full left-0 right-0 mt-0.5 bg-gray-800 border border-gray-700 rounded max-h-36 overflow-y-auto z-20 shadow-xl">
                              {loadingProducts ? (
                                <div className="px-3 py-2 text-gray-400 text-xs">Loading...</div>
                              ) : products
                                .filter(p => p.nama_barang.toLowerCase().includes(item.productSearch.toLowerCase()))
                                .slice(0, 50)
                                .map((product) => (
                                  <div
                                    key={product.id}
                                    onMouseDown={() => setDiscountItems(prev => prev.map(it =>
                                      it.key === item.key
                                        ? { ...it, productId: product.id, productSearch: product.nama_barang, productData: product, showDropdown: false }
                                        : it
                                    ))}
                                    className="px-3 py-1.5 hover:bg-gray-700 cursor-pointer text-xs"
                                  >
                                    <span className="text-white">{product.nama_barang}</span>
                                    {product.harga_jual_ragasi && (
                                      <span className="text-blue-400 ml-2">Rp {product.harga_jual_ragasi.toLocaleString('id-ID')}</span>
                                    )}
                                  </div>
                                ))}
                              {!loadingProducts && products.filter(p => p.nama_barang.toLowerCase().includes(item.productSearch.toLowerCase())).length === 0 && (
                                <div className="px-3 py-2 text-gray-400 text-xs">Tidak ditemukan</div>
                              )}
                            </div>
                          )}
                        </div>

                        {/* HJR — inline, langsung setelah nama barang */}
                        <div className="col-span-4 sm:col-span-2">
                          <span className={`text-xs font-medium ${hjr > 0 ? 'text-blue-400' : 'text-gray-600'}`}>
                            {hjr > 0 ? `Rp ${hjr.toLocaleString('id-ID')}` : '—'}
                          </span>
                        </div>

                        {/* Diskon % */}
                        <div className="col-span-3 sm:col-span-2">
                          <input
                            type="number"
                            placeholder="%"
                            min="0"
                            max="100"
                            value={item.discountPercentage}
                            onChange={(e) => setDiscountItems(prev => prev.map(it =>
                              it.key === item.key ? { ...it, discountPercentage: e.target.value } : it
                            ))}
                            className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-white text-sm text-center focus:outline-none focus:border-blue-600"
                          />
                        </div>

                        {/* Qty */}
                        <div className="col-span-2 sm:col-span-2">
                          <input
                            type="number"
                            placeholder="Qty"
                            min="1"
                            value={item.quantity}
                            onChange={(e) => setDiscountItems(prev => prev.map(it =>
                              it.key === item.key ? { ...it, quantity: e.target.value } : it
                            ))}
                            className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-white text-sm text-center focus:outline-none focus:border-blue-600"
                          />
                        </div>

                        {/* Nilai = (HJR − HJR × disc%) × Qty */}
                        <div className="col-span-2 sm:col-span-2 text-right">
                          {nilai > 0 ? (
                            <span className="text-green-400 text-xs font-semibold whitespace-nowrap">
                              Rp {Math.round(nilai).toLocaleString('id-ID')}
                            </span>
                          ) : (
                            <span className="text-gray-600 text-xs">—</span>
                          )}
                        </div>

                        {/* Remove */}
                        <div className="col-span-1 flex items-center justify-center">
                          {discountItems.length > 1 && (
                            <button
                              type="button"
                              onMouseDown={() => setDiscountItems(prev => prev.filter(it => it.key !== item.key))}
                              className="text-red-400 hover:text-red-300 text-xl leading-none"
                            >
                              ×
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Alasan */}
              <div>
                <label className="block text-sm font-medium text-white mb-1.5">Alasan Pengajuan *</label>
                <textarea
                  placeholder="Jelaskan alasan pengajuan diskon..."
                  value={discountReason}
                  onChange={(e) => setDiscountReason(e.target.value)}
                  className="w-full bg-gray-800 border border-gray-700 rounded px-3 py-2 text-white placeholder-gray-500 focus:outline-none focus:border-blue-600 resize-none text-sm"
                  rows={2}
                />
              </div>

              {/* Periode */}
              <div>
                <label className="block text-sm font-medium text-white mb-1.5">Periode Berlaku *</label>
                <div className="flex gap-2">
                  <input
                    type="date"
                    value={startDateDiscount}
                    onChange={(e) => setStartDateDiscount(e.target.value)}
                    className="flex-1 bg-gray-800 border border-gray-700 rounded px-3 py-2 text-white text-sm focus:outline-none focus:border-blue-600"
                  />
                  <span className="text-gray-500 self-center text-sm">s/d</span>
                  <input
                    type="date"
                    value={endDateDiscount}
                    onChange={(e) => setEndDateDiscount(e.target.value)}
                    className="flex-1 bg-gray-800 border border-gray-700 rounded px-3 py-2 text-white text-sm focus:outline-none focus:border-blue-600"
                  />
                </div>
              </div>
            </div>

            <div className="flex gap-3">
              <button
                onClick={() => { setShowDiscountRequestModal(false); resetDiscountForm(); }}
                disabled={submittingDiscount}
                className="flex-1 bg-gray-700 hover:bg-gray-600 text-white font-medium py-2 px-4 rounded-lg transition-colors disabled:opacity-50"
              >
                Batal
              </button>
              <button
                onClick={handleSubmitDiscountRequest}
                disabled={submittingDiscount}
                className="flex-1 bg-green-600 hover:bg-green-700 text-white font-medium py-2 px-4 rounded-lg transition-colors disabled:opacity-50"
              >
                {submittingDiscount ? 'Mengajukan...' : `Ajukan ${discountItems.filter(i => i.productId).length > 0 ? `(${discountItems.filter(i => i.productId).length} item)` : ''}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Pengajuan Limit Modal */}
      {showLimitRequestModal && (
        <div className="fixed inset-0 bg-black/60 flex items-end sm:items-center justify-center z-50">
          <div className="bg-gray-900 border-t sm:border border-gray-800 rounded-t-2xl sm:rounded-2xl p-5 sm:p-8 w-full sm:max-w-md max-h-[92vh] overflow-y-auto">
            <div className="sm:hidden w-10 h-1 bg-gray-600 rounded-full mx-auto -mt-2 mb-4" />
            <h2 className="text-xl font-bold mb-6 text-white">Ajukan Peningkatan Limit</h2>
            
            <div className="space-y-4 mb-6">
              <div>
                <label className="block text-sm font-medium text-white mb-2">Pilih Outlet *</label>
                <select className="w-full bg-gray-800 border border-gray-700 rounded px-3 py-2 text-white focus:outline-none focus:border-blue-600">
                  <option>-- Pilih Outlet --</option>
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium text-white mb-2">Limit Saat Ini</label>
                <input
                  type="text"
                  disabled
                  placeholder="Rp 0"
                  className="w-full bg-gray-800 border border-gray-700 rounded px-3 py-2 text-white placeholder-gray-500 opacity-50 cursor-not-allowed"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-white mb-2">Limit Baru yang Diajukan *</label>
                <input
                  type="number"
                  placeholder="Masukkan nominal limit baru"
                  value={limitAmount}
                  onChange={(e) => setLimitAmount(e.target.value)}
                  className="w-full bg-gray-800 border border-gray-700 rounded px-3 py-2 text-white placeholder-gray-500 focus:outline-none focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-white mb-2">Alasan Pengajuan *</label>
                <textarea
                  placeholder="Jelaskan alasan peningkatan limit..."
                  value={limitReason}
                  onChange={(e) => setLimitReason(e.target.value)}
                  className="w-full bg-gray-800 border border-gray-700 rounded px-3 py-2 text-white placeholder-gray-500 focus:outline-none focus:border-blue-600 resize-none"
                  rows={3}
                />
              </div>
            </div>

            <div className="flex gap-3">
              <button
                onClick={() => setShowLimitRequestModal(false)}
                className="flex-1 bg-gray-700 hover:bg-gray-600 text-white font-medium py-2 px-4 rounded-lg transition-colors"
              >
                Batal
              </button>
              <button
                onClick={() => setShowLimitRequestModal(false)}
                className="flex-1 bg-green-600 hover:bg-green-700 text-white font-medium py-2 px-4 rounded-lg transition-colors"
              >
                Ajukan
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Invoice Modal */}
      {showEditModal && editingInvoice && (
        <div className="fixed inset-0 bg-black/60 flex items-end sm:items-center justify-center z-50">
          <div className="bg-gray-900 border-t sm:border border-gray-800 rounded-t-2xl sm:rounded-2xl p-5 sm:p-8 w-full sm:max-w-md max-h-[92vh] overflow-y-auto">
            <div className="sm:hidden w-10 h-1 bg-gray-600 rounded-full mx-auto -mt-2 mb-4" />
            <h2 className="text-xl font-bold mb-4 text-white">Catatan Invoice</h2>
            
            <div className="space-y-4 mb-6">
              <div>
                <p className="text-sm text-gray-400 mb-1">Invoice Number</p>
                <p className="text-white font-semibold">#{editingInvoice.invoice_number}</p>
              </div>

              <div>
                <p className="text-sm text-gray-400 mb-1">Outlet</p>
                <p className="text-white">
                  {editingInvoice.outlet?.name || editingInvoice.outlet_id}
                  {editingInvoice.outlet?.nio && ` (${editingInvoice.outlet.nio})`}
                </p>
              </div>

              <div>
                <p className="text-sm text-gray-400 mb-1">Status</p>
                <span className={`px-3 py-1 rounded text-sm font-medium inline-block ${
                  editingInvoice.status === 'rejected'
                    ? 'bg-red-900 text-red-200'
                    : 'bg-yellow-900 text-yellow-200'
                }`}>
                  {editingInvoice.status === 'rejected' ? 'Ditolak' : 'Pending'}
                </span>
              </div>

              <div>
                <p className="text-sm text-gray-400 mb-1">Nilai Invoice</p>
                <p className="text-white font-semibold">Rp {Math.round(editingInvoice.amount || 0).toLocaleString('id-ID')}</p>
                <p className="text-xs text-gray-500 mt-0.5">Untuk mengubah barang/jumlah, pakai tombol ± Item.</p>
              </div>

              <div>
                <label className="block text-sm font-medium text-white mb-2">
                  Catatan
                </label>
                <textarea
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  placeholder="Tambahkan catatan jika ada perubahan..."
                  className="w-full bg-gray-800 border border-gray-700 rounded px-3 py-2 text-white placeholder-gray-500 focus:outline-none focus:border-blue-600 resize-none"
                  rows={3}
                />
              </div>
            </div>

            <div className="text-xs text-gray-500 mb-6">
              {editingInvoice.status === 'released' 
                ? '🔒 Invoice sudah di-release, tidak dapat di-edit'
                : '📝 Catatan bisa diubah selama invoice belum di-release'}
            </div>

            <div className="flex gap-3">
              <button
                onClick={closeEditModal}
                disabled={isSaving}
                className="flex-1 bg-gray-700 hover:bg-gray-600 disabled:bg-gray-600 text-white font-medium py-2 px-4 rounded-lg transition-colors"
              >
                Batal
              </button>
              <button
                onClick={handleSaveInvoice}
                disabled={isSaving}
                className="flex-1 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-600 text-white font-medium py-2 px-4 rounded-lg transition-colors"
              >
                {isSaving ? 'Menyimpan...' : 'Simpan'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Detail Modal */}
      {showDetailModal && detailInvoice && (
        <div className="fixed inset-0 bg-black/60 flex items-end sm:items-center justify-center z-50">
          <div className="bg-gray-900 border-t sm:border border-gray-800 rounded-t-2xl sm:rounded-2xl p-4 sm:p-6 w-full sm:max-w-2xl max-h-[92vh] overflow-y-auto">
            <div className="sm:hidden w-10 h-1 bg-gray-600 rounded-full mx-auto -mt-1 mb-4" />
            {isBelumRelease(detailInvoice) && (
              <div className="mb-4 rounded-lg bg-red-600 px-4 py-3 text-white">
                <div className="text-lg font-extrabold tracking-wide">⚠️ BELUM RELEASE</div>
                <div className="text-xs text-red-100">Menunggu persetujuan keuangan — isi & harga masih dapat berubah.</div>
              </div>
            )}
            <div className="flex justify-between items-start mb-6">
              <div>
                <h2 className="text-2xl font-bold text-white">
                  {detailInvoice.outlet?.name || detailInvoice.outlet_id}
                </h2>
                <p className="text-gray-400 text-sm mt-2">
                  Invoice: {detailInvoice.invoice_number} • Order: {detailInvoice.order_id?.slice(0, 8).toUpperCase()}
                </p>
              </div>
              <button
                onClick={closeDetailModal}
                className="text-gray-400 hover:text-white text-2xl"
              >
                ✕
              </button>
            </div>

            {/* Amount */}
            <div className="bg-gray-800 rounded-lg p-4 mb-6 border border-gray-700">
              <div className="flex flex-col gap-4 md:flex-row md:justify-between md:items-end">
                <div>
                  <p className="text-gray-400 text-sm mb-1">Total Amount</p>
                  <p className="text-white font-bold text-2xl">
                    Rp {detailInvoice.amount?.toLocaleString('id-ID') || 0}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-gray-400 text-sm mb-1">Status</p>
                  <span className={`px-3 py-1 rounded-full text-sm font-semibold ${
                    detailInvoice.status === 'released'
                      ? 'bg-green-900 text-green-200'
                      : detailInvoice.status === 'rejected'
                      ? 'bg-red-900 text-red-200'
                      : detailInvoice.status === 'paid'
                      ? 'bg-blue-900 text-blue-200'
                      : isBelumRelease(detailInvoice)
                      ? 'bg-red-900 text-red-200'
                      : 'bg-gray-700 text-gray-200'
                  }`}>
                    {detailInvoice.status === 'released' ? '✓ Released' : 
                     detailInvoice.status === 'rejected' ? '✗ Rejected' : 
                     detailInvoice.status === 'paid' ? '💰 Paid' :
                     isBelumRelease(detailInvoice) ? `Belum Release (${detailInvoice.status === 'draft' ? 'Draft' : 'Posted'})` : 'Unknown'}
                  </span>
                  <div className="mt-2"><LabelPromo items={detailInvoice.items} /></div>
                </div>
              </div>
              {detailInvoice.status === 'posted' && (
                <div className="mt-3 text-sm text-gray-300">
                  Posted: <span className="text-white">{waktuDb(detailInvoice.created_at).toLocaleDateString('id-ID')} {waktuDb(detailInvoice.created_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}</span>
                </div>
              )}
            </div>

            {/* Daftar Barang */}
            {(() => {
              const items = parseInvoiceItemsForPDF(detailInvoice);
              if (items.length === 0) return null;
              return (
                <div className="mb-6">
                  <h3 className="text-white font-semibold mb-3">Daftar Barang ({items.length})</h3>
                  <div className="bg-gray-800 border border-gray-700 rounded-lg divide-y divide-gray-700">
                    {items.map((item, i) => {
                      const nama = item.product_name || item.nama_barang || item.name || item.customName || item.product?.name || '-';
                      const qty = Number(item.qty || item.quantity || 0);
                      const harga = Number(item.price || item.harga || item.product?.price || item.customPrice || 0);
                      const diskon = Number(item.discount || 0);
                      const subtotal = Number(item.subtotal ?? qty * harga * (1 - diskon / 100));
                      return (
                        <div key={i} className="px-3 py-2 text-sm">
                          <div className="text-white break-words">{i + 1}. {String(nama)}</div>
                          <div className="flex justify-between text-xs text-gray-400 mt-0.5">
                            <span>{qty.toLocaleString('id-ID')} × Rp {harga.toLocaleString('id-ID')}{diskon ? ` · disk ${diskon.toLocaleString('id-ID')}%` : ''}</span>
                            <span className="text-white font-semibold">Rp {subtotal.toLocaleString('id-ID')}</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            {/* Status Badges */}
            <div className="mb-6">
              <h3 className="text-white font-semibold mb-3">Status Proses</h3>
              <div className="flex flex-wrap gap-2">
                {detailInvoice.logistik_in_status && (
                  <span className={`px-3 py-2 rounded text-sm font-semibold ${
                    detailInvoice.logistik_in_status === 'terpacking'
                      ? 'bg-blue-900 text-blue-200'
                      : 'bg-gray-800 text-gray-300'
                  }`}>
                    {detailInvoice.logistik_in_status === 'terpacking' ? '✓ Packed' : '⏳ Packing'}
                  </span>
                )}
                {detailInvoice.faktur_status && (
                  <span className={`px-3 py-2 rounded text-sm font-semibold ${
                    detailInvoice.faktur_status === 'terfaktur'
                      ? 'bg-purple-900 text-purple-200'
                      : 'bg-gray-800 text-gray-300'
                  }`}>
                    {detailInvoice.faktur_status === 'terfaktur' ? '✓ Invoiced' : '⏳ Invoicing'}
                  </span>
                )}
                {detailInvoice.shipment_status && (
                  <span className={`px-3 py-2 rounded text-sm font-semibold ${
                    detailInvoice.shipment_status === 'ready'
                      ? 'bg-amber-900 text-amber-200'
                      : detailInvoice.shipment_status === 'planned'
                      ? 'bg-orange-900 text-orange-200'
                      : detailInvoice.shipment_status === 'completed'
                      ? 'bg-green-900 text-green-200'
                      : 'bg-gray-800 text-gray-300'
                  }`}>
                    {detailInvoice.shipment_status === 'ready' ? '🚚 Ready' :
                     detailInvoice.shipment_status === 'planned' ? '📋 Planned' :
                     detailInvoice.shipment_status === 'completed' ? '✓ Shipped' : 'Pending'}
                  </span>
                )}
              </div>
            </div>

            {/* Notes Section */}
            <div className="space-y-4">
              {/* Keuangan Notes */}
              {detailInvoice.keuangan_notes && (
                <div className="bg-blue-900/20 border border-blue-700 rounded-lg p-4">
                  <h4 className="text-blue-400 font-semibold mb-2">💰 Catatan Admin Keuangan</h4>
                  <p className="text-blue-200 text-sm">{detailInvoice.keuangan_notes}</p>
                </div>
              )}

              {/* Packing Notes */}
              {detailInvoice.packing_officer_name && (
                <div className="bg-blue-900/20 border border-blue-700 rounded-lg p-4">
                  <h4 className="text-blue-400 font-semibold mb-2">📦 Catatan Packing (Gudang)</h4>
                  <div className="space-y-1 text-blue-200 text-sm">
                    <p><span className="text-blue-300">Petugas:</span> {detailInvoice.packing_officer_name}</p>
                    {detailInvoice.packing_verified_at && typeof detailInvoice.packing_verified_at === 'string' && (
                      <p><span className="text-blue-300">Waktu Terpacking:</span> {waktuDb(detailInvoice.packing_verified_at).toLocaleDateString('id-ID')} {waktuDb(detailInvoice.packing_verified_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}</p>
                    )}
                    {detailInvoice.packing_notes && (
                      <p><span className="text-blue-300">Catatan:</span> {detailInvoice.packing_notes}</p>
                    )}
                  </div>
                </div>
              )}

              {/* Faktur Notes */}
              {detailInvoice.faktur_officer_name && (
                <div className="bg-purple-900/20 border border-purple-700 rounded-lg p-4">
                  <div className="flex items-center justify-between mb-2">
                    <h4 className="text-purple-400 font-semibold">📄 Catatan Fakturis</h4>
                    <button
                      onClick={() => openFakturPhotosModal(detailInvoice.id)}
                      className="bg-purple-600 hover:bg-purple-700 text-white text-xs px-3 py-1 rounded transition"
                    >
                      📸 Lihat Foto
                    </button>
                  </div>
                  <div className="space-y-1 text-purple-200 text-sm">
                    <p><span className="text-purple-300">Petugas:</span> {detailInvoice.faktur_officer_name}</p>
                    {detailInvoice.faktur_verified_at && typeof detailInvoice.faktur_verified_at === 'string' && (
                      <p><span className="text-purple-300">Waktu Faktur:</span> {waktuDb(detailInvoice.faktur_verified_at).toLocaleDateString('id-ID')} {waktuDb(detailInvoice.faktur_verified_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}</p>
                    )}
                    {detailInvoice.faktur_notes && (
                      <p><span className="text-purple-300">Catatan:</span> {detailInvoice.faktur_notes}</p>
                    )}
                  </div>
                </div>
              )}

              {/* Expedisi Notes */}
              {detailInvoice.expedisi_officer_name && (
                <div className="bg-amber-900/20 border border-amber-700 rounded-lg p-4">
                  <h4 className="text-amber-400 font-semibold mb-2">🚚 Catatan Expedisi</h4>
                  <div className="space-y-1 text-amber-200 text-sm">
                    <p><span className="text-amber-300">Petugas:</span> {detailInvoice.expedisi_officer_name || '-'}</p>
                    {detailInvoice.shipment_plan && (
                      <p><span className="text-amber-300">Rencana Kirim:</span> {detailInvoice.shipment_plan || '-'}</p>
                    )}
                    {detailInvoice.shipment_date && typeof detailInvoice.shipment_date === 'string' && (
                      <p><span className="text-amber-300">Tanggal Kirim:</span> {new Date(detailInvoice.shipment_date).toLocaleDateString('id-ID')}</p>
                    )}
                    {detailInvoice.delivery_notes && (
                      <p><span className="text-amber-300">Catatan Pengiriman:</span> {detailInvoice.delivery_notes}</p>
                    )}
                    {detailInvoice.delivery_date && typeof detailInvoice.delivery_date === 'string' && (
                      <p><span className="text-amber-300">Tanggal Terkirim:</span> {new Date(detailInvoice.delivery_date).toLocaleDateString('id-ID')}</p>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Action buttons */}
            <div className="flex gap-3 pt-6 border-t border-gray-800 mb-6">
              <button
                onClick={() => handleDownloadPDF(detailInvoice)}
                className="flex-1 font-medium py-2 px-4 rounded-lg transition-colors text-white bg-red-600 hover:bg-red-700"
              >
                📄 Lihat / Kirim Invoice
              </button>
              
              <button
                onClick={() => handleShareWhatsApp(detailInvoice)}
                className="flex-1 font-medium py-2 px-4 rounded-lg transition-colors text-white bg-green-600 hover:bg-green-700"
              >
                💬 Share WhatsApp
              </button>
            </div>

            {/* Close Button */}
            <button
              onClick={closeDetailModal}
              className="w-full bg-gray-700 hover:bg-gray-600 text-white font-medium py-2 px-4 rounded-lg transition-colors"
            >
              Tutup
            </button>
          </div>
        </div>
      )}

      {/* Faktur Photos Modal */}
      {showFakturPhotosModal && (
        <div className="fixed inset-0 bg-black/60 flex items-end sm:items-center justify-center z-50">
          <div className="bg-gray-900 border-t sm:border border-gray-800 rounded-t-2xl sm:rounded-2xl w-full sm:max-w-2xl max-h-[92vh] overflow-y-auto">
            <div className="sm:hidden w-10 h-1 bg-gray-600 rounded-full mx-auto mt-3 mb-1" />
            <div className="sticky top-0 bg-gray-800 px-6 py-4 border-b border-gray-700 flex items-center justify-between">
              <h2 className="text-xl font-bold text-white">📸 Foto Faktur</h2>
              <button
                onClick={closeFakturPhotosModal}
                className="text-gray-400 hover:text-white text-2xl"
              >
                ✕
              </button>
            </div>

            <div className="p-6">
              {loadingFakturPhotos ? (
                <div className="text-center py-8">
                  <p className="text-gray-400">Loading foto...</p>
                </div>
              ) : fakturPhotos.length === 0 ? (
                <div className="text-center py-8">
                  <p className="text-gray-400">Tidak ada foto faktur yang diupload</p>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-4">
                  {fakturPhotos.map((photo) => (
                    <div key={photo.id} className="bg-gray-800 rounded-lg overflow-hidden">
                      {photo.public_url ? (
                        <a
                          href={photo.public_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="block hover:opacity-80 transition"
                        >
                          <img
                            src={photo.public_url}
                            alt="Faktur"
                            className="w-full h-48 object-cover"
                          />
                        </a>
                      ) : (
                        <div className="w-full h-48 bg-gray-700 flex items-center justify-center">
                          <span className="text-gray-500">Image not available</span>
                        </div>
                      )}
                      <div className="p-3 text-xs text-gray-400">
                        <p className="truncate">{photo.image_path}</p>
                        {photo.uploaded_at && (
                          <p className="text-gray-500">
                            {new Date(photo.uploaded_at).toLocaleDateString('id-ID')}
                          </p>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="bg-gray-800 px-6 py-4 border-t border-gray-700">
              <button
                onClick={closeFakturPhotosModal}
                className="w-full bg-gray-700 hover:bg-gray-600 text-white font-medium py-2 px-4 rounded-lg transition-colors"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
