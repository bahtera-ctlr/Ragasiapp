-- ====== RBK: tanda barang baru (NSKU) ======
-- Jalankan sekali di Supabase SQL Editor (setelah create-rbk.sql). Aman dijalankan ulang.
--
-- Barang yang diminta outlet tetapi memang belum ada di katalog Ragasi dapat ditandai
-- ME sebagai NSKU (barang baru), untuk diajukan ke logistik.
-- match_status pada out_of_stock_requests:
--   'teridentifikasi'       = ada di katalog (NB), stok kosong / kurang
--   'nsku'                  = barang baru, belum ada di katalog
--   'belum_teridentifikasi' = nama belum dicocokkan
--
-- Fungsi rbk_catat di database disalin apa adanya; hanya penentuan match_status
-- yang ditambah pilihan 'nsku'. Tidak ada data yang diubah.

DO $$
DECLARE
  r RECORD;
  v_def TEXT;
  v_new TEXT;
BEGIN
  FOR r IN
    SELECT p.oid
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'rbk_catat'
  LOOP
    v_def := pg_get_functiondef(r.oid);
    IF position($q$CASE WHEN v_pid IS NOT NULL THEN 'teridentifikasi' WHEN v_item->>'jenis' = 'nsku' THEN 'nsku' ELSE 'belum_teridentifikasi' END$q$ IN v_def) > 0 THEN
      RAISE NOTICE 'rbk_catat sudah mendukung NSKU';
    ELSE
      v_new := replace(v_def, $q$CASE WHEN v_pid IS NOT NULL THEN 'teridentifikasi' ELSE 'belum_teridentifikasi' END$q$, $q$CASE WHEN v_pid IS NOT NULL THEN 'teridentifikasi' WHEN v_item->>'jenis' = 'nsku' THEN 'nsku' ELSE 'belum_teridentifikasi' END$q$);
      IF v_new = v_def THEN
        RAISE EXCEPTION 'rbk_catat tidak berisi bagian yang diharapkan — tidak diubah';
      END IF;
      EXECUTE v_new;
      RAISE NOTICE 'rbk_catat diperbarui: mendukung NSKU';
    END IF;
  END LOOP;
END $$;

CREATE INDEX IF NOT EXISTS idx_oosr_match_status ON public.out_of_stock_requests (match_status);

NOTIFY pgrst, 'reload schema';

SELECT 'RBK: tanda barang baru (NSKU) aktif' AS status;
