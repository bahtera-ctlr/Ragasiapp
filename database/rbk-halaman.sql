-- =====================================================================
-- REKAP BARANG KOSONG (RBK) — Tahap 3b: halaman RBK
-- Jalankan SELURUH file ini sekali di Supabase SQL Editor
-- (setelah create-rbk.sql dan rbk-nsku.sql). Aman dijalankan ulang.
--
-- Isi:
--   1. rbk_tutup_kedaluwarsa  : permintaan terbuka > 30 hari → 'ditutup'
--   2. rbk_daftar             : daftar permintaan + stok sekarang + status
--                               ketersediaan (stok dibagi ke permintaan terlama)
--   3. rbk_riwayat            : riwayat status satu permintaan
--   4. rbk_ubah_status        : ubah status follow-up (tercatat di riwayat)
--   5. rbk_koreksi_barang     : hubungkan permintaan NSKU / belum teridentifikasi
--                               ke barang di katalog
--   6. Pemicu pada orders     : outlet order lagi barang yang pernah kosong
--                               → permintaan otomatis 'berhasil'.
--                               Jika pemicu gagal, ORDER TETAP TERSIMPAN.
--
-- Tidak ada data yang dihapus. Tabel orders hanya mendapat pemicu (trigger)
-- yang membaca order baru; isi order tidak diubah.
-- =====================================================================


-- ---------------------------------------------------------------------
-- Pembantu: cek role pemanggil (marketing / super_admin)
-- ---------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.rbk_cek_akses();
CREATE OR REPLACE FUNCTION public.rbk_cek_akses()
RETURNS public.users
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user public.users%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Belum login';
  END IF;
  SELECT * INTO v_user FROM users u WHERE u.id = auth.uid();
  IF NOT FOUND OR v_user.role NOT IN ('marketing', 'super_admin') THEN
    RAISE EXCEPTION 'Tidak punya akses RBK';
  END IF;
  RETURN v_user;
END;
$$;
REVOKE ALL ON FUNCTION public.rbk_cek_akses() FROM PUBLIC, anon;


-- ---------------------------------------------------------------------
-- 1. Tutup otomatis permintaan yang lewat 30 hari
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rbk_tutup_kedaluwarsa()
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_n INT := 0;
BEGIN
  WITH ditutup AS (
    UPDATE out_of_stock_requests r
    SET status = 'ditutup', status_updated_at = NOW(), status_updated_by = NULL
    WHERE r.status IN ('menunggu', 'ditawarkan')
      AND r.created_at < NOW() - INTERVAL '30 days'
    RETURNING r.id, r.status
  ), ev AS (
    INSERT INTO out_of_stock_request_events (request_id, old_status, new_status, note, user_id, user_name)
    SELECT d.id, NULL, 'ditutup', 'Otomatis ditutup: lewat 30 hari', NULL, 'Sistem'
    FROM ditutup d
    RETURNING 1
  )
  SELECT count(*) INTO v_n FROM ev;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.rbk_tutup_kedaluwarsa() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rbk_tutup_kedaluwarsa() TO authenticated, service_role;


