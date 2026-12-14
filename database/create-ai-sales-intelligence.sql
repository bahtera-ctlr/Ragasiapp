-- =====================================================================
-- AI SALES INTELLIGENCE — Langkah 3a
-- Jalankan SELURUH file ini sekali di Supabase SQL Editor.
--
-- Isi:
--   1. Tabel ai_activity_log   (log & kuota pemakaian AI)
--   2. Fungsi ai_cari_outlet    (cari outlet berdasarkan nama / NIO)
--   3. Fungsi ai_analisis_peluang_outlet (barang rutin dibeli, belum
--      dipesan bulan ini, stok tersedia)
--
-- Aman: hanya MEMBUAT objek baru. Tidak mengubah/menghapus data lama.
-- Kedua fungsi hanya bisa dipanggil oleh server (service_role),
-- bukan dari browser.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 0. Pastikan kolom nomor_barang (Langkah 1b) sudah ada
-- ---------------------------------------------------------------------
ALTER TABLE public.invoice_history ADD COLUMN IF NOT EXISTS nomor_barang TEXT;
CREATE INDEX IF NOT EXISTS idx_invoice_history_nomor_barang ON public.invoice_history(nomor_barang);
CREATE INDEX IF NOT EXISTS idx_invoice_history_no_outlet_tgl ON public.invoice_history(no_outlet, tgl);


-- ---------------------------------------------------------------------
-- 1. LOG AKTIVITAS AI
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ai_activity_log (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  user_email     TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  question       TEXT,
  outlet_nio     TEXT,
  tools          JSONB,
  model          TEXT,
  input_tokens   INTEGER NOT NULL DEFAULT 0,
  output_tokens  INTEGER NOT NULL DEFAULT 0,
  cost_usd       NUMERIC(12, 6) NOT NULL DEFAULT 0,
  status         TEXT NOT NULL DEFAULT 'ok',   -- ok | error | limited
  error          TEXT
);

CREATE INDEX IF NOT EXISTS idx_ai_activity_log_user_created
  ON public.ai_activity_log(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ai_activity_log_created
  ON public.ai_activity_log(created_at);

ALTER TABLE public.ai_activity_log ENABLE ROW LEVEL SECURITY;

-- Hanya super_admin yang boleh MEMBACA log dari aplikasi.
-- Tidak ada policy INSERT/UPDATE/DELETE: penulisan hanya oleh server (service_role).
DROP POLICY IF EXISTS ai_activity_log_super_admin_read ON public.ai_activity_log;
CREATE POLICY ai_activity_log_super_admin_read ON public.ai_activity_log
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.users u WHERE u.id = auth.uid() AND u.role = 'super_admin')
  );


-- ---------------------------------------------------------------------
-- 2. CARI OUTLET
-- Semua kata harus muncul di nama outlet (urutan bebas),
-- atau kata kunci cocok dengan awal NIO.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ai_cari_outlet(p_query TEXT, p_limit INT DEFAULT 10)
RETURNS TABLE (nio TEXT, nio_dasar TEXT, nama TEXT, me TEXT, cluster TEXT, kelompok TEXT)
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
  SELECT o.nio::TEXT,
         split_part(o.nio::TEXT, '-', 1) AS nio_dasar,
         o.name,
         o.me,
         o.cluster,
         o.kelompok
  FROM outlets o, q
  WHERE coalesce(o.is_active, true)
    AND length(q.teks) >= 2
    AND (
      o.nio::TEXT LIKE q.teks || '%'
      OR NOT EXISTS (
        SELECT 1 FROM kata WHERE lower(o.name) NOT LIKE '%' || kata.w || '%'
      )
    )
  ORDER BY
    (lower(o.name) = q.teks) DESC,
    (lower(o.name) LIKE q.teks || '%') DESC,
    length(o.name),
    o.name
  LIMIT LEAST(GREATEST(coalesce(p_limit, 10), 1), 25);
$$;


