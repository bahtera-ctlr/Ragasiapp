-- ====== TAMBAH KOLOM nomor_barang KE invoice_history ======
-- Jalankan di Supabase SQL Editor SEBELUM upload ulang histori faktur
-- (dan sebelum deploy kode upload yang baru).
-- Aman: hanya menambah kolom & index, tidak mengubah/menghapus data.

-- Kolom NB dari Zahir (sama dengan products.nomor_barang)
ALTER TABLE public.invoice_history
  ADD COLUMN IF NOT EXISTS nomor_barang TEXT;

-- Index untuk analisis AI: histori per outlet per periode, dan per barang
CREATE INDEX IF NOT EXISTS idx_invoice_history_nomor_barang
  ON public.invoice_history(nomor_barang);
CREATE INDEX IF NOT EXISTS idx_invoice_history_no_outlet_tgl
  ON public.invoice_history(no_outlet, tgl);

SELECT 'Kolom nomor_barang berhasil ditambahkan ke invoice_history' AS status;
