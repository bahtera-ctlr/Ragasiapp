'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/hooks';
import { getAccessToken } from '@/lib/auth';
import { LoadingSpinner } from '@/app/components/UIComponents';

// ---- Bentuk data dari /api/ai/chat (berasal langsung dari database, bukan ketikan AI) ----
type Rekomendasi = {
  no: number;
  nomor_barang: string | null;
  nama_barang: string;
  frekuensi: number;
  bulan_aktif: number;
  terakhir_dibeli: string | null;
  rata_qty: number | null;
  satuan: string | null;
  harga_jual: number | null;
  satuan_harga: string | null;
  stok: number | null;
  estimasi_potensi: number | null;
  total_nilai?: number | null;
  alasan: string;
  diskon_cluster?: number | null;
  harga_cluster?: number | null;
};

type Analisis = {
  outlet?: { nio_dasar?: string; nama?: string; me?: string | null; cluster?: string | null; kelompok?: string | null; panel?: string[] };
  periode?: { histori_mulai?: string; histori_akhir?: string; bulan_berjalan?: string; bulan_data_tersedia?: number; hari_ini?: string };
  data_terakhir?: { faktur_zahir_terakhir?: string | null; stok_diperbarui?: string | null };
  ringkasan?: {
    barang_pernah_dibeli?: number;
    sudah_dipesan_bulan_ini?: number;
    kandidat_stok_tersedia?: number;
    stok_kosong?: number;
    tidak_ada_di_katalog?: number;
    ditampilkan?: number;
  };
  rekomendasi?: Rekomendasi[];
  harga_cluster_info?: { cluster: string | null; cluster_dikenal: boolean };
};

type PetaOutletRow = {
  no: number;
  nio_dasar: string;
  nama: string;
  me: string | null;
  cluster: string | null;
  total_nilai: number;
  frekuensi: number;
  terakhir_dibeli: string | null;
  merek_teratas: string | null;
  nilai_barang_ini: number;
};

type PetaOutlet = {
  mode?: 'komposisi' | 'barang';
  barang?: { nomor_barang?: string; nama_barang?: string; komposisi?: string | null; stok?: number | null; harga_jual?: number | null; satuan?: string | null };
  periode?: { mulai?: string; akhir?: string; faktur_zahir_terakhir?: string | null };
  variasi_komposisi?: string[] | null;
  ringkasan?: {
    jumlah_outlet_pembeli?: number;
    total_nilai_semua_outlet?: number;
    ditampilkan?: number;
    total_nilai_ditampilkan?: number;
    belum_pernah_beli_barang_ini?: number | null;
  };
  outlet?: PetaOutletRow[];
};

type OutletPilihan = { nio: string; nio_dasar: string; nama: string; me: string | null; cluster: string | null };

type ChatItem = {
  role: 'user' | 'assistant';
  content: string;
  analisis?: Analisis | null;
  pilihan_outlet?: OutletPilihan[] | null;
  peta_outlet?: PetaOutlet | null;
  isError?: boolean;
};

const CONTOH_PERTANYAAN = [
  'Barang apa yang biasa dibeli outlet ... tapi belum order bulan ini?',
  'Cari outlet dengan nama ...',
  'Aku ingin menawarkan PYRIDOL TAB, outlet mana yang pemakaian paracetamol tab-nya paling banyak?',
  'Aku mau jual MEFINAL, siapa saja outlet yang order MEFINAL?',
];

const rupiah = (n: number | null | undefined) =>
  n == null ? '-' : 'Rp ' + Math.round(n).toLocaleString('id-ID');
const angka = (n: number | null | undefined) =>
  n == null ? '-' : Number(n).toLocaleString('id-ID', { maximumFractionDigits: 1 });
