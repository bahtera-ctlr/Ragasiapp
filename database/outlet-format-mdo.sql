-- =====================================================================
-- Data Outlet format MDO (Super Admin & Keuangan → Data Outlet)
-- =====================================================================
-- Format file baru (pemisah titik koma):
--   Kecamatan;No Outlet;Nama Outlet;ME;Status;RY;Cluster;Kelompok;Target;
--   LIMIT;TOP;HC;Data Kurang;SALDO;MAX.U;MAX.D;LM
--
-- 1. Menambah kolom baru di tabel outlets (data lama tidak berubah):
--      kecamatan, status (ON/OFF), rayon, target, hc, data_kurang,
--      top_label (TOP apa adanya: 21 / COD / CBD / G1/28), max_u, list_merah
--    MAX.D disimpan di kolom lama "due" (dipakai Sales Order).
-- 2. Mengganti fungsi upload refresh_outlets_data:
--      - Outlet dengan NIO sama diperbarui (ID tetap), NIO baru ditambahkan.
--      - Status ON/OFF disimpan di kolom status. Outlet OFF TETAP ada
--        (is_active = true) dan tetap bisa dipilih di Sales Order.
--      - Outlet panel (NIO induk + "-angka", mis. 16010001-1) ikut outlet
--        induknya: status, ME, cluster, kelompok, rayon, kecamatan, limit,
--        TOP, HC, saldo. Nama panel tidak diubah.
--      - Outlet yang tidak ada di file (dan bukan panel dari outlet di file)
--        dinonaktifkan (is_active = false), TIDAK dihapus.
--      - Hanya super_admin dan admin_keuangan. Kalau ada error, tidak ada yang berubah.
--
-- Aman dijalankan ulang. Tidak mengubah data saat file ini dijalankan.
-- =====================================================================

BEGIN;

ALTER TABLE public.outlets ADD COLUMN IF NOT EXISTS kecamatan   TEXT;
ALTER TABLE public.outlets ADD COLUMN IF NOT EXISTS status      TEXT;
ALTER TABLE public.outlets ADD COLUMN IF NOT EXISTS rayon       TEXT;
ALTER TABLE public.outlets ADD COLUMN IF NOT EXISTS target      NUMERIC(15,2);
ALTER TABLE public.outlets ADD COLUMN IF NOT EXISTS hc          TEXT;
ALTER TABLE public.outlets ADD COLUMN IF NOT EXISTS data_kurang TEXT;
ALTER TABLE public.outlets ADD COLUMN IF NOT EXISTS top_label   TEXT;
ALTER TABLE public.outlets ADD COLUMN IF NOT EXISTS max_u       INTEGER;
ALTER TABLE public.outlets ADD COLUMN IF NOT EXISTS list_merah  NUMERIC(15,2);

DROP FUNCTION IF EXISTS public.refresh_outlets_data(jsonb);

