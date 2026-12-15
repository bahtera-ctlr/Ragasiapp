-- =====================================================================
-- SI JONI: PERENCANAAN PENAWARAN BARANG
-- Jalankan SELURUH file ini sekali di Supabase SQL Editor.
--
-- Isi:
--   1. Fungsi ai_cari_barang            (cari barang berdasarkan nama / NB)
--   2. Fungsi ai_outlet_terbanyak_barang (25 outlet dengan nilai pembelian
--      terbesar untuk satu barang ATAU satu komposisi)
--
-- Aman: hanya MEMBUAT fungsi baru (read-only). Tidak mengubah/menghapus data.
-- Hanya bisa dipanggil oleh server (service_role), bukan dari browser.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. CARI BARANG
-- Semua kata harus muncul di nama barang (urutan bebas), atau kata kunci
-- sama dengan NB. Barang ED (mendekati kedaluwarsa) diletakkan di bawah.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ai_cari_barang(p_query TEXT, p_limit INT DEFAULT 8)
RETURNS TABLE (nomor_barang TEXT, nama_barang TEXT, komposisi TEXT, nomor_terapi TEXT,
               principal TEXT, stok NUMERIC, harga_jual NUMERIC, satuan TEXT)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  WITH q AS (
    SELECT lower(trim(coalesce(p_query, ''))) AS teks
  ),
  kata AS (
    SELECT w FROM q, unnest(regexp_split_to_array((SELECT teks FROM q), '[\s,]+')) AS w
    WHERE w <> ''
  )
  SELECT p.nomor_barang::TEXT,
         p.nama_barang::TEXT,
         p.komposisi::TEXT,
         p.nomor_terapi::TEXT,
         p.principle::TEXT,
         p.stok::NUMERIC,
         p.harga_jual_ragasi::NUMERIC,
         p.satuan::TEXT
  FROM products p, q
  WHERE length(q.teks) >= 2
    AND (
      p.nomor_barang::TEXT = q.teks
      OR NOT EXISTS (
        SELECT 1 FROM kata WHERE lower(p.nama_barang) NOT LIKE '%' || kata.w || '%'
      )
    )
  ORDER BY
    (p.nomor_barang::TEXT = q.teks) DESC,
    (upper(p.nama_barang) ~ '^ED\d') ASC,
    (lower(p.nama_barang) LIKE q.teks || '%') DESC,
    (coalesce(p.harga_jual_ragasi, 0) > 0) DESC,
    length(p.nama_barang),
    p.nama_barang
  LIMIT LEAST(GREATEST(coalesce(p_limit, 8), 1), 15);
$$;


-- ---------------------------------------------------------------------
-- 2. OUTLET TERBANYAK UNTUK SATU BARANG / KOMPOSISI
--
-- p_nb   : NB barang yang ingin ditawarkan (dari ai_cari_barang).
-- p_mode : 'komposisi' = semua merek dengan komposisi yang sama
--                        (merek + generik digabung: akhiran "(GEN)" diabaikan;
--                         Forte / Pot tetap terpisah karena teksnya berbeda)
--          'barang'    = hanya barang itu sendiri (NB yang sama).
-- p_limit: jumlah outlet (default 25, maks 50).
--
-- Periode: 6 bulan terakhir TERMASUK bulan berjalan
--          (awal bulan, 5 bulan lalu s.d. hari ini, WIB).
-- Outlet : panel (NIO -1, -2, ...) digabung ke NIO dasar, sama seperti data Zahir.
-- Urutan : total nilai Penjualan terbesar.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ai_outlet_terbanyak_barang(p_nb TEXT, p_mode TEXT DEFAULT 'komposisi', p_limit INT DEFAULT 25)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_today     DATE := (now() AT TIME ZONE 'Asia/Jakarta')::DATE;
  v_mulai     DATE := (date_trunc('month', (now() AT TIME ZONE 'Asia/Jakarta')) - INTERVAL '5 months')::DATE;
  v_mode      TEXT := lower(trim(coalesce(p_mode, 'komposisi')));
  v_limit     INT  := LEAST(GREATEST(coalesce(p_limit, 25), 1), 50);
  v_nb        TEXT := trim(coalesce(p_nb, ''));
  v_prod      RECORD;
  v_komp_key  TEXT;
  v_result    JSONB;