const tanggal = (s: string | null | undefined) => {
  if (!s) return '-';
  const d = new Date(s.length <= 10 ? s + 'T00:00:00' : s);
  if (isNaN(d.getTime())) return s;
  return d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Jakarta' });
};
/** Tanggal pendek untuk HP, mis. "16 Sep". */
const tanggalPendek = (s: string | null | undefined) => {
  if (!s) return '-';
  const d = new Date(s.length <= 10 ? s + 'T00:00:00' : s);
  if (isNaN(d.getTime())) return s;
  return d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', timeZone: 'Asia/Jakarta' });
};
/** Rupiah ringkas untuk HP, mis. "Rp 12,0 jt" / "Rp 850 rb". */
const rupiahRingkas = (n: number | null | undefined) => {
  if (n == null) return '-';
  if (Math.abs(n) >= 1_000_000) return 'Rp ' + (n / 1_000_000).toLocaleString('id-ID', { maximumFractionDigits: 1, minimumFractionDigits: 1 }) + ' jt';
  if (Math.abs(n) >= 1_000) return 'Rp ' + Math.round(n / 1_000).toLocaleString('id-ID') + ' rb';
  return rupiah(n);
};
const hariSejak =(s: string | null | undefined) => {
  if (!s) return null;
  const d = new Date(s.length <= 10 ? s + 'T00:00:00+07:00' : s);
  if (isNaN(d.getTime())) return null;
  return Math.floor((Date.now() - d.getTime()) / 86400000);
};

/** Harga yang ditawarkan: harga cluster jika ada, jika tidak harga jual (HJR). */
const hargaTawar = (row: Rekomendasi) => row.harga_cluster ?? row.harga_jual;

/** Teks penawaran untuk ditempel ke WhatsApp: hanya nama barang & harga. */
function teksPenawaran(rows: Rekomendasi[]) {
  return rows
    .map((row, i) => {
      const harga = hargaTawar(row);
      const satuan = row.satuan_harga ? `/${row.satuan_harga}` : '';
      return `${i + 1}. ${row.nama_barang} - ${harga == null ? 'harga belum tersedia' : rupiah(harga) + satuan}`;
    })
    .join('\n');
}

async function salinTeks(teks: string) {
  try {
    await navigator.clipboard.writeText(teks);
    return true;
  } catch {
    // Cadangan untuk browser HP lama
    const ta = document.createElement('textarea');
    ta.value = teks;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  }
}

