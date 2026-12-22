'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { exportProductsToCSV } from '@/lib/export';
import { uploadStagingProducts, getStagingProducts, parseCsvData } from '@/lib/products';

const ITEMS_PER_PAGE = 20;

/**
 * Master Data Barang: upload CSV (mengganti seluruh data barang), export CSV,
 * cari dan lihat daftar barang. Dipakai di halaman Super Admin.
 */
export default function DataBarangManager() {
  const [products, setProducts] = useState<Record<string, unknown>[]>([]);
  const [loadingProducts, setLoadingProducts] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [uploadSuccess, setUploadSuccess] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  const fetchProducts = useCallback(async () => {
    try {
      setLoadingProducts(true);
      const result = await getStagingProducts();
      if (result.error) {
        console.error('Error fetching products:', result.error);
      } else {
        setProducts(result.data || []);
        setPage(1);
      }
    } finally {
      setLoadingProducts(false);
    }
  }, []);

  useEffect(() => {
    fetchProducts();
  }, [fetchProducts]);

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setUploading(true);
    setUploadError('');
    setUploadSuccess('');

    try {
      const text = await file.text();
      const parseResult = parseCsvData(text);

      if (parseResult.error) {
        setUploadError(parseResult.error);
        return;
      }

      const uploadResult = await uploadStagingProducts(parseResult.data);

      if (uploadResult.error) {
        setUploadError(uploadResult.error);
      } else {
        const dupNote = parseResult.duplicatesRemoved
          ? ` (${parseResult.duplicatesRemoved} baris NB duplikat di file digabung otomatis)`
          : '';
        const removedNote = uploadResult.removed
          ? ` ${uploadResult.removed} barang lama yang tidak ada di file dihapus.`
          : '';
        setUploadSuccess(`✓ Berhasil upload ${parseResult.data.length} produk!${dupNote}${removedNote}`);
        await fetchProducts();
      }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      setUploadError(errorMsg);
      console.error('Upload error:', error);
    } finally {
      setUploading(false);
      event.target.value = '';
    }
  };

  const filteredProducts = useMemo(() => {
    if (!search) return products;
    const kw = search.toLowerCase();
    return products.filter(p =>
      String(p.nomor_barang || '').toLowerCase().includes(kw) ||
      String(p.nama_barang || '').toLowerCase().includes(kw) ||
      String(p.golongan_barang || '').toLowerCase().includes(kw)
    );
  }, [products, search]);

  const totalPages = Math.ceil(filteredProducts.length / ITEMS_PER_PAGE);
  const startIdx = (page - 1) * ITEMS_PER_PAGE;
  const paginatedProducts = useMemo(
    () => filteredProducts.slice(startIdx, startIdx + ITEMS_PER_PAGE),
    [filteredProducts, startIdx]
  );

  return (
    <div>
      <div className="mb-6">
        <h2 className="text-2xl font-bold text-white">Master Data Barang</h2>
        <p className="text-sm text-gray-400 mt-1">Upload & kelola data produk/barang</p>
      </div>

      {/* Upload */}
      <div className="bg-gray-900 border-2 border-dashed border-gray-700 rounded-lg p-6 sm:p-8 mb-6">
        <div className="text-center">
          <p className="text-lg font-semibold mb-4 text-white">Upload Data Barang</p>
          <p className="text-sm text-gray-400 mb-6">
            Format CSV (pemisah titik koma / ;): NB; GOL; TP; BF; FL; Point; Nama Barang; NOT; Komposisi; Principal; Sat K; HJR; STOCK; Sat B; ISI<br />
            <span className="text-xs text-gray-500 mt-2 block">
              NB = Nomor Barang (wajib unik — jika ada NB yang sama muncul lebih dari satu baris, hanya baris terakhir yang dipakai)<br />
              GOL = Golongan Barang · TP = Target Product · BF = Barang Fokus · FL = Flash Sale (isi FL, kolom boleh tidak ada)<br />
              Point = Bobot Poin (khusus cluster 1) · NOT = Number of Terapi<br />
              Sat K = Satuan kecil, satuan harga HJR (STR / AMP / VIAL / BTL)<br />
              HJR = Harga Jual Ragasi · STOCK = Stok tersedia<br />
              Sat B = Satuan besar (BOX / BALL / LSN) · ISI = Isi per satuan besar
            </span>
            <span className="text-xs text-yellow-500 mt-3 block">⚠️ Upload menggantikan seluruh data barang: barang yang tidak ada di file akan dihapus</span>
          </p>

          <label className="inline-block">
            <input
              type="file"
              accept=".csv,.txt"
              onChange={handleFileUpload}
              disabled={uploading}
              className="hidden"
            />
            <span className={`inline-block px-6 py-3 rounded font-semibold cursor-pointer transition-colors ${
              uploading
                ? 'bg-gray-600 text-gray-400 cursor-not-allowed'
                : 'bg-blue-600 hover:bg-blue-700 text-white'
            }`}>
              {uploading ? '⏳ Uploading...' : '📤 Pilih File CSV'}
            </span>
          </label>
        </div>
      </div>

      {uploadError && (
        <div className="bg-red-900 border border-red-700 text-red-200 px-4 py-3 rounded mb-4 text-sm">
          {uploadError}
        </div>
      )}

      {uploadSuccess && (
        <div className="bg-green-900 border border-green-700 text-green-200 px-4 py-3 rounded mb-4 text-sm">
          {uploadSuccess}
        </div>
      )}

      {/* Export */}
      <button
        onClick={() => exportProductsToCSV(products as Parameters<typeof exportProductsToCSV>[0])}
        disabled={products.length === 0}
        className="w-full bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white font-medium py-3 px-4 rounded-lg transition-colors mb-6"
      >
        📥 Export ke CSV
      </button>

      {/* Status */}
      <div className="bg-gray-900 rounded-lg border border-gray-800 p-6 mb-6">
        <h3 className="text-lg font-semibold mb-4 text-white">Status Data Barang Saat Ini</h3>
        <p className="text-gray-400">Total produk: <span className="text-white font-bold">{products.length}</span></p>
      </div>

      {/* Search */}
      <div className="flex gap-3 mb-6">
        <input
          type="text"
          placeholder="🔍 Cari berdasarkan NB, Nama Barang, atau Golongan..."
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
          className="flex-1 min-w-0 px-4 py-2 bg-gray-800 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:border-blue-500"
        />
        {search && (
          <button
            onClick={() => {
              setSearch('');
              setPage(1);
            }}
            className="px-4 py-2 bg-gray-700 hover:bg-gray-600 text-white rounded-lg transition-colors"
          >
            ✕ Clear
          </button>
        )}
      </div>

      {/* Table */}
      <div className="bg-gray-900 rounded-lg border border-gray-800 p-4 sm:p-6">
        <div className="flex flex-wrap justify-between items-center gap-2 mb-4">
          <h3 className="text-lg font-semibold text-white">Daftar Data Barang</h3>
          <div className="text-sm text-gray-400">
            {paginatedProducts.length > 0 ? `${startIdx + 1}-${Math.min(startIdx + ITEMS_PER_PAGE, filteredProducts.length)}` : '0'} dari {filteredProducts.length} barang {search ? '(hasil pencarian)' : ''}
          </div>
        </div>
        {loadingProducts ? (
          <div className="text-center text-gray-400 py-8">Memuat data barang...</div>
        ) : filteredProducts.length === 0 ? (
          <div className="text-center text-gray-400 py-8">
            {products.length === 0 ? 'Belum ada data barang. Silakan upload file CSV di atas.' : 'Tidak ada barang yang sesuai dengan pencarian Anda.'}
          </div>
        ) : (
          <>
            <div className="overflow-x-auto mb-6">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-700 bg-gray-800">
                    <th className="px-4 py-3 text-left text-gray-300">NB</th>
                    <th className="px-4 py-3 text-left text-gray-300">GOL</th>
                    <th className="px-4 py-3 text-left text-gray-300">TP</th>
                    <th className="px-4 py-3 text-left text-gray-300">BF</th>
                    <th className="px-4 py-3 text-left text-gray-300">FL</th>
                    <th className="px-4 py-3 text-left text-gray-300">Point</th>
                    <th className="px-4 py-3 text-left text-gray-300">Nama Barang</th>
                    <th className="px-4 py-3 text-left text-gray-300">NOT</th>
                    <th className="px-4 py-3 text-left text-gray-300">Komposisi</th>
                    <th className="px-4 py-3 text-left text-gray-300">Principal</th>
                    <th className="px-4 py-3 text-left text-gray-300">Sat K</th>
                    <th className="px-4 py-3 text-right text-gray-300">HJR</th>
                    <th className="px-4 py-3 text-center text-gray-300">Stock</th>
                    <th className="px-4 py-3 text-left text-gray-300">Sat B</th>
                    <th className="px-4 py-3 text-center text-gray-300">ISI</th>
                  </tr>
                </thead>
                <tbody>
                  {paginatedProducts.map((product, idx) => (
                    <tr key={String(product.id ?? idx)} className="border-b border-gray-700 hover:bg-gray-800 transition">
                      <td className="px-4 py-3 text-white font-semibold">{String(product.nomor_barang || '')}</td>
                      <td className="px-4 py-3 text-gray-400 text-xs">{String(product.golongan_barang || '-')}</td>
                      <td className="px-4 py-3 text-gray-400 text-xs">{String(product.program || '-')}</td>
                      <td className="px-4 py-3 text-gray-400 text-xs">{String(product.barang_fokus || '-')}</td>
                      <td className="px-4 py-3 text-gray-400 text-xs">{String(product.flash_sale || '-')}</td>
                      <td className="px-4 py-3 text-gray-400 text-xs">{product.bobot_poin ? Number(product.bobot_poin).toLocaleString('id-ID') : '-'}</td>
                      <td className="px-4 py-3 text-white">{String(product.nama_barang || '')}</td>
                      <td className="px-4 py-3 text-gray-400 text-xs">{String(product.nomor_terapi || '-')}</td>
                      <td className="px-4 py-3 text-gray-400 text-xs">{String(product.komposisi || '-')}</td>
                      <td className="px-4 py-3 text-gray-400 text-xs">{String(product.principle || '-')}</td>
                      <td className="px-4 py-3 text-gray-400">{String(product.satuan || '-')}</td>
                      <td className="px-4 py-3 text-right font-semibold text-white">
                        {product.harga_jual_ragasi ? `Rp ${Number(product.harga_jual_ragasi).toLocaleString('id-ID')}` : '-'}
                      </td>
                      <td className="px-4 py-3 text-center text-white">{Number(product.stok || 0)}</td>
                      <td className="px-4 py-3 text-gray-400">{String(product.satuan_besar || '-')}</td>
                      <td className="px-4 py-3 text-center text-gray-400">{product.isi_box ? Number(product.isi_box) : '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {totalPages > 1 && (
              <div className="flex justify-center items-center gap-3 mt-6 pb-2 text-sm">
                <button
                  onClick={() => setPage(p => Math.max(p - 1, 1))}
                  disabled={page === 1}
                  className="px-3 py-2 bg-gray-700 text-white rounded hover:bg-gray-600 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  ← Sebelumnya
                </button>
                <span className="text-gray-400">Halaman {page} / {totalPages}</span>
                <button
                  onClick={() => setPage(p => Math.min(p + 1, totalPages))}
                  disabled={page === totalPages}
                  className="px-3 py-2 bg-gray-700 text-white rounded hover:bg-gray-600 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Berikutnya →
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