-- ---------------------------------------------------------------------
-- 3. ANALISIS PELUANG PENJUALAN OUTLET
--
-- p_nio  : NIO outlet (boleh dengan panel, mis. "16010001-2").
--          Analisis memakai NIO dasar (tanpa "-x") sehingga semua
--          panel satu apotek digabung — sama seperti data Zahir.
-- p_limit: jumlah rekomendasi yang dikembalikan (maks 50).
--
-- Aturan:
--   * Histori   = invoice_history 6 bulan penuh sebelum bulan ini (WIB).
--     (bulan_data_tersedia = jumlah bulan yang benar-benar ada datanya)
--   * Sudah dipesan bulan ini = invoice_history bulan ini
--     + pesanan CRM bulan ini yang invoice-nya draft/posted/released/paid.
--   * Stok      = products.stok > 0 (sudah dikurangi pesanan CRM oleh trigger).
--   * Barang dicocokkan lewat nomor_barang (NB); jika NB kosong, lewat nama.
--   * Estimasi potensi = rata-rata nilai Penjualan per faktur (histori nyata).
--   * Urutan: TOTAL NILAI pembelian di periode histori (terbesar dulu),
--     lalu jumlah bulan dibeli, lalu frekuensi faktur.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ai_analisis_peluang_outlet(p_nio TEXT, p_limit INT DEFAULT 20)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_today       DATE := (now() AT TIME ZONE 'Asia/Jakarta')::DATE;
  v_bulan_ini   DATE := date_trunc('month', (now() AT TIME ZONE 'Asia/Jakarta'))::DATE;
  v_mulai       DATE := (date_trunc('month', (now() AT TIME ZONE 'Asia/Jakarta')) - INTERVAL '6 months')::DATE;
  v_dasar       TEXT := split_part(trim(coalesce(p_nio, '')), '-', 1);
  v_dasar_num   BIGINT;
  v_limit       INT  := LEAST(GREATEST(coalesce(p_limit, 20), 1), 50);
  v_outlet      JSONB;
  v_result      JSONB;
  v_bln_data    INT;
