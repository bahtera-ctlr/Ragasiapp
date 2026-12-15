-- =====================================================================
-- REKAP BARANG KOSONG (RBK) — Tahap 3a
-- Jalankan SELURUH file ini sekali di Supabase SQL Editor.
--
-- Isi:
--   1. Memakai ulang tabel out_of_stock_requests (kosong & belum dipakai)
--      dengan menambah kolom. Tidak ada kolom lama yang dihapus.
--   2. Tabel riwayat status out_of_stock_request_events (tidak pernah dihapus).
--   3. Fungsi rbk_catat: mencatat barang kosong dari Sales Order
--      (aman jika terkirim 2x: request_key unik).
--   4. Tabel product_aliases + fungsi rbk_alias_list / rbk_alias_simpan:
--      sistem "belajar" singkatan nama barang dari koreksi marketing
--      (mis. "pct mef" → PARACET BOX MEF).
--   5. Outlet khusus pengujian "TES RBK" (NIO 99999901).
--
-- Aman: tidak mengubah tabel orders/invoices/products, tidak menghapus data.
-- recap_barang_kosong (tabel lama) dibiarkan, tidak dipakai.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. TABEL PERMINTAAN BARANG KOSONG
-- ---------------------------------------------------------------------
ALTER TABLE public.out_of_stock_requests
  ADD COLUMN IF NOT EXISTS request_key        TEXT,
  ADD COLUMN IF NOT EXISTS batch_id           UUID,
  ADD COLUMN IF NOT EXISTS order_id           UUID,
  ADD COLUMN IF NOT EXISTS source             TEXT,
  ADD COLUMN IF NOT EXISTS outlet_nio         TEXT,
  ADD COLUMN IF NOT EXISTS outlet_name        TEXT,
  ADD COLUMN IF NOT EXISTS me_outlet          TEXT,
  ADD COLUMN IF NOT EXISTS marketing_id       UUID,
  ADD COLUMN IF NOT EXISTS marketing_name     TEXT,
  ADD COLUMN IF NOT EXISTS product_id         UUID,
  ADD COLUMN IF NOT EXISTS nomor_barang       TEXT,
  ADD COLUMN IF NOT EXISTS nama_barang        TEXT,
  ADD COLUMN IF NOT EXISTS input_name         TEXT,
  ADD COLUMN IF NOT EXISTS input_line         TEXT,
  ADD COLUMN IF NOT EXISTS qty_input          NUMERIC,
  ADD COLUMN IF NOT EXISTS satuan_input       TEXT,
  ADD COLUMN IF NOT EXISTS qty_dasar          NUMERIC,
  ADD COLUMN IF NOT EXISTS satuan_dasar       TEXT,
  ADD COLUMN IF NOT EXISTS stok_saat_diminta  NUMERIC,
  ADD COLUMN IF NOT EXISTS match_status       TEXT,
  ADD COLUMN IF NOT EXISTS status_updated_at  TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS status_updated_by  UUID;

