-- ====== BARANG PROMO (TP / FL / BF) ======
-- Jalankan sekali di Supabase SQL Editor. Aman dijalankan ulang.
--
-- 1. Kolom products.flash_sale  : tanda FL (Flash Sale), diisi dari kolom "FL" di CSV Data Barang.
-- 2. promo_outlet(outlet, jenis): barang promo (TP / FL / BF) yang PERNAH dibeli outlet ini
--                                 dalam 6 bulan terakhir (bulan ini + 5 bulan sebelumnya),
--                                 harga aktif (HJR > 0) & stok ready.
-- 3. promo_barang(barang)       : outlet yang pernah membeli barang promo ini dalam 6 bulan terakhir.
--
-- Barang dicocokkan dengan historis penjualan Zahir (invoice_history) lewat NB,
-- atau lewat nama barang bila NB di historis kosong (sama dengan peta outlet Si Joni).
-- Hanya bisa dipanggil marketing & super admin (memakai rbk_cek_akses yang sudah ada).
-- Tidak mengubah fungsi/tabel lama selain menambah kolom flash_sale.

-- ---------- 1. Kolom FL ----------
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS flash_sale TEXT;

-- ---------- Bantuan: apakah barang termasuk jenis promo ini ----------
CREATE OR REPLACE FUNCTION public._promo_cocok(p_jenis TEXT, p_program TEXT, p_bf TEXT, p_fl TEXT)
RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE upper(p_jenis)
    WHEN 'TP' THEN upper(trim(coalesce(p_program, ''))) = 'TP'
    WHEN 'BF' THEN upper(trim(coalesce(p_bf, ''))) = 'BF'
    WHEN 'FL' THEN upper(trim(coalesce(p_fl, ''))) = 'FL'
    ELSE FALSE
  END
$$;

-- ---------- 2. Barang promo yang pernah dibeli satu outlet ----------
CREATE OR REPLACE FUNCTION public.promo_outlet(p_outlet_id UUID, p_jenis TEXT)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_jenis  TEXT := upper(trim(coalesce(p_jenis, '')));
  v_today  DATE := (now() AT TIME ZONE 'Asia/Jakarta')::DATE;
  v_mulai  DATE := (date_trunc('month', (now() AT TIME ZONE 'Asia/Jakarta')) - INTERVAL '5 months')::DATE;
  v_outlet RECORD;
  v_dasar  TEXT;
  v_hasil  JSONB;
BEGIN
  PERFORM public.rbk_cek_akses();

  IF v_jenis NOT IN ('TP', 'FL', 'BF') THEN
    RAISE EXCEPTION 'Jenis promo harus TP, FL, atau BF';
  END IF;

  SELECT o.id, o.name, o.nio, o.cluster, o.me INTO v_outlet FROM outlets o WHERE o.id = p_outlet_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Outlet tidak ditemukan';
  END IF;
  v_dasar := split_part(trim(coalesce(v_outlet.nio::TEXT, '')), '-', 1);
  IF v_dasar !~ '^\d+$' THEN
    RAISE EXCEPTION 'NIO outlet % tidak valid', coalesce(v_outlet.nio::TEXT, '(kosong)');
  END IF;

  WITH
  promo AS (
    SELECT p.id, p.nomor_barang, p.nama_barang, p.golongan_barang, p.program, p.satuan, p.isi_box,
           p.harga_jual_ragasi, p.stok
    FROM products p
    WHERE public._promo_cocok(v_jenis, p.program, p.barang_fokus, p.flash_sale)
      AND coalesce(p.harga_jual_ragasi, 0) > 0
      AND coalesce(p.stok, 0) > 0
  ),
  hist AS (
    SELECT h.nomor_barang, h.nama_barang, h.tgl, h.sat,
           coalesce(h.no_faktur::TEXT, 'TGL' || h.tgl::TEXT) AS faktur,
           coalesce(nullif(regexp_replace(h.qty::TEXT, '[^0-9.]', '', 'g'), '')::NUMERIC, 0) AS qty,
           coalesce(h.penjualan, 0) AS nilai
    FROM invoice_history h
    WHERE h.no_outlet = v_dasar::BIGINT   -- pakai indeks (no_outlet, tgl)
      AND h.tgl >= v_mulai AND h.tgl <= v_today
  ),
  cocok AS (
    SELECT pr.id, h.faktur, h.tgl, h.qty, h.sat, h.nilai
    FROM hist h
    JOIN promo pr ON (
      h.nomor_barang = pr.nomor_barang
      OR (nullif(trim(h.nomor_barang), '') IS NULL AND upper(trim(h.nama_barang)) = upper(trim(pr.nama_barang)))
    )
  ),
  agregat AS (
    SELECT id,
           count(DISTINCT faktur)              AS frekuensi,
           sum(qty)                            AS qty,
           mode() WITHIN GROUP (ORDER BY sat)  AS sat,
           sum(nilai)                          AS nilai,
           max(tgl)                            AS terakhir
    FROM cocok
    GROUP BY id
  )
  SELECT jsonb_build_object(
    'jenis', v_jenis,
    'outlet', jsonb_build_object('id', v_outlet.id, 'nama', v_outlet.name, 'nio', v_outlet.nio,
                                 'cluster', v_outlet.cluster, 'me', v_outlet.me),
    'periode', jsonb_build_object('mulai', v_mulai, 'akhir', v_today,
                                  'faktur_zahir_terakhir', (SELECT max(tgl) FROM invoice_history)),
    'jumlah_promo', (SELECT count(*) FROM promo),
    'barang', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', pr.id, 'nomor_barang', pr.nomor_barang, 'nama_barang', pr.nama_barang,
               'golongan_barang', pr.golongan_barang, 'program', pr.program, 'satuan', pr.satuan,
               'isi_box', pr.isi_box, 'harga_jual_ragasi', pr.harga_jual_ragasi, 'stok', pr.stok,
               'frekuensi', a.frekuensi, 'qty', a.qty, 'sat', a.sat, 'nilai', a.nilai, 'terakhir', a.terakhir
             ) ORDER BY a.frekuensi DESC, a.nilai DESC, pr.nama_barang)
      FROM agregat a JOIN promo pr ON pr.id = a.id
    ), '[]'::JSONB)
  ) INTO v_hasil;

  RETURN v_hasil;