CREATE FUNCTION public.refresh_outlets_data(p_outlets_data jsonb)
RETURNS TABLE(success BOOLEAN, message TEXT, count_inserted INT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT;
  v_total INT := 0;
  v_on INT := 0;
  v_off INT := 0;
  v_baru INT := 0;
  v_update INT := 0;
  v_panel INT := 0;
  v_nonaktif INT := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN QUERY SELECT FALSE, 'Belum login'::TEXT, 0;
    RETURN;
  END IF;

  SELECT u.role INTO v_role FROM users u WHERE u.id = auth.uid();
  IF v_role IS NULL OR v_role NOT IN ('super_admin', 'admin_keuangan') THEN
    RETURN QUERY SELECT FALSE, 'Hanya Super Admin dan Admin Keuangan yang boleh upload data outlet'::TEXT, 0;
    RETURN;
  END IF;

  IF p_outlets_data IS NULL OR jsonb_typeof(p_outlets_data) <> 'array'
     OR jsonb_array_length(p_outlets_data) = 0 THEN
    RETURN QUERY SELECT FALSE, 'File tidak berisi data outlet'::TEXT, 0;
    RETURN;
  END IF;

  -- Data dari file, NIO dirapikan, NIO ganda diambil yang pertama
  CREATE TEMP TABLE _outlet_baru ON COMMIT DROP AS
  SELECT DISTINCT ON (upper(nio)) *
  FROM (
    SELECT
      ord,
      NULLIF(trim(item->>'nio'), '') AS nio,
      NULLIF(trim(item->>'name'), '') AS name,
      NULLIF(trim(item->>'me'), '') AS me,
      NULLIF(trim(item->>'cluster'), '') AS cluster,
      NULLIF(trim(item->>'kelompok'), '') AS kelompok,
      CASE WHEN (item->>'limit_rupiah') ~ '^-?[0-9]+(\.[0-9]+)?$'
           THEN (item->>'limit_rupiah')::NUMERIC(15,2) END AS limit_rupiah,
      CASE WHEN (item->>'top_hari') ~ '^[0-9]+$'
           THEN (item->>'top_hari')::INTEGER END AS top_hari,
      CASE WHEN (item->>'due') ~ '^-?[0-9]+$'
           THEN (item->>'due')::INTEGER END AS due,
      CASE WHEN (item->>'current_saldo') ~ '^-?[0-9]+(\.[0-9]+)?$'
           THEN (item->>'current_saldo')::NUMERIC(15,2) END AS current_saldo,
      NULLIF(trim(item->>'kecamatan'), '') AS kecamatan,
      CASE upper(trim(coalesce(item->>'status', '')))
           WHEN 'ON' THEN 'ON' WHEN 'OFF' THEN 'OFF' END AS status,
      NULLIF(trim(item->>'rayon'), '') AS rayon,
      CASE WHEN (item->>'target') ~ '^-?[0-9]+(\.[0-9]+)?$'
           THEN (item->>'target')::NUMERIC(15,2) END AS target,
      NULLIF(upper(trim(item->>'hc')), '') AS hc,
      NULLIF(trim(item->>'data_kurang'), '') AS data_kurang,
      NULLIF(trim(item->>'top_label'), '') AS top_label,
      CASE WHEN (item->>'max_u') ~ '^-?[0-9]+$'
           THEN (item->>'max_u')::INTEGER END AS max_u,
      CASE WHEN (item->>'list_merah') ~ '^-?[0-9]+(\.[0-9]+)?$'
           THEN (item->>'list_merah')::NUMERIC(15,2) END AS list_merah
    FROM jsonb_array_elements(p_outlets_data) WITH ORDINALITY AS t(item, ord)
  ) s
  WHERE nio IS NOT NULL
  ORDER BY upper(nio), ord;

  SELECT count(*),
         count(*) FILTER (WHERE status = 'ON'),
         count(*) FILTER (WHERE status = 'OFF')
    INTO v_total, v_on, v_off
  FROM _outlet_baru;
  IF v_total = 0 THEN
    RETURN QUERY SELECT FALSE, 'Tidak ada baris dengan NIO di file'::TEXT, 0;
    RETURN;
  END IF;

  -- Satu baris outlet lama per NIO (utamakan yang aktif & terbaru)
  CREATE TEMP TABLE _outlet_lama ON COMMIT DROP AS
  SELECT DISTINCT ON (upper(o.nio)) o.id, upper(o.nio) AS nio_key
  FROM outlets o
  WHERE o.nio IS NOT NULL
  ORDER BY upper(o.nio), o.is_active DESC NULLS LAST, o.created_at DESC NULLS LAST;

  -- 1. Perbarui outlet yang sudah ada (ID tetap).
  --    Kolom format MDO hanya ditimpa bila file memuatnya (file format lama
  --    tanpa kolom Status/RY/HC tidak menghapus isinya).
  UPDATE outlets o SET
    nio = b.nio,
    name = b.name,
    me = b.me,
    cluster = b.cluster,
    kelompok = b.kelompok,
    limit_rupiah = b.limit_rupiah,
    top_hari = b.top_hari,
    due = b.due,
    current_saldo = b.current_saldo,
    kecamatan   = COALESCE(b.kecamatan, o.kecamatan),
    status      = COALESCE(b.status, o.status),
    rayon       = COALESCE(b.rayon, o.rayon),
    target      = CASE WHEN b.status IS NOT NULL THEN b.target ELSE o.target END,
    hc          = CASE WHEN b.status IS NOT NULL THEN b.hc ELSE o.hc END,
    data_kurang = CASE WHEN b.status IS NOT NULL THEN b.data_kurang ELSE o.data_kurang END,
    top_label   = COALESCE(b.top_label, o.top_label),
    max_u       = CASE WHEN b.status IS NOT NULL THEN b.max_u ELSE o.max_u END,
    list_merah  = CASE WHEN b.status IS NOT NULL THEN b.list_merah ELSE o.list_merah END,
    is_active = true,
    updated_at = NOW()
  FROM _outlet_baru b
  JOIN _outlet_lama l ON l.nio_key = upper(b.nio)
  WHERE o.id = l.id;
  GET DIAGNOSTICS v_update = ROW_COUNT;

  -- 2. Tambahkan NIO baru
  INSERT INTO outlets (nio, name, me, cluster, kelompok, limit_rupiah, top_hari, due, current_saldo,
                       kecamatan, status, rayon, target, hc, data_kurang, top_label, max_u, list_merah,
                       is_active, updated_at)
  SELECT b.nio, b.name, b.me, b.cluster, b.kelompok, b.limit_rupiah, b.top_hari, b.due, b.current_saldo,
         b.kecamatan, b.status, b.rayon, b.target, b.hc, b.data_kurang, b.top_label, b.max_u, b.list_merah,
         true, NOW()
  FROM _outlet_baru b
  WHERE NOT EXISTS (SELECT 1 FROM _outlet_lama l WHERE l.nio_key = upper(b.nio));
  GET DIAGNOSTICS v_baru = ROW_COUNT;

  -- 3. Outlet panel (NIO induk + "-angka") ikut outlet induknya di file
  UPDATE outlets o SET
    me = b.me,
    cluster = b.cluster,
    kelompok = b.kelompok,
    limit_rupiah = b.limit_rupiah,
    top_hari = b.top_hari,
    due = b.due,
    current_saldo = b.current_saldo,
    kecamatan   = COALESCE(b.kecamatan, o.kecamatan),
    status      = COALESCE(b.status, o.status),
    rayon       = COALESCE(b.rayon, o.rayon),
    hc          = CASE WHEN b.status IS NOT NULL THEN b.hc ELSE o.hc END,
    top_label   = COALESCE(b.top_label, o.top_label),
    is_active = true,
    updated_at = NOW()
  FROM _outlet_baru b
  WHERE o.nio ~ '^.+-[0-9]+$'
    AND upper(regexp_replace(o.nio, '-[0-9]+$', '')) = upper(b.nio)
    AND NOT EXISTS (SELECT 1 FROM _outlet_baru x WHERE upper(x.nio) = upper(o.nio));
  GET DIAGNOSTICS v_panel = ROW_COUNT;

  -- 4. Nonaktifkan outlet yang tidak ada di file dan bukan panel dari outlet di file
  UPDATE outlets o SET is_active = false, updated_at = NOW()
  WHERE o.is_active IS DISTINCT FROM false
    AND NOT EXISTS (SELECT 1 FROM _outlet_baru b WHERE upper(b.nio) = upper(o.nio))
    AND NOT EXISTS (
      SELECT 1 FROM _outlet_baru b
      WHERE o.nio ~ '^.+-[0-9]+$'
        AND upper(regexp_replace(o.nio, '-[0-9]+$', '')) = upper(b.nio)
    );
  GET DIAGNOSTICS v_nonaktif = ROW_COUNT;

  RETURN QUERY SELECT TRUE,
    format('%s outlet di file (ON %s, OFF %s): %s diperbarui, %s baru, %s panel ikut induk, %s dinonaktifkan (tidak ada di file)',
           v_total, v_on, v_off, v_update, v_baru, v_panel, v_nonaktif),
    v_total;
END;
$$;

REVOKE ALL ON FUNCTION public.refresh_outlets_data(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.refresh_outlets_data(jsonb) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';

SELECT 'Data Outlet format MDO: kolom baru & fungsi upload berhasil dipasang' AS status;
