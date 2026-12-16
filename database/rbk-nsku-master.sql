-- =====================================================================
-- RBK: Daftar NSKU tetap (satu barang baru = satu NSKU)
-- =====================================================================
-- Sebelumnya NSKU hanya dikelompokkan dari tulisan nama di pesanan, sehingga
-- "biomag plus" dan "biomagplus" menjadi dua NSKU. File ini menambahkan:
--   1. nsku_master   : daftar NSKU tetap (mis. BIOMAG PLUS)
--   2. nsku_aliases  : tulisan dari pesanan → NSKU (sistem belajar)
--   3. kolom out_of_stock_requests.nsku_id
--   4. pemicu: setiap permintaan NSKU baru otomatis dihubungkan ke NSKU
--      lewat alias / nama yang sama, atau dibuatkan NSKU baru
--   5. pengelompokan otomatis data NSKU yang sudah ada (tidak ada yang hilang)
--   6. fungsi: daftar NSKU, buat NSKU, simpan alias, hubungkan NSKU ke NB
--   7. rbk_daftar diperbarui: ikut mengirim nsku_id & nama NSKU
-- Aman dijalankan ulang. Tidak menghapus data.
-- =====================================================================

-- ---------- 0. Normalisasi nama (sama dengan normNsku di aplikasi) ----------
CREATE OR REPLACE FUNCTION public.nsku_norm(p TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT trim(regexp_replace(lower(coalesce(p, '')), '[^a-z0-9]+', ' ', 'g'));
$$;

-- ---------- 1. Tabel ----------
CREATE TABLE IF NOT EXISTS public.nsku_master (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  nama            TEXT NOT NULL,
  nama_norm       TEXT NOT NULL UNIQUE,
  product_id      UUID REFERENCES public.products(id) ON DELETE SET NULL,
  nomor_barang    TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by      UUID,
  created_by_name TEXT
);

CREATE TABLE IF NOT EXISTS public.nsku_aliases (
  alias_norm      TEXT PRIMARY KEY,
  alias_text      TEXT,
  nsku_id         UUID NOT NULL REFERENCES public.nsku_master(id) ON DELETE CASCADE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by      UUID,
  created_by_name TEXT
);

ALTER TABLE public.out_of_stock_requests
  ADD COLUMN IF NOT EXISTS nsku_id UUID REFERENCES public.nsku_master(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_oosr_nsku_id ON public.out_of_stock_requests(nsku_id);

ALTER TABLE public.nsku_master  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nsku_aliases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.nsku_master  FROM anon, authenticated;
REVOKE ALL ON public.nsku_aliases FROM anon, authenticated;

-- ---------- 2. Cari / buat NSKU untuk sebuah tulisan ----------
CREATE OR REPLACE FUNCTION public.nsku_cari_atau_buat(p_nama TEXT, p_uid UUID DEFAULT NULL, p_uname TEXT DEFAULT NULL)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_norm TEXT := nsku_norm(p_nama);
  v_id   UUID;
BEGIN
  IF v_norm = '' THEN
    RETURN NULL;
  END IF;
  SELECT a.nsku_id INTO v_id FROM nsku_aliases a WHERE a.alias_norm = v_norm;
  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;
  SELECT m.id INTO v_id FROM nsku_master m WHERE m.nama_norm = v_norm;
  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;
  INSERT INTO nsku_master (nama, nama_norm, created_by, created_by_name)
  VALUES (upper(left(trim(regexp_replace(p_nama, '\s+', ' ', 'g')), 150)), v_norm, p_uid, p_uname)
  ON CONFLICT (nama_norm) DO UPDATE SET nama_norm = EXCLUDED.nama_norm
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.nsku_cari_atau_buat(TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated;

-- ---------- 3. Pemicu: permintaan NSKU otomatis dapat nsku_id ----------
CREATE OR REPLACE FUNCTION public.rbk_isi_nsku()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.match_status = 'nsku' AND NEW.nsku_id IS NULL THEN
    NEW.nsku_id := nsku_cari_atau_buat(NEW.input_name, NEW.marketing_id, NEW.marketing_name);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_rbk_isi_nsku ON public.out_of_stock_requests;
CREATE TRIGGER trg_rbk_isi_nsku
  BEFORE INSERT OR UPDATE OF match_status ON public.out_of_stock_requests
  FOR EACH ROW EXECUTE FUNCTION public.rbk_isi_nsku();

-- ---------- 4. Kelompokkan data NSKU yang sudah ada ----------
UPDATE public.out_of_stock_requests r
SET nsku_id = nsku_cari_atau_buat(r.input_name, r.marketing_id, r.marketing_name)
WHERE r.match_status = 'nsku' AND r.nsku_id IS NULL AND coalesce(r.input_name, '') <> '';

-- ---------- 5. Fungsi untuk aplikasi ----------
-- Daftar NSKU + berapa permintaan & outlet
CREATE OR REPLACE FUNCTION public.nsku_list()
RETURNS TABLE (id UUID, nama TEXT, nomor_barang TEXT, permintaan INT, outlet INT)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM rbk_cek_akses();
  RETURN QUERY
  SELECT m.id, m.nama, m.nomor_barang,
         count(r.id)::INT,
         count(DISTINCT coalesce(r.outlet_nio, r.outlet_name))::INT
  FROM nsku_master m
  LEFT JOIN out_of_stock_requests r ON r.nsku_id = m.id
  GROUP BY m.id
  ORDER BY m.nama;
END;
$$;
REVOKE ALL ON FUNCTION public.nsku_list() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.nsku_list() TO authenticated;

CREATE OR REPLACE FUNCTION public.nsku_alias_list()
RETURNS TABLE (alias_norm TEXT, nsku_id UUID)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM rbk_cek_akses();
  RETURN QUERY SELECT a.alias_norm, a.nsku_id FROM nsku_aliases a;
END;
$$;
REVOKE ALL ON FUNCTION public.nsku_alias_list() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.nsku_alias_list() TO authenticated;

-- Buat NSKU baru dengan nama rapi (atau kembalikan yang sudah ada dengan nama sama)
CREATE OR REPLACE FUNCTION public.nsku_buat(p_nama TEXT)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_norm TEXT := nsku_norm(p_nama);
  v_id   UUID;
BEGIN
  v_user := rbk_cek_akses();
  IF v_norm = '' OR length(p_nama) > 150 THEN
    RAISE EXCEPTION 'Nama NSKU tidak valid';
  END IF;
  SELECT m.id INTO v_id FROM nsku_master m WHERE m.nama_norm = v_norm;
  IF v_id IS NULL THEN
    INSERT INTO nsku_master (nama, nama_norm, created_by, created_by_name)
    VALUES (upper(trim(regexp_replace(p_nama, '\s+', ' ', 'g'))), v_norm, v_user.id, v_user.name)
    RETURNING id INTO v_id;
  END IF;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.nsku_buat(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.nsku_buat(TEXT) TO authenticated;

-- Ingat: tulisan dari pesanan → NSKU
CREATE OR REPLACE FUNCTION public.nsku_alias_simpan(p_alias_text TEXT, p_nsku_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_norm TEXT := nsku_norm(p_alias_text);
BEGIN
  v_user := rbk_cek_akses();
  IF v_norm = '' OR length(p_alias_text) > 300 THEN
    RAISE EXCEPTION 'Teks alias tidak valid';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM nsku_master WHERE id = p_nsku_id) THEN
    RAISE EXCEPTION 'NSKU tidak ditemukan';
  END IF;
  INSERT INTO nsku_aliases (alias_norm, alias_text, nsku_id, created_by, created_by_name)
  VALUES (v_norm, left(p_alias_text, 300), p_nsku_id, v_user.id, v_user.name)
  ON CONFLICT (alias_norm) DO UPDATE
    SET nsku_id = EXCLUDED.nsku_id, alias_text = EXCLUDED.alias_text,
        created_by = EXCLUDED.created_by, created_by_name = EXCLUDED.created_by_name, created_at = NOW();
END;
$$;
REVOKE ALL ON FUNCTION public.nsku_alias_simpan(TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.nsku_alias_simpan(TEXT, UUID) TO authenticated;

-- Pindahkan satu permintaan ke NSKU lain (koreksi pengelompokan)
CREATE OR REPLACE FUNCTION public.rbk_set_nsku(p_id UUID, p_nsku_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_req  RECORD;
  v_nama TEXT;
BEGIN
  v_user := rbk_cek_akses();
  SELECT r.id, r.status, r.input_name, r.product_id INTO v_req FROM out_of_stock_requests r WHERE r.id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Permintaan tidak ditemukan';
  END IF;
  SELECT m.nama INTO v_nama FROM nsku_master m WHERE m.id = p_nsku_id;
  IF v_nama IS NULL THEN
    RAISE EXCEPTION 'NSKU tidak ditemukan';
  END IF;
  UPDATE out_of_stock_requests
  SET nsku_id = p_nsku_id,
      match_status = CASE WHEN v_req.product_id IS NULL THEN 'nsku' ELSE match_status END,
      status_updated_at = NOW(), status_updated_by = v_user.id
  WHERE id = p_id;
  INSERT INTO out_of_stock_request_events (request_id, old_status, new_status, note, user_id, user_name)
  VALUES (p_id, v_req.status, v_req.status, 'Dikelompokkan ke NSKU: ' || v_nama, v_user.id, v_user.name);
  IF coalesce(v_req.input_name, '') <> '' THEN
    PERFORM nsku_alias_simpan(v_req.input_name, p_nsku_id);
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.rbk_set_nsku(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rbk_set_nsku(UUID, UUID) TO authenticated;

-- Barang NSKU sudah diadakan → hubungkan SEMUA permintaannya ke NB sekaligus
CREATE OR REPLACE FUNCTION public.nsku_hubungkan_barang(p_nsku_id UUID, p_product_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_nb   TEXT;
  v_r    RECORD;
  v_n    INT := 0;
BEGIN
  v_user := rbk_cek_akses();
  SELECT p.nomor_barang INTO v_nb FROM products p WHERE p.id = p_product_id;
  IF v_nb IS NULL THEN
    RAISE EXCEPTION 'Barang tidak ditemukan';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM nsku_master WHERE id = p_nsku_id) THEN
    RAISE EXCEPTION 'NSKU tidak ditemukan';
  END IF;

  UPDATE nsku_master SET product_id = p_product_id, nomor_barang = v_nb WHERE id = p_nsku_id;

  FOR v_r IN SELECT r.id FROM out_of_stock_requests r WHERE r.nsku_id = p_nsku_id AND r.product_id IS NULL
  LOOP
    PERFORM rbk_koreksi_barang(v_r.id, p_product_id);
    v_n := v_n + 1;
  END LOOP;

  RETURN jsonb_build_object('dihubungkan', v_n, 'nomor_barang', v_nb);
END;
$$;
REVOKE ALL ON FUNCTION public.nsku_hubungkan_barang(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.nsku_hubungkan_barang(UUID, UUID) TO authenticated;

-- ---------- 6. rbk_daftar: ikut mengirim nsku_id & nama NSKU ----------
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
  ketersediaan TEXT,
  nsku_id UUID,
  nsku_nama TEXT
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
         a.q::NUMERIC, a.ket::TEXT,
         b.nsku_id::UUID, n.nama::TEXT
  FROM base b
  LEFT JOIN alokasi a ON a.id = b.id
  LEFT JOIN nsku_master n ON n.id = b.nsku_id
  WHERE b.created_at >= v_dari AND b.created_at < v_sampai
  ORDER BY b.created_at DESC
  LIMIT 3000;
END;
$$;
REVOKE ALL ON FUNCTION public.rbk_daftar(DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rbk_daftar(DATE, DATE) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

SELECT 'RBK: daftar NSKU tetap aktif (' || (SELECT count(*) FROM public.nsku_master) || ' NSKU)' AS status;