END;
$$;

REVOKE ALL ON FUNCTION public.promo_outlet(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.promo_outlet(UUID, TEXT) TO authenticated, service_role;

-- ---------- 3. Outlet yang pernah membeli satu barang promo ----------
CREATE OR REPLACE FUNCTION public.promo_barang(p_product_id UUID)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_today DATE := (now() AT TIME ZONE 'Asia/Jakarta')::DATE;
  v_mulai DATE := (date_trunc('month', (now() AT TIME ZONE 'Asia/Jakarta')) - INTERVAL '5 months')::DATE;
  v_prod  RECORD;
  v_hasil JSONB;
BEGIN
  PERFORM public.rbk_cek_akses();

  SELECT p.id, p.nomor_barang, p.nama_barang INTO v_prod FROM products p WHERE p.id = p_product_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Barang tidak ditemukan';
  END IF;

  WITH
  hist AS (
    SELECT h.no_outlet, h.tgl, h.sat, h.outlet_name, h.me,
           coalesce(h.no_faktur::TEXT, 'TGL' || h.tgl::TEXT) AS faktur,
           coalesce(nullif(regexp_replace(h.qty::TEXT, '[^0-9.]', '', 'g'), '')::NUMERIC, 0) AS qty,
           coalesce(h.penjualan, 0) AS nilai
    FROM invoice_history h
    WHERE h.tgl >= v_mulai AND h.tgl <= v_today
      AND h.no_outlet IS NOT NULL
      AND h.nomor_barang = v_prod.nomor_barang
    UNION ALL
    SELECT h.no_outlet, h.tgl, h.sat, h.outlet_name, h.me,
           coalesce(h.no_faktur::TEXT, 'TGL' || h.tgl::TEXT),
           coalesce(nullif(regexp_replace(h.qty::TEXT, '[^0-9.]', '', 'g'), '')::NUMERIC, 0),
           coalesce(h.penjualan, 0)
    FROM invoice_history h
    WHERE h.tgl >= v_mulai AND h.tgl <= v_today
      AND h.no_outlet IS NOT NULL
      AND nullif(trim(h.nomor_barang), '') IS NULL
      AND upper(trim(h.nama_barang)) = upper(trim(v_prod.nama_barang))
  ),
  per_outlet AS (
    SELECT no_outlet,
           count(DISTINCT faktur)              AS frekuensi,
           sum(qty)                            AS qty,
           mode() WITHIN GROUP (ORDER BY sat)  AS sat,
           sum(nilai)                          AS nilai,
           max(tgl)                            AS terakhir,
           max(outlet_name)                    AS nama_faktur,
           mode() WITHIN GROUP (ORDER BY me)   AS me_faktur
    FROM hist
    GROUP BY no_outlet
  ),
  lengkap AS (
    SELECT po.*, o.id AS outlet_id, o.name AS nama_outlet, o.me AS me_outlet, o.cluster
    FROM per_outlet po
    LEFT JOIN LATERAL (
      SELECT o.id, o.name, o.me, o.cluster
      FROM outlets o
      WHERE split_part(o.nio::TEXT, '-', 1) = po.no_outlet::TEXT
      ORDER BY (o.nio::TEXT = po.no_outlet::TEXT) DESC, coalesce(o.is_active, true) DESC, length(o.name)
      LIMIT 1
    ) o ON TRUE
  )
  SELECT jsonb_build_object(
    'barang', jsonb_build_object('id', v_prod.id, 'nomor_barang', v_prod.nomor_barang, 'nama_barang', v_prod.nama_barang),
    'periode', jsonb_build_object('mulai', v_mulai, 'akhir', v_today),
    'outlet', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'outlet_id', l.outlet_id, 'nio', l.no_outlet::TEXT,
               'nama', coalesce(l.nama_outlet, l.nama_faktur, 'NIO ' || l.no_outlet::TEXT),
               'me', coalesce(l.me_outlet, l.me_faktur), 'cluster', l.cluster,
               'frekuensi', l.frekuensi, 'qty', l.qty, 'sat', l.sat, 'nilai', l.nilai, 'terakhir', l.terakhir
             ) ORDER BY l.nilai DESC, l.frekuensi DESC)
      FROM (SELECT * FROM lengkap ORDER BY nilai DESC, frekuensi DESC LIMIT 300) l
    ), '[]'::JSONB)
  ) INTO v_hasil;

  RETURN v_hasil;
END;
$$;

REVOKE ALL ON FUNCTION public.promo_barang(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.promo_barang(UUID) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

SELECT 'Siap: kolom FL (flash_sale), promo_outlet, promo_barang' AS status;