BEGIN
  IF v_dasar !~ '^\d+$' THEN
    RETURN jsonb_build_object('error', 'NIO tidak valid: ' || coalesce(p_nio, '(kosong)'));
  END IF;
  v_dasar_num := v_dasar::BIGINT;

  -- Profil outlet (semua panel dengan NIO dasar yang sama)
  SELECT jsonb_build_object(
           'nio_dasar', v_dasar,
           'nama', (array_agg(o.name ORDER BY (o.nio::TEXT = v_dasar) DESC, length(o.name)))[1],
           'me', (array_agg(o.me ORDER BY (o.nio::TEXT = v_dasar) DESC))[1],
           'cluster', (array_agg(o.cluster ORDER BY (o.nio::TEXT = v_dasar) DESC))[1],
           'kelompok', (array_agg(o.kelompok ORDER BY (o.nio::TEXT = v_dasar) DESC))[1],
           'panel', jsonb_agg(jsonb_build_object('nio', o.nio, 'nama', o.name) ORDER BY o.nio)
         )
  INTO v_outlet
  FROM outlets o
  WHERE split_part(o.nio::TEXT, '-', 1) = v_dasar
    AND coalesce(o.is_active, true);

  IF v_outlet IS NULL OR v_outlet->>'nama' IS NULL THEN
    RETURN jsonb_build_object('error', 'Outlet dengan NIO ' || v_dasar || ' tidak ditemukan');
  END IF;

  -- Berapa bulan data histori yang benar-benar tersedia di periode ini (maks 6)
  SELECT count(DISTINCT date_trunc('month', h.tgl))::INT INTO v_bln_data
  FROM invoice_history h
  WHERE h.tgl >= v_mulai AND h.tgl < v_bulan_ini;

  WITH
  -- Baris histori 6 bulan terakhir (sebelum bulan ini)
  hist AS (
    SELECT
      nullif(trim(h.nomor_barang), '')                     AS nb,
      upper(trim(h.nama_barang))                           AS nama_up,
      h.nama_barang,
      coalesce(h.no_faktur::TEXT, 'TGL' || h.tgl::TEXT)    AS faktur,
      h.tgl,
      h.sat,
      CASE
        WHEN replace(replace(regexp_replace(coalesce(h.qty, ''), '[^0-9,.-]', '', 'g'), '.', ''), ',', '.') ~ '^-?\d+(\.\d+)?$'
        THEN replace(replace(regexp_replace(h.qty, '[^0-9,.-]', '', 'g'), '.', ''), ',', '.')::NUMERIC
      END                                                  AS qty_num,
      coalesce(h.penjualan, 0)                             AS nilai
    FROM invoice_history h
    WHERE h.no_outlet = v_dasar_num
      AND h.tgl >= v_mulai
      AND h.tgl <  v_bulan_ini
  ),
  hist_key AS (
    SELECT *, coalesce(nb, 'NAMA:' || nama_up) AS kunci FROM hist
  ),
  -- Satu baris per barang per faktur (barang sama bisa muncul 2x di 1 faktur)
  per_faktur AS (
    SELECT kunci,
           max(nb)            AS nb,
           max(nama_barang)   AS nama_barang,
           max(nama_up)       AS nama_up,
           faktur,
           min(tgl)           AS tgl,
           sum(qty_num)       AS qty,
           sum(nilai)         AS nilai,
           max(sat)           AS sat
    FROM hist_key
    GROUP BY kunci, faktur
  ),
  agg AS (
    SELECT kunci,
           max(nb)                                        AS nb,
           max(nama_barang)                               AS nama_barang,
           max(nama_up)                                   AS nama_up,
           count(*)                                       AS frekuensi,
           count(DISTINCT date_trunc('month', tgl))       AS bulan_aktif,
           max(tgl)                                       AS terakhir,
           round(avg(qty), 1)                             AS rata_qty,
           mode() WITHIN GROUP (ORDER BY sat)             AS satuan,
           round(avg(nilai))                              AS rata_nilai,
           sum(nilai)                                     AS total_nilai
    FROM per_faktur
    GROUP BY kunci
  ),
  -- Barang yang SUDAH dipesan bulan ini
  sudah AS (
    -- a) Faktur Zahir bulan ini
    SELECT nullif(trim(h.nomor_barang), '') AS nb, upper(trim(h.nama_barang)) AS nama_up
    FROM invoice_history h
    WHERE h.no_outlet = v_dasar_num
      AND h.tgl >= v_bulan_ini
    UNION
    -- b) Pesanan CRM bulan ini (invoice belum ditolak/dibatalkan)
    SELECT coalesce(p1.nomor_barang, p2.nomor_barang) AS nb,
           upper(trim(item->>'product_name'))         AS nama_up
    FROM orders o
    JOIN invoices inv
      ON inv.order_id = o.id
     AND inv.status IN ('draft', 'posted', 'released', 'paid')
    CROSS JOIN LATERAL jsonb_array_elements(o.items) AS item
    LEFT JOIN products p1
      ON p1.id = CASE WHEN (item->>'product_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                      THEN (item->>'product_id')::UUID END
    LEFT JOIN LATERAL (
      SELECT p.nomor_barang FROM products p
      WHERE upper(trim(p.nama_barang)) = upper(trim(item->>'product_name'))
      LIMIT 1
    ) p2 ON p1.id IS NULL
    WHERE (o.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Jakarta')::DATE >= v_bulan_ini
      AND (
        o.outlet_id IN (SELECT o2.id::TEXT FROM outlets o2 WHERE split_part(o2.nio::TEXT, '-', 1) = v_dasar)
        OR split_part(o.outlet_id, '-', 1) = v_dasar
      )
  ),
  -- Gabungkan histori dengan stok terbaru
  kandidat AS (
    SELECT a.*,
           pr.nomor_barang       AS nb_produk,
           pr.nama_barang        AS nama_produk,
           pr.stok,
           pr.harga_jual_ragasi,
           pr.satuan             AS satuan_produk,
           EXISTS (
             SELECT 1 FROM sudah s
             WHERE (s.nb IS NOT NULL AND s.nb = coalesce(a.nb, pr.nomor_barang))
                OR s.nama_up = a.nama_up
                OR (pr.nama_barang IS NOT NULL AND s.nama_up = upper(trim(pr.nama_barang)))
           ) AS sudah_dipesan
    FROM agg a
    LEFT JOIN LATERAL (
      SELECT p.nomor_barang, p.nama_barang, p.stok, p.harga_jual_ragasi, p.satuan
      FROM products p
      WHERE (a.nb IS NOT NULL AND p.nomor_barang = a.nb)
         OR (a.nb IS NULL AND upper(trim(p.nama_barang)) = a.nama_up)
      LIMIT 1
    ) pr ON true
  ),
  rekom AS (
    SELECT k.*,
           row_number() OVER (ORDER BY k.total_nilai DESC, k.bulan_aktif DESC, k.frekuensi DESC, k.nama_barang) AS no
    FROM kandidat k
    WHERE NOT k.sudah_dipesan
      AND coalesce(k.stok, 0) > 0
  )
  SELECT jsonb_build_object(
    'outlet', v_outlet,
    'periode', jsonb_build_object(
      'histori_mulai', v_mulai,
      'histori_akhir', (v_bulan_ini - 1),
      'bulan_berjalan', to_char(v_bulan_ini, 'YYYY-MM'),
      'bulan_data_tersedia', v_bln_data,
      'hari_ini', v_today
    ),
    'data_terakhir', jsonb_build_object(
      'faktur_zahir_terakhir', (SELECT max(tgl) FROM invoice_history),
      'stok_diperbarui', (SELECT max(coalesce(updated_at, created_at)) FROM products)
    ),
    'ringkasan', jsonb_build_object(
      'barang_pernah_dibeli', (SELECT count(*) FROM agg),
      'sudah_dipesan_bulan_ini', (SELECT count(*) FROM kandidat WHERE sudah_dipesan),
      'kandidat_stok_tersedia', (SELECT count(*) FROM rekom),
      'stok_kosong', (SELECT count(*) FROM kandidat WHERE NOT sudah_dipesan AND nb_produk IS NOT NULL AND coalesce(stok, 0) <= 0),
      'tidak_ada_di_katalog', (SELECT count(*) FROM kandidat WHERE NOT sudah_dipesan AND nb_produk IS NULL),
      'ditampilkan', (SELECT count(*) FROM rekom WHERE no <= v_limit)
    ),
    'rekomendasi', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'no', r.no,
               'nomor_barang', coalesce(r.nb, r.nb_produk),
               'nama_barang', coalesce(r.nama_produk, r.nama_barang),
               'frekuensi', r.frekuensi,
               'bulan_aktif', r.bulan_aktif,
               'terakhir_dibeli', r.terakhir,
               'rata_qty', r.rata_qty,
               'satuan', r.satuan,
               'harga_jual', r.harga_jual_ragasi,
               'satuan_harga', r.satuan_produk,
               'stok', r.stok,
               'estimasi_potensi', r.rata_nilai,
               'total_nilai', r.total_nilai,
               'alasan', format('Total pembelian Rp %s; dibeli di %s dari %s bulan data histori (%s faktur), terakhir %s; belum dipesan bulan ini.',
                                replace(to_char(round(r.total_nilai), 'FM999,999,999,990'), ',', '.'),
                                r.bulan_aktif, v_bln_data, r.frekuensi, to_char(r.terakhir, 'DD/MM/YYYY'))
             ) ORDER BY r.no)
      FROM rekom r
      WHERE r.no <= v_limit
    ), '[]'::JSONB),
    'contoh_stok_kosong', coalesce((
      SELECT jsonb_agg(x.nama ORDER BY x.total_nilai DESC)
      FROM (
        SELECT coalesce(k.nama_produk, k.nama_barang) AS nama, k.total_nilai
        FROM kandidat k
        WHERE NOT k.sudah_dipesan AND k.nb_produk IS NOT NULL AND coalesce(k.stok, 0) <= 0
        ORDER BY k.total_nilai DESC
        LIMIT 5
      ) x
    ), '[]'::JSONB)
  )
  INTO v_result;

  RETURN v_result;
END;
$$;


-- ---------------------------------------------------------------------
-- 4. HAK AKSES: hanya server (service_role) yang boleh memanggil
-- ---------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.ai_cari_outlet(TEXT, INT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_analisis_peluang_outlet(TEXT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_cari_outlet(TEXT, INT) TO service_role;
GRANT EXECUTE ON FUNCTION public.ai_analisis_peluang_outlet(TEXT, INT) TO service_role;

SELECT 'AI Sales Intelligence: tabel log & 2 fungsi berhasil dibuat' AS status;
