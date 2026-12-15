-- ====== PERBAIKAN: Request Pengiriman ditolak saat Post Order ======
-- Jalankan sekali di Supabase SQL Editor. Aman dijalankan ulang.
--
-- Masalah: halaman Sales Order mengirim pilihan pengiriman
--   OTS, REGULER ONGKIR, REGULER FREE ONGKIR, EXPRESS, SAME DAY
-- tetapi database hanya menerima OTS, REGULER, EXPRESS
-- → error "Invalid shipping request: must be OTS, REGULER, or EXPRESS".
--
-- Perbaikan:
--   1. Aturan (CHECK) kolom orders.shipping_request menerima semua pilihan.
--   2. Fungsi create_sales_order_v2 di database disalin apa adanya, hanya daftar
--      pilihan pengirimannya yang diganti. Isi fungsi yang lain TIDAK berubah.

-- 1. Aturan kolom orders.shipping_request
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'public.orders'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%shipping_request%'
  LOOP
    EXECUTE format('ALTER TABLE public.orders DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE public.orders
  ADD CONSTRAINT orders_shipping_request_check
  CHECK (shipping_request IN ('OTS', 'REGULER', 'REGULER ONGKIR', 'REGULER FREE ONGKIR', 'EXPRESS', 'SAME DAY'));

-- 2. Fungsi create_sales_order_v2: ganti daftar pilihan pengiriman saja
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
    WHERE n.nspname = 'public' AND p.proname = 'create_sales_order_v2'
  LOOP
    v_def := pg_get_functiondef(r.oid);
    v_new := replace(
      v_def,
      $q$NOT IN ('OTS', 'REGULER', 'EXPRESS')$q$,
      $q$NOT IN ('OTS', 'REGULER', 'REGULER ONGKIR', 'REGULER FREE ONGKIR', 'EXPRESS', 'SAME DAY')$q$
    );
    v_new := replace(
      v_new,
      'must be OTS, REGULER, or EXPRESS',
      'must be OTS, REGULER ONGKIR, REGULER FREE ONGKIR, EXPRESS, or SAME DAY'
    );
    IF v_new = v_def THEN
      RAISE NOTICE 'create_sales_order_v2 (oid %) tidak berisi daftar lama — tidak diubah', r.oid;
    ELSE
      EXECUTE v_new;  -- pg_get_functiondef menghasilkan CREATE OR REPLACE FUNCTION
      RAISE NOTICE 'create_sales_order_v2 (oid %) diperbarui', r.oid;
    END IF;
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';

SELECT 'Request Pengiriman: semua pilihan (OTS, REGULER ONGKIR, REGULER FREE ONGKIR, EXPRESS, SAME DAY) sudah diterima' AS status;