BEGIN
  IF v_mode NOT IN ('komposisi', 'barang') THEN
    RETURN jsonb_build_object('error', 'Mode harus komposisi atau barang');
  END IF;

  SELECT p.nomor_barang, p.nama_barang, p.komposisi, p.nomor_terapi, p.stok,
         p.harga_jual_ragasi, p.satuan
  INTO v_prod
  FROM products p
  WHERE p.nomor_barang = v_nb
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Barang dengan NB ' || v_nb || ' tidak ditemukan di data barang');
  END IF;

  -- Kunci komposisi: huruf kecil, tanpa akhiran "(GEN)", spasi dirapikan
  v_komp_key := nullif(lower(regexp_replace(regexp_replace(trim(coalesce(v_prod.komposisi, '')),
                  '\s*\(\s*gen\s*\)\s*$', '', 'i'), '\s+', ' ', 'g')), '');

  IF v_mode = 'komposisi' AND v_komp_key IS NULL THEN
    RETURN jsonb_build_object('error', 'Komposisi barang ' || v_prod.nama_barang || ' kosong di data barang, tidak bisa dicari per komposisi');
  END IF;

  WITH
  hist AS (
    SELECT h.no_outlet,
           coalesce(h.no_faktur::TEXT, 'TGL' || h.tgl::TEXT) AS faktur,
           h.tgl,
           nullif(trim(h.nomor_barang), '')                    AS nb,
           h.nama_barang,
           h.komposisi,
           h.outlet_name,
           h.me,
           coalesce(h.penjualan, 0)                            AS nilai
    FROM invoice_history h
    WHERE h.tgl >= v_mulai
      AND h.tgl <= v_today
      AND h.no_outlet IS NOT NULL
      AND (
        (v_mode = 'barang' AND (
            h.nomor_barang = v_prod.nomor_barang
            OR (nullif(trim(h.nomor_barang), '') IS NULL AND upper(trim(h.nama_barang)) = upper(trim(v_prod.nama_barang)))
        ))
        OR
        (v_mode = 'komposisi' AND
            lower(regexp_replace(regexp_replace(trim(coalesce(h.komposisi, '')),
              '\s*\(\s*gen\s*\)\s*$', '', 'i'), '\s+', ' ', 'g')) = v_komp_key)
      )
  ),
  per_outlet AS (
    SELECT no_outlet,
           sum(nilai)                                AS total_nilai,
           count(DISTINCT faktur)                    AS frekuensi,
           max(tgl)                                  AS terakhir,
           max(outlet_name)                          AS nama_faktur,
           mode() WITHIN GROUP (ORDER BY me)         AS me_faktur,
           sum(nilai) FILTER (WHERE nb = v_prod.nomor_barang
                               OR (nb IS NULL AND upper(trim(nama_barang)) = upper(trim(v_prod.nama_barang))))
                                                     AS nilai_barang_ini
    FROM hist
    GROUP BY no_outlet
  ),
  merek AS (
    SELECT DISTINCT ON (no_outlet) no_outlet, nama_barang AS merek_teratas, sum_nilai AS nilai_merek
    FROM (
      SELECT no_outlet, max(nama_barang) AS nama_barang, coalesce(nb, upper(trim(nama_barang))) AS kunci,
             sum(nilai) AS sum_nilai
      FROM hist
      GROUP BY no_outlet, coalesce(nb, upper(trim(nama_barang)))
    ) x
    ORDER BY no_outlet, sum_nilai DESC
  ),
  ranked AS (
    SELECT po.*, m.merek_teratas,
           row_number() OVER (ORDER BY po.total_nilai DESC, po.frekuensi DESC, po.no_outlet) AS no
    FROM per_outlet po
    LEFT JOIN merek m ON m.no_outlet = po.no_outlet
    WHERE po.total_nilai > 0
  ),
  top AS (
    SELECT r.*,
           o.name    AS nama_outlet,
           o.me      AS me_outlet,
           o.cluster AS cluster_outlet
    FROM ranked r
    LEFT JOIN LATERAL (
      SELECT o.name, o.me, o.cluster
      FROM outlets o
      WHERE split_part(o.nio::TEXT, '-', 1) = r.no_outlet::TEXT
      ORDER BY (o.nio::TEXT = r.no_outlet::TEXT) DESC, coalesce(o.is_active, true) DESC, length(o.name)
      LIMIT 1
    ) o ON TRUE
    WHERE r.no <= v_limit
  )
  SELECT jsonb_build_object(
    'mode', v_mode,
    'barang', jsonb_build_object(
      'nomor_barang', v_prod.nomor_barang,
      'nama_barang', v_prod.nama_barang,
      'komposisi', v_prod.komposisi,
      'nomor_terapi', v_prod.nomor_terapi,
      'stok', v_prod.stok,
      'harga_jual', v_prod.harga_jual_ragasi,
      'satuan', v_prod.satuan
    ),
    'periode', jsonb_build_object(
      'mulai', v_mulai,
      'akhir', v_today,
      'faktur_zahir_terakhir', (SELECT max(tgl) FROM invoice_history)
    ),
    'variasi_komposisi', CASE WHEN v_mode = 'komposisi' THEN coalesce(
      (SELECT jsonb_agg(DISTINCT komposisi) FROM hist WHERE komposisi IS NOT NULL), '[]'::JSONB) END,
    'ringkasan', jsonb_build_object(
      'jumlah_outlet_pembeli', (SELECT count(*) FROM ranked),
      'total_nilai_semua_outlet', coalesce((SELECT sum(total_nilai) FROM ranked), 0),
      'ditampilkan', (SELECT count(*) FROM top),
      'total_nilai_ditampilkan', coalesce((SELECT sum(total_nilai) FROM top), 0),
      'belum_pernah_beli_barang_ini', CASE WHEN v_mode = 'komposisi'
        THEN (SELECT count(*) FROM top WHERE coalesce(nilai_barang_ini, 0) = 0) END
    ),
    'outlet', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'no', t.no,
               'nio_dasar', t.no_outlet::TEXT,
               'nama', coalesce(t.nama_outlet, t.nama_faktur, 'NIO ' || t.no_outlet::TEXT),
               'me', coalesce(t.me_outlet, t.me_faktur),
               'cluster', t.cluster_outlet,
               'total_nilai', t.total_nilai,
               'frekuensi', t.frekuensi,
               'terakhir_dibeli', t.terakhir,
               'merek_teratas', CASE WHEN v_mode = 'komposisi' THEN t.merek_teratas END,
               'nilai_barang_ini', coalesce(t.nilai_barang_ini, 0)
             ) ORDER BY t.no)
      FROM top t
    ), '[]'::JSONB)
  )
  INTO v_result;

  RETURN v_result;
END;
$$;


-- ---------------------------------------------------------------------
-- 3. HAK AKSES: hanya server (service_role) yang boleh memanggil
-- ---------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.ai_cari_barang(TEXT, INT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_outlet_terbanyak_barang(TEXT, TEXT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_cari_barang(TEXT, INT) TO service_role;
GRANT EXECUTE ON FUNCTION public.ai_outlet_terbanyak_barang(TEXT, TEXT, INT) TO service_role;

NOTIFY pgrst, 'reload schema';

SELECT 'Si Joni: fungsi ai_cari_barang & ai_outlet_terbanyak_barang berhasil dibuat' AS status;