function AnalisisCard({ a }: { a: Analisis }) {
  const rows = a.rekomendasi ?? [];
  const r = a.ringkasan ?? {};
  const umurZahir = hariSejak(a.data_terakhir?.faktur_zahir_terakhir);
  const info = a.harga_cluster_info;
  const adaHargaCluster = rows.some((row) => row.harga_cluster != null);
  const labelHarga = info?.cluster_dikenal ? `Harga ${info.cluster}` : 'Harga';
  const [copyStatus, setCopyStatus] = useState<'idle' | 'ok' | 'gagal'>('idle');

  const handleCopy = async () => {
    const ok = await salinTeks(teksPenawaran(rows));
    setCopyStatus(ok ? 'ok' : 'gagal');
    setTimeout(() => setCopyStatus('idle'), 2500);
  };

  return (
    <div className="mt-3 rounded-lg border border-gray-700 bg-gray-950 overflow-hidden">
      <div className="p-3 border-b border-gray-800">
        <p className="font-semibold text-white">
          {a.outlet?.nama ?? '-'} <span className="text-gray-400 font-normal">· NIO {a.outlet?.nio_dasar ?? '-'}</span>
        </p>
        <p className="text-xs text-gray-400 mt-1">
          ME: {a.outlet?.me ?? '-'} · Cluster: {a.outlet?.cluster ?? '-'}
          {a.outlet?.panel && a.outlet.panel.length > 1 ? ` · Panel: ${a.outlet.panel.join(', ')}` : ''}
        </p>
        <p className="hidden md:block text-xs text-gray-400 mt-1">
          Histori: {tanggal(a.periode?.histori_mulai)} – {tanggal(a.periode?.histori_akhir)} ({a.periode?.bulan_data_tersedia ?? '-'} bulan data)
          · Bulan berjalan: {a.periode?.bulan_berjalan ?? '-'}
        </p>
        <p className={`text-[11px] md:text-xs mt-1 ${umurZahir != null && umurZahir > 7 ? 'text-yellow-400' : 'text-gray-400'}`}>
          Faktur Zahir terakhir: {tanggal(a.data_terakhir?.faktur_zahir_terakhir)}
          {umurZahir != null && umurZahir > 7 ? ` (⚠️ ${umurZahir} hari lalu, data mungkin belum terbaru)` : ''}
          {' · '}Stok diperbarui: {tanggal(a.data_terakhir?.stok_diperbarui)}
        </p>
        <div className="flex flex-wrap gap-1.5 md:gap-2 mt-2 text-[11px] md:text-xs">
          <span className="px-2 py-1 rounded bg-green-900/60">Peluang (stok ada): {r.kandidat_stok_tersedia ?? 0}</span>
          <span className="px-2 py-1 rounded bg-gray-800">Sudah order bln ini: {r.sudah_dipesan_bulan_ini ?? 0}</span>
          <span className="px-2 py-1 rounded bg-gray-800">Pernah dibeli: {r.barang_pernah_dibeli ?? 0}</span>
          <span className="px-2 py-1 rounded bg-gray-800">Stok kosong: {r.stok_kosong ?? 0}</span>
          {(r.tidak_ada_di_katalog ?? 0) > 0 && (
            <span className="hidden md:inline px-2 py-1 rounded bg-gray-800">Tidak ada di katalog: {r.tidak_ada_di_katalog}</span>
          )}
        </div>
      </div>

      {rows.length > 0 && (
        <div className="p-3 border-b border-gray-800 flex flex-col md:flex-row md:items-center gap-2 md:justify-between">
          <p className="text-[11px] md:text-xs text-gray-400">
            {adaHargaCluster && info?.cluster_dikenal
              ? `Harga ${info.cluster} = harga jual dikurangi diskon reguler cluster ${info.cluster} (sama dengan menu Daftar Harga).`
              : 'Cluster outlet tidak dikenal (bukan C1/C2/C3): harga yang disalin adalah harga jual sebelum diskon.'}
          </p>
          <button
            onClick={handleCopy}
            className={`order-first md:order-none w-full md:w-auto shrink-0 px-3 py-2 md:py-1.5 rounded text-sm font-medium transition-colors ${
              copyStatus === 'ok' ? 'bg-green-700' : copyStatus === 'gagal' ? 'bg-red-700' : 'bg-blue-600 hover:bg-blue-700'
            }`}
          >
            {copyStatus === 'ok' ? '✅ Tersalin' : copyStatus === 'gagal' ? 'Gagal menyalin' : `📋 Copy ${rows.length} barang + harga`}
          </button>
        </div>
      )}

      {rows.length === 0 ? (
        <p className="p-3 text-sm text-gray-400">Tidak ada rekomendasi barang untuk outlet ini.</p>
      ) : (
        <>
          {/* Desktop: tabel */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-900 text-gray-300">
                <tr>
                  <th className="p-2 text-left">No</th>
                  <th className="p-2 text-left">Nama Barang</th>
                  <th className="p-2 text-right">Total 6 Bln</th>
                  <th className="p-2 text-right">Frekuensi</th>
                  <th className="p-2 text-left">Terakhir Dibeli</th>
                  <th className="p-2 text-right">Rata-rata Qty</th>
                  <th className="p-2 text-right">Harga Jual</th>
                  <th className="p-2 text-right">{labelHarga}</th>
                  <th className="p-2 text-right">Stok</th>
                  <th className="p-2 text-right">Estimasi Potensi</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.no} className="border-t border-gray-800 align-top">
                    <td className="p-2 text-gray-400">{row.no}</td>
                    <td className="p-2 text-white">{row.nama_barang}</td>
                    <td className="p-2 text-right whitespace-nowrap font-medium text-white">{rupiah(row.total_nilai)}</td>
                    <td className="p-2 text-right">{row.frekuensi}x</td>
                    <td className="p-2 whitespace-nowrap">{tanggal(row.terakhir_dibeli)}</td>
                    <td className="p-2 text-right whitespace-nowrap">{angka(row.rata_qty)} {row.satuan ?? ''}</td>
                    <td className="p-2 text-right whitespace-nowrap">
                      {rupiah(row.harga_jual)}{row.satuan_harga ? ` /${row.satuan_harga}` : ''}
                    </td>
                    <td className="p-2 text-right whitespace-nowrap">
                      {rupiah(hargaTawar(row))}
                      {row.diskon_cluster ? <span className="block text-[11px] text-yellow-400">disk {row.diskon_cluster}%</span> : null}
                    </td>
                    <td className="p-2 text-right">{angka(row.stok)}</td>
                    <td className="p-2 text-right whitespace-nowrap text-green-400">{rupiah(row.estimasi_potensi)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* HP: kartu */}
          <div className="md:hidden divide-y divide-gray-800">
            {rows.map((row) => (
              <div key={row.no} className="flex gap-2 px-3 py-2.5">
                <span className="w-5 shrink-0 pt-0.5 text-xs text-gray-500">{row.no}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium leading-snug text-white break-words">{row.nama_barang}</p>
                  <div className="mt-1 flex items-baseline justify-between gap-2">
                    <p className="text-sm text-white whitespace-nowrap">
                      {rupiah(hargaTawar(row))}
                      {row.satuan_harga && <span className="text-xs text-gray-400">/{row.satuan_harga}</span>}
                      {row.diskon_cluster ? <span className="ml-1 text-[11px] text-yellow-400">-{row.diskon_cluster}%</span> : null}
                    </p>
                    <p className="text-xs text-gray-400 whitespace-nowrap">
                      6 bln <span className="font-semibold text-green-400">{rupiahRingkas(row.total_nilai)}</span>
                    </p>
                  </div>
                  <p className="mt-0.5 text-[11px] text-gray-400">
                    {row.frekuensi}x beli · terakhir {tanggalPendek(row.terakhir_dibeli)} · rata {angka(row.rata_qty)} {row.satuan ?? ''} · stok {angka(row.stok)}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
      <p className="px-3 py-2 text-[11px] text-gray-500 border-t border-gray-800">
        Angka di atas diambil langsung dari database (histori Zahir, pesanan CRM, dan stok), bukan ditulis oleh AI.
        Urutan berdasarkan total nilai pembelian selama periode histori.
        <span className="hidden md:inline"> Estimasi potensi = rata-rata nilai pembelian per faktur.</span>
      </p>
    </div>
  );
}

/** Kartu "25 outlet teratas" untuk perencanaan penawaran barang. */
function PetaOutletCard({ p }: { p: PetaOutlet }) {
  const rows = p.outlet ?? [];
  const r = p.ringkasan ?? {};
  const b = p.barang ?? {};
  const modeKomposisi = p.mode === 'komposisi';
  const umurZahir = hariSejak(p.periode?.faktur_zahir_terakhir);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'ok' | 'gagal'>('idle');

  const judul = modeKomposisi
    ? `Outlet dengan pemakaian ${b.komposisi ?? '-'} terbanyak`
    : `Outlet pembeli ${b.nama_barang ?? '-'} terbanyak`;

  const handleCopy = async () => {
    const teks =
      `${judul} (${tanggal(p.periode?.mulai)} – ${tanggal(p.periode?.akhir)})\n` +
      rows
        .map((o) => `${o.no}. ${o.nama} (NIO ${o.nio_dasar}, ${o.me ?? '-'}) - ${rupiah(o.total_nilai)}`)
        .join('\n');
    const ok = await salinTeks(teks);
    setCopyStatus(ok ? 'ok' : 'gagal');
    setTimeout(() => setCopyStatus('idle'), 2500);
  };

  return (
    <div className="mt-3 rounded-lg border border-gray-700 bg-gray-950 overflow-hidden">
      <div className="p-3 border-b border-gray-800">
        <p className="font-semibold text-white">🎯 {judul}</p>
        <p className="text-xs text-gray-400 mt-1">
          Barang ditawarkan: {b.nama_barang ?? '-'} · NB {b.nomor_barang ?? '-'} · Stok {angka(b.stok)}
          {b.stok != null && b.stok <= 0 ? <span className="text-yellow-400"> (kosong)</span> : null}
        </p>
        {modeKomposisi && p.variasi_komposisi && p.variasi_komposisi.length > 0 && (
          <p className="text-xs text-gray-400 mt-1">Komposisi dihitung: {p.variasi_komposisi.join(', ')}</p>
        )}
        <p className={`text-[11px] md:text-xs mt-1 ${umurZahir != null && umurZahir > 7 ? 'text-yellow-400' : 'text-gray-400'}`}>
          Periode: {tanggal(p.periode?.mulai)} – {tanggal(p.periode?.akhir)} · Faktur Zahir terakhir: {tanggal(p.periode?.faktur_zahir_terakhir)}
          {umurZahir != null && umurZahir > 7 ? ` (⚠️ ${umurZahir} hari lalu)` : ''}
        </p>
        <div className="flex flex-wrap gap-1.5 md:gap-2 mt-2 text-[11px] md:text-xs">
          <span className="px-2 py-1 rounded bg-green-900/60">
            Total {r.ditampilkan ?? 0} outlet: {rupiahRingkas(r.total_nilai_ditampilkan)}
          </span>
          <span className="px-2 py-1 rounded bg-gray-800">Outlet pembeli: {r.jumlah_outlet_pembeli ?? 0}</span>
          {modeKomposisi && r.belum_pernah_beli_barang_ini != null && (
            <span className="px-2 py-1 rounded bg-blue-900/60">
              Belum pernah beli {b.nama_barang ?? 'barang ini'}: {r.belum_pernah_beli_barang_ini}
            </span>
          )}
        </div>
      </div>

      {rows.length > 0 && (
        <div className="p-3 border-b border-gray-800">
          <button
            onClick={handleCopy}
            className={`w-full md:w-auto px-3 py-2 md:py-1.5 rounded text-sm font-medium transition-colors ${
              copyStatus === 'ok' ? 'bg-green-700' : copyStatus === 'gagal' ? 'bg-red-700' : 'bg-blue-600 hover:bg-blue-700'
            }`}
          >
            {copyStatus === 'ok' ? '✅ Tersalin' : copyStatus === 'gagal' ? 'Gagal menyalin' : `📋 Copy ${rows.length} outlet`}
          </button>
        </div>
      )}

      {rows.length === 0 ? (
        <p className="p-3 text-sm text-gray-400">Belum ada outlet yang membeli dalam periode ini.</p>
      ) : (
        <>
          {/* Desktop: tabel */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-900 text-gray-300">
                <tr>
                  <th className="p-2 text-left">No</th>
                  <th className="p-2 text-left">Outlet</th>
                  <th className="p-2 text-left">ME</th>
                  <th className="p-2 text-right">Total 6 Bln</th>
                  <th className="p-2 text-right">Frekuensi</th>
                  <th className="p-2 text-left">Terakhir Beli</th>
                  {modeKomposisi && <th className="p-2 text-left">Merek Terbanyak</th>}
                  {modeKomposisi && <th className="p-2 text-center">Pernah Beli Barang Ini</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((o) => (
                  <tr key={o.nio_dasar} className="border-t border-gray-800 align-top">
                    <td className="p-2 text-gray-400">{o.no}</td>
                    <td className="p-2 text-white">
                      {o.nama} <span className="text-gray-500 text-xs">· {o.nio_dasar}{o.cluster ? ` · ${o.cluster}` : ''}</span>
                    </td>
                    <td className="p-2 whitespace-nowrap">{o.me ?? '-'}</td>
                    <td className="p-2 text-right whitespace-nowrap font-medium text-green-400">{rupiah(o.total_nilai)}</td>
                    <td className="p-2 text-right">{o.frekuensi}x</td>
                    <td className="p-2 whitespace-nowrap">{tanggal(o.terakhir_dibeli)}</td>
                    {modeKomposisi && <td className="p-2 text-gray-300">{o.merek_teratas ?? '-'}</td>}
                    {modeKomposisi && (
                      <td className="p-2 text-center whitespace-nowrap">
                        {o.nilai_barang_ini > 0 ? <span className="text-gray-300">✓ {rupiahRingkas(o.nilai_barang_ini)}</span> : <span className="text-blue-400">Belum</span>}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* HP: kartu */}
          <div className="md:hidden divide-y divide-gray-800">
            {rows.map((o) => (
              <div key={o.nio_dasar} className="flex gap-2 px-3 py-2.5">
                <span className="w-5 shrink-0 pt-0.5 text-xs text-gray-500">{o.no}</span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <p className="text-sm font-medium leading-snug text-white break-words">{o.nama}</p>
                    <p className="text-sm font-semibold text-green-400 whitespace-nowrap">{rupiahRingkas(o.total_nilai)}</p>
                  </div>
                  <p className="mt-0.5 text-[11px] text-gray-400">
                    {o.nio_dasar} · {o.me ?? '-'} · {o.frekuensi}x beli · terakhir {tanggalPendek(o.terakhir_dibeli)}
                  </p>
                  {modeKomposisi && (
                    <p className="mt-0.5 text-[11px] text-gray-400 break-words">
                      {o.nilai_barang_ini > 0 ? (
                        <span className="text-gray-300">✓ sudah beli barang ini</span>
                      ) : (
                        <span className="text-blue-400">Belum pernah beli barang ini</span>
                      )}
                      {o.merek_teratas ? ` · biasa: ${o.merek_teratas}` : ''}
                    </p>
                  )}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
      <p className="px-3 py-2 text-[11px] text-gray-500 border-t border-gray-800">
        Angka di atas diambil langsung dari histori faktur Zahir, bukan ditulis oleh AI. Urutan berdasarkan total nilai pembelian.
        {modeKomposisi ? ' Merek dan generik dengan komposisi yang sama digabung.' : ''}
      </p>
    </div>
  );
}

export default function AiAssistantPage() {
  const router = useRouter();
  const { user, userProfile, loading } = useAuth();
  const [chat, setChat] = useState<ChatItem[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [kuota, setKuota] = useState<{ terpakai_hari_ini: number; batas_harian: number } | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chat, sending]);

  if (loading) return <LoadingSpinner />;

  const role = userProfile?.role;
  if (!user || (role !== 'marketing' && role !== 'super_admin')) {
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

  const kirim = async (text: string) => {
    const pesan = text.trim();
    if (!pesan || sending) return;

    const riwayat: ChatItem[] = [...chat, { role: 'user', content: pesan }];
    setChat(riwayat);
    setInput('');
    setSending(true);

    try {
      const token = await getAccessToken();
      if (!token) throw new Error('Sesi login habis. Silakan login ulang.');

      // Kirim hanya teks percakapan (tanpa pesan error) ke server
      const messages = riwayat
        .filter((m) => !m.isError)
        .map((m) => ({ role: m.role, content: m.content }));

      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ messages }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || `Terjadi kesalahan (${res.status}).`);

      if (data.kuota) setKuota(data.kuota);
      setChat((c) => [
        ...c,
        {
          role: 'assistant',
          content: data.reply || '(AI tidak memberikan jawaban teks)',
          analisis: data.analisis ?? null,
          pilihan_outlet: data.pilihan_outlet ?? null,
          peta_outlet: data.peta_outlet ?? null,
        },
      ]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Terjadi kesalahan.';
      // Pesan user yang gagal dibuang dari riwayat agar percakapan tetap valid
      setChat((c) => [...c.slice(0, -1), { role: 'user', content: pesan, isError: true }, { role: 'assistant', content: '⚠️ ' + msg, isError: true }]);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="min-h-screen bg-black text-white flex flex-col">
      <header className="sticky top-0 z-10 bg-gray-950 border-b border-gray-800 px-4 py-3 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="text-lg font-bold">🤖 Si Joni</h1>
          <p className="text-xs text-gray-400 truncate">AI Assistant · peluang outlet & rencana penawaran</p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {kuota && (
            <span className="text-xs text-gray-400">
              {kuota.terpakai_hari_ini}/{kuota.batas_harian} hari ini
            </span>
          )}
          {chat.length > 0 && (
            <button
              onClick={() => setChat([])}
              disabled={sending}
              className="text-xs px-3 py-1.5 rounded bg-gray-800 hover:bg-gray-700 disabled:opacity-50"
            >
              Baru
            </button>
          )}
          <button
            onClick={() => router.push(role === 'super_admin' ? '/admin-super' : '/marketing')}
            className="text-xs px-3 py-1.5 rounded bg-gray-800 hover:bg-gray-700"
          >
            ← Kembali
          </button>
        </div>
      </header>

      <main className="flex-1 w-full max-w-5xl mx-auto px-2 md:px-3 py-4 space-y-4">
        {chat.length === 0 && (
          <div className="text-center text-gray-400 mt-8 space-y-4">
            <p className="text-lg text-white">👋 Halo, saya Si Joni!</p>
            <p className="text-sm">
              Tanyakan barang yang biasa dibeli sebuah outlet tetapi belum dipesan bulan ini (sebutkan nama outlet atau NIO),
              atau outlet mana yang paling banyak membeli suatu barang / komposisi untuk merencanakan penawaran.
            </p>
            <div className="flex flex-col gap-2 max-w-md mx-auto">
              {CONTOH_PERTANYAAN.map((q) => (
                <button
                  key={q}
                  onClick={() => setInput(q)}
                  className="text-left text-sm px-3 py-2 rounded bg-gray-900 border border-gray-800 hover:border-blue-600"
                >
                  {q}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-gray-500">
              Si Joni hanya membaca data, tidak bisa membuat, mengubah, atau menghapus order.
            </p>
          </div>
        )}

        {chat.map((m, i) => (
          <div key={i} className={m.role === 'user' ? 'flex justify-end' : ''}>
            <div
              className={
                m.role === 'user'
                  ? `max-w-[85%] rounded-lg px-3 py-2 text-sm ${m.isError ? 'bg-gray-800 text-gray-400' : 'bg-blue-700'}`
                  : `w-full rounded-lg px-2 md:px-3 py-2 text-sm ${m.isError ? 'bg-red-950 text-red-300' : 'bg-gray-900'}`
              }
            >
              <p className="whitespace-pre-wrap break-words">
                {m.content.split(/\*\*(.+?)\*\*/g).map((part, j) =>
                  j % 2 === 1 ? <strong key={j} className="text-white">{part}</strong> : part
                )}
              </p>

              {m.pilihan_outlet && m.pilihan_outlet.length > 0 && (
                <div className="mt-3 flex flex-col gap-2">
                  <p className="text-xs text-gray-400">Pilih outlet:</p>
                  {m.pilihan_outlet.map((o) => (
                    <button
                      key={o.nio}
                      disabled={sending}
                      onClick={() => kirim(`Analisis outlet NIO ${o.nio_dasar} (${o.nama})`)}
                      className="text-left text-sm px-3 py-2 rounded bg-gray-800 hover:bg-gray-700 disabled:opacity-50"
                    >
                      {o.nama} <span className="text-gray-400">· NIO {o.nio} · {o.me ?? '-'}{o.cluster ? ` · ${o.cluster}` : ''}</span>
                    </button>
                  ))}
                </div>
              )}

              {m.analisis && <AnalisisCard a={m.analisis} />}
              {m.peta_outlet && <PetaOutletCard p={m.peta_outlet} />}
            </div>
          </div>
        ))}

        {sending && <p className="text-sm text-gray-400 animate-pulse">Si Joni sedang menganalisis data…</p>}
        <div ref={bottomRef} />
      </main>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          kirim(input);
        }}
        className="sticky bottom-0 bg-gray-950 border-t border-gray-800 p-3"
      >
        <div className="max-w-5xl mx-auto flex gap-2">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            maxLength={2000}
            placeholder="Tanya Si Joni, contoh: peluang barang untuk outlet Evita"
            className="flex-1 min-w-0 rounded bg-gray-900 border border-gray-700 px-3 py-2 text-sm focus:outline-none focus:border-blue-600"
          />
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className="px-4 py-2 rounded bg-blue-600 hover:bg-blue-700 text-sm font-medium disabled:opacity-50"
          >
            Kirim
          </button>
        </div>
      </form>
    </div>
  );
}
