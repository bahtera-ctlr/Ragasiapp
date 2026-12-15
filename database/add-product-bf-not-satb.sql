-- Tambah kolom untuk format Data Barang baru (export Zahir):
--   BF    -> barang_fokus  (tanda barang fokus, contoh: "BF")
--   NOT   -> nomor_terapi  (number of terapi, contoh: "A1000")
--   Sat B -> satuan_besar  (satuan besar: BOX / BALL / LSN / BTL ...)
-- Aman dijalankan ulang (IF NOT EXISTS). Tidak mengubah / menghapus data yang ada.

ALTER TABLE public.products ADD COLUMN IF NOT EXISTS barang_fokus VARCHAR(20) DEFAULT NULL;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS nomor_terapi VARCHAR(50) DEFAULT NULL;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS satuan_besar VARCHAR(20) DEFAULT NULL;

-- Supaya API Supabase langsung mengenali kolom baru
NOTIFY pgrst, 'reload schema';

SELECT 'Kolom barang_fokus, nomor_terapi, satuan_besar berhasil ditambahkan' AS hasil;