-- Tabel lama memakai status default 'OPEN' — ganti ke status RBK.
-- Hapus batasan CHECK lama pada tabel ini (jika ada) agar status baru bisa dipakai.
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.out_of_stock_requests'::regclass AND contype = 'c'
  LOOP
    EXECUTE format('ALTER TABLE public.out_of_stock_requests DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE public.out_of_stock_requests ALTER COLUMN status SET DEFAULT 'menunggu';

ALTER TABLE public.out_of_stock_requests
  ADD CONSTRAINT out_of_stock_requests_status_check
  CHECK (status IN ('menunggu', 'ditawarkan', 'berhasil', 'tidak_jadi', 'ditutup'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_oosr_request_key ON public.out_of_stock_requests(request_key);
CREATE INDEX IF NOT EXISTS idx_oosr_nomor_barang ON public.out_of_stock_requests(nomor_barang);
CREATE INDEX IF NOT EXISTS idx_oosr_outlet_nio   ON public.out_of_stock_requests(outlet_nio);
CREATE INDEX IF NOT EXISTS idx_oosr_created_at   ON public.out_of_stock_requests(created_at);
CREATE INDEX IF NOT EXISTS idx_oosr_batch        ON public.out_of_stock_requests(batch_id);


-- ---------------------------------------------------------------------
-- 2. RIWAYAT STATUS (audit, tidak pernah dihapus)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.out_of_stock_request_events (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id  UUID NOT NULL REFERENCES public.out_of_stock_requests(id) ON DELETE CASCADE,
  old_status  TEXT,
  new_status  TEXT NOT NULL,
  note        TEXT,
  user_id     UUID,
  user_name   TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_oosr_events_request ON public.out_of_stock_request_events(request_id, created_at);


-- ---------------------------------------------------------------------
-- 3. HAK AKSES TABEL: tidak bisa dibaca/ditulis langsung dari browser.
--    Semua lewat fungsi (SECURITY DEFINER) yang memeriksa login & role.
-- ---------------------------------------------------------------------
ALTER TABLE public.out_of_stock_requests       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.out_of_stock_request_events ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT policyname, tablename FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('out_of_stock_requests', 'out_of_stock_request_events')
  LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', r.policyname, r.tablename);
  END LOOP;
END $$;

REVOKE ALL ON public.out_of_stock_requests       FROM anon, authenticated;
REVOKE ALL ON public.out_of_stock_request_events FROM anon, authenticated;


-- ---------------------------------------------------------------------
-- 4. rbk_catat — dipanggil halaman Sales Order setelah order disimpan
--    (atau tanpa order jika semua barang kosong).
--
-- p_batch_id : UUID satu kali submit (dibuat di browser)
-- p_outlet_id: outlets.id
-- p_order_id : order yang dibuat bersamaan (boleh NULL)
-- p_items    : [{ line_no, product_id|null, input_name, input_line,
--                 qty_input, unit_type ('box'|'strip'|'satuan'),
--                 satuan_input, source }]
--
-- Data outlet, marketing, barang & stok diambil dari database (bukan dari
-- browser). qty_dasar dihitung dari ISI barang; jika ISI tidak diketahui
-- untuk permintaan per box, qty_dasar dibiarkan kosong (tidak ditebak).
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rbk_catat(
  p_batch_id  UUID,
  p_outlet_id UUID,
  p_order_id  UUID,
  p_items     JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid       UUID := auth.uid();
  v_user      RECORD;
  v_outlet    RECORD;
  v_item      JSONB;
  v_pid       UUID;
  v_nb        TEXT;
  v_nama      TEXT;
  v_isi       NUMERIC;
  v_sat       TEXT;
  v_stok      NUMERIC;
  v_line      INT;
  v_qty       NUMERIC;
  v_unit      TEXT;
  v_qty_dasar NUMERIC;
  v_key       TEXT;
  v_id        UUID;
  v_inserted  INT := 0;
  v_skipped   INT := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Belum login';
  END IF;

  SELECT u.id, u.name, u.role INTO v_user FROM users u WHERE u.id = v_uid;
  IF NOT FOUND OR v_user.role NOT IN ('marketing', 'super_admin') THEN
    RAISE EXCEPTION 'Tidak punya akses mencatat RBK';
  END IF;

  IF p_batch_id IS NULL THEN
    RAISE EXCEPTION 'batch_id wajib diisi';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Daftar barang kosong';
  END IF;
  IF jsonb_array_length(p_items) > 300 THEN
    RAISE EXCEPTION 'Terlalu banyak barang dalam satu kali catat (maks 300)';
  END IF;

  SELECT o.id, o.name, o.me, split_part(o.nio::TEXT, '-', 1) AS nio_dasar
  INTO v_outlet
  FROM outlets o WHERE o.id = p_outlet_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Outlet tidak ditemukan';
  END IF;

  FOR v_item IN SELECT jsonb_array_elements(p_items)
  LOOP
    v_line := (v_item->>'line_no')::INT;
    v_qty  := (v_item->>'qty_input')::NUMERIC;
    v_unit := lower(coalesce(v_item->>'unit_type', 'satuan'));

    IF v_line IS NULL OR v_line < 0 THEN
      RAISE EXCEPTION 'line_no tidak valid';
    END IF;
    IF v_qty IS NULL OR v_qty <= 0 OR v_qty > 100000 THEN
      RAISE EXCEPTION 'Jumlah tidak valid pada baris %', v_line;
    END IF;
    IF v_unit NOT IN ('box', 'strip', 'satuan') THEN
      v_unit := 'satuan';
    END IF;
    IF coalesce(length(v_item->>'input_name'), 0) > 300 OR coalesce(length(v_item->>'input_line'), 0) > 500 THEN
      RAISE EXCEPTION 'Teks barang terlalu panjang pada baris %', v_line;
    END IF;

    v_pid := NULL; v_nb := NULL; v_nama := NULL; v_isi := NULL; v_sat := NULL; v_stok := NULL;
    IF coalesce(v_item->>'product_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      SELECT p.id, p.nomor_barang, p.nama_barang, p.isi_box, p.satuan, p.stok
      INTO v_pid, v_nb, v_nama, v_isi, v_sat, v_stok
      FROM products p WHERE p.id = (v_item->>'product_id')::UUID;
    END IF;

    -- Konversi ke satuan dasar (Sat K) — hanya jika data barang mendukung
    v_qty_dasar := NULL;
    IF v_pid IS NOT NULL THEN
      IF v_unit = 'box' THEN
        IF coalesce(v_isi, 0) > 0 THEN
          v_qty_dasar := v_qty * v_isi;
        END IF;
      ELSE
        v_qty_dasar := v_qty;
      END IF;
    END IF;

    v_key := p_batch_id::TEXT || ':' || v_line::TEXT;

    INSERT INTO out_of_stock_requests (
      request_key, batch_id, order_id, source,
      outlet_id, outlet_nio, outlet_name, me_outlet,
      marketing_id, marketing_name,
      product_id, nomor_barang, nama_barang, product_name,
      input_name, input_line,
      qty, qty_input, satuan_input, qty_dasar, satuan_dasar,
      stok_saat_diminta, match_status,
      status, status_updated_at, status_updated_by, created_at
    ) VALUES (
      v_key, p_batch_id, p_order_id, left(coalesce(v_item->>'source', 'sales_order'), 30),
      v_outlet.id, v_outlet.nio_dasar, v_outlet.name, v_outlet.me,
      v_user.id, v_user.name,
      v_pid, v_nb, v_nama,
      coalesce(v_nama, v_item->>'input_name'),
      left(v_item->>'input_name', 300), left(v_item->>'input_line', 500),
      ceil(v_qty)::INT, v_qty, left(coalesce(v_item->>'satuan_input', v_unit), 30),
      v_qty_dasar, CASE WHEN v_qty_dasar IS NOT NULL THEN v_sat END,
      v_stok,
      CASE WHEN v_pid IS NOT NULL THEN 'teridentifikasi' WHEN v_item->>'jenis' = 'nsku' THEN 'nsku' ELSE 'belum_teridentifikasi' END,
      'menunggu', NOW(), v_user.id, NOW()
    )
    ON CONFLICT (request_key) DO NOTHING
    RETURNING id INTO v_id;

    IF v_id IS NULL THEN
      v_skipped := v_skipped + 1;
    ELSE
      v_inserted := v_inserted + 1;
      INSERT INTO out_of_stock_request_events (request_id, old_status, new_status, note, user_id, user_name)
      VALUES (v_id, NULL, 'menunggu', 'Dicatat dari Sales Order', v_user.id, v_user.name);
    END IF;
    v_id := NULL;
  END LOOP;

  RETURN jsonb_build_object('dicatat', v_inserted, 'sudah_ada', v_skipped);
END;
$$;

REVOKE ALL ON FUNCTION public.rbk_catat(UUID, UUID, UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rbk_catat(UUID, UUID, UUID, JSONB) TO authenticated, service_role;


-- ---------------------------------------------------------------------
-- 5. ALIAS / SINGKATAN NAMA BARANG (belajar dari koreksi marketing)
--
-- alias_norm   : nama dari pesanan yang sudah dinormalisasi oleh aplikasi
--                (huruf kecil, tanpa satuan & tanda baca), mis. "pct mef".
-- nomor_barang : NB barang yang benar. Disimpan NB (bukan id) agar tetap
--                berlaku setelah upload ulang Data Barang.
-- Satu alias hanya menunjuk ke satu barang; koreksi terbaru menggantikan.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.product_aliases (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  alias_norm    TEXT NOT NULL UNIQUE,
  alias_text    TEXT,
  nomor_barang  TEXT NOT NULL,
  nama_barang   TEXT,
  created_by    UUID,
  created_by_name TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by    UUID,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  use_count     INTEGER NOT NULL DEFAULT 1
);
ALTER TABLE public.product_aliases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.product_aliases FROM anon, authenticated;

-- Daftar alias untuk halaman Sales Order (marketing & super_admin)
CREATE OR REPLACE FUNCTION public.rbk_alias_list()
RETURNS TABLE (alias_norm TEXT, nomor_barang TEXT)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM users u WHERE u.id = auth.uid() AND u.role IN ('marketing', 'super_admin')) THEN
    RAISE EXCEPTION 'Tidak punya akses';
  END IF;
  RETURN QUERY SELECT a.alias_norm, a.nomor_barang FROM product_aliases a;
END;
$$;

-- Simpan / perbarui alias saat marketing mengoreksi barang di Sales Order
CREATE OR REPLACE FUNCTION public.rbk_alias_simpan(p_alias_norm TEXT, p_alias_text TEXT, p_product_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_name  TEXT;
  v_role  TEXT;
  v_nb    TEXT;
  v_nama  TEXT;
  v_alias TEXT := lower(regexp_replace(trim(coalesce(p_alias_norm, '')), '\s+', ' ', 'g'));
BEGIN
  SELECT u.name, u.role INTO v_name, v_role FROM users u WHERE u.id = v_uid;
  IF v_role IS NULL OR v_role NOT IN ('marketing', 'super_admin') THEN
    RAISE EXCEPTION 'Tidak punya akses';
  END IF;
  IF length(v_alias) < 2 OR length(v_alias) > 200 THEN
    RAISE EXCEPTION 'Alias tidak valid';
  END IF;

  SELECT p.nomor_barang, p.nama_barang INTO v_nb, v_nama FROM products p WHERE p.id = p_product_id;
  IF v_nb IS NULL THEN
    RAISE EXCEPTION 'Barang tidak ditemukan';
  END IF;

  INSERT INTO product_aliases (alias_norm, alias_text, nomor_barang, nama_barang, created_by, created_by_name, updated_by)
  VALUES (v_alias, left(p_alias_text, 300), v_nb, v_nama, v_uid, v_name, v_uid)
  ON CONFLICT (alias_norm) DO UPDATE
    SET nomor_barang = EXCLUDED.nomor_barang,
        nama_barang  = EXCLUDED.nama_barang,
        alias_text   = EXCLUDED.alias_text,
        updated_by   = v_uid,
        updated_at   = NOW(),
        use_count    = product_aliases.use_count + 1;

  RETURN jsonb_build_object('alias', v_alias, 'nomor_barang', v_nb, 'nama_barang', v_nama);
END;
$$;

REVOKE ALL ON FUNCTION public.rbk_alias_list() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.rbk_alias_simpan(TEXT, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rbk_alias_list() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rbk_alias_simpan(TEXT, TEXT, UUID) TO authenticated, service_role;


-- ---------------------------------------------------------------------
-- 6. OUTLET KHUSUS PENGUJIAN (hapus setelah pengujian selesai)
-- ---------------------------------------------------------------------
INSERT INTO public.outlets (name, nio, outlet_code, cluster, me, kelompok, is_active,
                            limit_rupiah, current_saldo, top_hari)
SELECT 'TES RBK', '99999901', '99999901', 'C1', 'ME1', 'TES', true, 100000000, 0, 30
WHERE NOT EXISTS (SELECT 1 FROM public.outlets WHERE nio = '99999901');


NOTIFY pgrst, 'reload schema';

SELECT 'RBK Tahap 3a: tabel, riwayat, alias, fungsi rbk_catat & outlet TES RBK berhasil dibuat' AS status;