-- ---------------------------------------------------------------------
-- 2. Daftar permintaan
--    p_dari / p_sampai : tanggal (WIB) permintaan dibuat; NULL = 60 hari terakhir
--
--    ketersediaan (khusus barang teridentifikasi yang masih terbuka):
--      'ready'       stok sekarang cukup untuk permintaan ini, setelah dibagi
--                    berurutan ke permintaan yang lebih lama (barang yang sama)
--      'stok_kurang' stok ada, tetapi sudah habis untuk permintaan yang lebih lama
--      'kosong'      stok 0 / barang tidak ada lagi di katalog
--      NULL          permintaan sudah selesai, atau NSKU / belum teridentifikasi
-- ---------------------------------------------------------------------
-- CATATAN: versi terbaru rbk_daftar (dengan kolom NSKU) ada di rbk-nsku-master.sql.
-- Jika file ini dijalankan ulang, jalankan juga rbk-nsku-master.sql sesudahnya.
DROP FUNCTION IF EXISTS public.rbk_daftar(DATE, DATE);
CREATE OR REPLACE FUNCTION public.rbk_daftar(p_dari DATE DEFAULT NULL, p_sampai DATE DEFAULT NULL)
RETURNS TABLE (
  id UUID,
  created_at TIMESTAMPTZ,
  outlet_id UUID,
  outlet_nio TEXT,
  outlet_name TEXT,
  me_outlet TEXT,
  marketing_name TEXT,
  product_id UUID,
  nomor_barang TEXT,
  nama_barang TEXT,
  input_name TEXT,
  input_line TEXT,
  qty_input NUMERIC,
  satuan_input TEXT,
  qty_dasar NUMERIC,
  satuan_dasar TEXT,
  match_status TEXT,
  status TEXT,
  status_updated_at TIMESTAMPTZ,
  order_id UUID,
  stok_sekarang NUMERIC,
  satuan_barang TEXT,
  qty_alokasi NUMERIC,
  ketersediaan TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_dari   TIMESTAMPTZ;
  v_sampai TIMESTAMPTZ;
BEGIN
  PERFORM rbk_cek_akses();
  PERFORM rbk_tutup_kedaluwarsa();

  v_dari   := (coalesce(p_dari, (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE - 60)::TIMESTAMP) AT TIME ZONE 'Asia/Jakarta';
  v_sampai := ((coalesce(p_sampai, (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE) + 1)::TIMESTAMP) AT TIME ZONE 'Asia/Jakarta';

  RETURN QUERY
  WITH base AS (
    SELECT r.*,
           p.stok      AS p_stok,
           p.satuan    AS p_satuan,
           p.isi_box   AS p_isi,
           p.id        AS p_id
    FROM out_of_stock_requests r
    LEFT JOIN products p ON p.nomor_barang = r.nomor_barang
    WHERE r.request_key IS NOT NULL
  ),
  -- Pembagian stok: semua permintaan terbuka (tidak hanya periode yang dipilih)
  buka AS (
    SELECT b.id,
           b.nomor_barang,
           coalesce(b.qty_dasar,
                    CASE WHEN lower(coalesce(b.satuan_input, '')) = 'box' AND coalesce(b.p_isi, 0) > 0
                         THEN b.qty_input * b.p_isi END,
                    b.qty_input) AS q,
           coalesce(b.p_stok, 0) AS stok,
           b.created_at
    FROM base b
    WHERE b.status IN ('menunggu', 'ditawarkan')
      AND b.match_status = 'teridentifikasi'
      AND b.nomor_barang IS NOT NULL
  ),
  alokasi AS (
    SELECT x.id, x.q,
           CASE
             WHEN x.stok <= 0 THEN 'kosong'
             WHEN sum(x.q) OVER (PARTITION BY x.nomor_barang ORDER BY x.created_at, x.id) <= x.stok THEN 'ready'
             ELSE 'stok_kurang'
           END AS ket
    FROM buka x
  )
  SELECT b.id::UUID, b.created_at::TIMESTAMPTZ, b.outlet_id::TEXT::UUID, b.outlet_nio::TEXT, b.outlet_name::TEXT,
         b.me_outlet::TEXT, b.marketing_name::TEXT,
         coalesce(b.p_id::TEXT, b.product_id::TEXT)::UUID, b.nomor_barang::TEXT, b.nama_barang::TEXT,
         b.input_name::TEXT, b.input_line::TEXT,
         b.qty_input::NUMERIC, b.satuan_input::TEXT, b.qty_dasar::NUMERIC, b.satuan_dasar::TEXT,
         b.match_status::TEXT, b.status::TEXT,
         b.status_updated_at::TIMESTAMPTZ, b.order_id::TEXT::UUID,
         b.p_stok::NUMERIC, b.p_satuan::TEXT,
         a.q::NUMERIC, a.ket::TEXT
  FROM base b
  LEFT JOIN alokasi a ON a.id = b.id
  WHERE b.created_at >= v_dari AND b.created_at < v_sampai
  ORDER BY b.created_at DESC
  LIMIT 3000;
END;
$$;
REVOKE ALL ON FUNCTION public.rbk_daftar(DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rbk_daftar(DATE, DATE) TO authenticated, service_role;


-- ---------------------------------------------------------------------
-- 3. Riwayat status satu permintaan
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rbk_riwayat(p_id UUID)
RETURNS TABLE (created_at TIMESTAMPTZ, old_status TEXT, new_status TEXT, note TEXT, user_name TEXT)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  PERFORM rbk_cek_akses();
  RETURN QUERY
  SELECT e.created_at::TIMESTAMPTZ, e.old_status::TEXT, e.new_status::TEXT, e.note::TEXT, e.user_name::TEXT
  FROM out_of_stock_request_events e
  WHERE e.request_id = p_id
  ORDER BY e.created_at;
END;
$$;
REVOKE ALL ON FUNCTION public.rbk_riwayat(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rbk_riwayat(UUID) TO authenticated, service_role;


-- ---------------------------------------------------------------------
-- 4. Ubah status follow-up
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rbk_ubah_status(p_id UUID, p_status TEXT, p_note TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_old  TEXT;
BEGIN
  v_user := rbk_cek_akses();
  IF p_status NOT IN ('menunggu', 'ditawarkan', 'berhasil', 'tidak_jadi', 'ditutup') THEN
    RAISE EXCEPTION 'Status tidak valid';
  END IF;
  IF length(coalesce(p_note, '')) > 500 THEN
    RAISE EXCEPTION 'Catatan terlalu panjang (maks 500 karakter)';
  END IF;

  SELECT r.status INTO v_old FROM out_of_stock_requests r WHERE r.id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Permintaan tidak ditemukan';
  END IF;
  IF v_old = p_status THEN
    RETURN jsonb_build_object('status', p_status, 'berubah', false);
  END IF;

  UPDATE out_of_stock_requests
  SET status = p_status, status_updated_at = NOW(), status_updated_by = v_user.id
  WHERE id = p_id;

  INSERT INTO out_of_stock_request_events (request_id, old_status, new_status, note, user_id, user_name)
  VALUES (p_id, v_old, p_status, nullif(trim(coalesce(p_note, '')), ''), v_user.id, v_user.name);

  RETURN jsonb_build_object('status', p_status, 'berubah', true);
END;
$$;
REVOKE ALL ON FUNCTION public.rbk_ubah_status(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rbk_ubah_status(UUID, TEXT, TEXT) TO authenticated, service_role;


-- ---------------------------------------------------------------------
-- 5. Koreksi barang: NSKU / belum teridentifikasi → barang katalog
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rbk_koreksi_barang(p_id UUID, p_product_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user   public.users%ROWTYPE;
  v_req    RECORD;
  v_nb     TEXT;
  v_nama   TEXT;
  v_isi    NUMERIC;
  v_sat    TEXT;
  v_stok   NUMERIC;
  v_dasar  NUMERIC;
BEGIN
  v_user := rbk_cek_akses();

  SELECT r.id, r.status, r.qty_input, r.satuan_input, r.nama_barang, r.input_name, r.match_status
  INTO v_req FROM out_of_stock_requests r WHERE r.id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Permintaan tidak ditemukan';
  END IF;

  SELECT p.nomor_barang, p.nama_barang, p.isi_box, p.satuan, p.stok
  INTO v_nb, v_nama, v_isi, v_sat, v_stok
  FROM products p WHERE p.id = p_product_id;
  IF v_nb IS NULL THEN
    RAISE EXCEPTION 'Barang tidak ditemukan';
  END IF;

  IF lower(coalesce(v_req.satuan_input, '')) = 'box' THEN
    v_dasar := CASE WHEN coalesce(v_isi, 0) > 0 THEN v_req.qty_input * v_isi END;
  ELSE
    v_dasar := v_req.qty_input;
  END IF;

  UPDATE out_of_stock_requests
  SET product_id = p_product_id, nomor_barang = v_nb, nama_barang = v_nama, product_name = v_nama,
      qty_dasar = v_dasar, satuan_dasar = CASE WHEN v_dasar IS NOT NULL THEN v_sat END,
      match_status = 'teridentifikasi',
      status_updated_at = NOW(), status_updated_by = v_user.id
  WHERE id = p_id;

  INSERT INTO out_of_stock_request_events (request_id, old_status, new_status, note, user_id, user_name)
  VALUES (p_id, v_req.status, v_req.status,
          format('Barang dikoreksi: "%s" → %s (NB %s)', coalesce(v_req.nama_barang, v_req.input_name), v_nama, v_nb),
          v_user.id, v_user.name);

  RETURN jsonb_build_object('nomor_barang', v_nb, 'nama_barang', v_nama);
END;
$$;
REVOKE ALL ON FUNCTION public.rbk_koreksi_barang(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rbk_koreksi_barang(UUID, UUID) TO authenticated, service_role;


-- ---------------------------------------------------------------------
-- 6. Pemicu: outlet order lagi → permintaan RBK otomatis 'berhasil'
--    Dicocokkan per outlet (NIO dasar, jadi panel -1/-2 ikut) dan NB barang.
--    Semua kesalahan ditangkap: order TIDAK PERNAH gagal karena pemicu ini.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rbk_tandai_berhasil_dari_order()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_nio  TEXT;
  v_name TEXT;
BEGIN
  BEGIN
    SELECT split_part(o.nio::TEXT, '-', 1) INTO v_nio FROM outlets o WHERE o.id::TEXT = NEW.outlet_id::TEXT;
    IF v_nio IS NULL OR NEW.items IS NULL OR jsonb_typeof(NEW.items) <> 'array' THEN
      RETURN NEW;
    END IF;
    SELECT u.name INTO v_name FROM users u WHERE u.id::TEXT = NEW.marketing_id::TEXT;

    WITH nb_order AS (
      SELECT DISTINCT p.nomor_barang
      FROM jsonb_array_elements(NEW.items) it
      JOIN products p ON p.id::TEXT = it->>'product_id'
      WHERE coalesce(it->>'product_id', '') <> ''
    ), upd AS (
      UPDATE out_of_stock_requests r
      SET status = 'berhasil', status_updated_at = NOW(),
          status_updated_by = CASE WHEN NEW.marketing_id IS NULL THEN NULL ELSE NEW.marketing_id::TEXT::UUID END
      FROM nb_order n
      WHERE r.nomor_barang = n.nomor_barang
        AND r.outlet_nio = v_nio
        AND r.status IN ('menunggu', 'ditawarkan')
        AND r.created_at < NOW()
      RETURNING r.id
    )
    INSERT INTO out_of_stock_request_events (request_id, old_status, new_status, note, user_id, user_name)
    SELECT u.id, NULL, 'berhasil', 'Otomatis: outlet order barang ini (order ' || NEW.id::TEXT || ')',
           CASE WHEN NEW.marketing_id IS NULL THEN NULL ELSE NEW.marketing_id::TEXT::UUID END,
           coalesce(v_name, 'Sistem')
    FROM upd u;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'RBK: gagal menandai berhasil dari order %: %', NEW.id, SQLERRM;
  END;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.rbk_tandai_berhasil_dari_order() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_rbk_berhasil_on_order ON public.orders;
CREATE TRIGGER trg_rbk_berhasil_on_order
  AFTER INSERT ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.rbk_tandai_berhasil_dari_order();


NOTIFY pgrst, 'reload schema';

SELECT 'RBK Tahap 3b: fungsi halaman RBK & pemicu berhasil-order berhasil dibuat' AS status;
