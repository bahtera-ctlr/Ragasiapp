-- =====================================================================
-- Upload Data Outlet yang AMAN (dipakai di Super Admin → Data Outlet)
-- =====================================================================
-- Mengganti fungsi refresh_outlets_data. Versi lama (di beberapa file SQL
-- lama) menghapus / mengganti semua outlet sehingga ID outlet berubah, dan
-- salah satu versinya bahkan menghapus order, invoice & RBK.
--
-- Versi ini:
--   1. Outlet yang NIO-nya ada di file  → DIPERBARUI (ID tetap sama),
--      jadi order, invoice, RBK, historis tetap terhubung.
--   2. NIO baru                          → DITAMBAHKAN.
--   3. Outlet aktif yang tidak ada di file → DINONAKTIFKAN (is_active = false),
--      TIDAK dihapus. Muncul lagi otomatis kalau NIO-nya ada di upload berikutnya.
--   4. Tidak menyentuh tabel lain (orders, invoices, RBK, dll).
--   5. Hanya super_admin yang boleh menjalankan.
--   6. Semua atau tidak sama sekali: kalau ada error, tidak ada yang berubah.
--
-- Aman dijalankan ulang. Tidak mengubah data saat file ini dijalankan.
--
-- CATATAN: versi terbaru fungsi ini ada di outlet-format-mdo.sql (format MDO).
-- Kalau file ini dijalankan ulang, jalankan outlet-format-mdo.sql sesudahnya.
-- =====================================================================

BEGIN;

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
  v_baru INT := 0;
  v_update INT := 0;
  v_nonaktif INT := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN QUERY SELECT FALSE, 'Belum login'::TEXT, 0;
    RETURN;
  END IF;

  SELECT u.role INTO v_role FROM users u WHERE u.id = auth.uid();
  IF v_role IS DISTINCT FROM 'super_admin' THEN
    RETURN QUERY SELECT FALSE, 'Hanya Super Admin yang boleh upload data outlet'::TEXT, 0;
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
      CASE WHEN (item->>'due') ~ '^[0-9]+$'
           THEN (item->>'due')::INTEGER END AS due,
      CASE WHEN (item->>'current_saldo') ~ '^-?[0-9]+(\.[0-9]+)?$'
           THEN (item->>'current_saldo')::NUMERIC(15,2) END AS current_saldo
    FROM jsonb_array_elements(p_outlets_data) WITH ORDINALITY AS t(item, ord)
  ) s
  WHERE nio IS NOT NULL
  ORDER BY upper(nio), ord;

  SELECT count(*) INTO v_total FROM _outlet_baru;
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

  -- 1. Perbarui outlet yang sudah ada (ID tetap)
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
    is_active = true,
    updated_at = NOW()
  FROM _outlet_baru b
  JOIN _outlet_lama l ON l.nio_key = upper(b.nio)
  WHERE o.id = l.id;
  GET DIAGNOSTICS v_update = ROW_COUNT;

  -- 2. Tambahkan NIO baru
  INSERT INTO outlets (nio, name, me, cluster, kelompok, limit_rupiah, top_hari, due, current_saldo, is_active, updated_at)
  SELECT b.nio, b.name, b.me, b.cluster, b.kelompok, b.limit_rupiah, b.top_hari, b.due, b.current_saldo, true, NOW()
  FROM _outlet_baru b
  WHERE NOT EXISTS (SELECT 1 FROM _outlet_lama l WHERE l.nio_key = upper(b.nio));
  GET DIAGNOSTICS v_baru = ROW_COUNT;

  -- 3. Nonaktifkan outlet aktif yang tidak ada di file (tidak dihapus)
  UPDATE outlets o SET is_active = false, updated_at = NOW()
  WHERE o.is_active IS DISTINCT FROM false
    AND NOT EXISTS (SELECT 1 FROM _outlet_baru b WHERE upper(b.nio) = upper(o.nio));
  GET DIAGNOSTICS v_nonaktif = ROW_COUNT;

  RETURN QUERY SELECT TRUE,
    format('%s outlet aktif: %s diperbarui, %s baru, %s dinonaktifkan (tidak ada di file)',
           v_total, v_update, v_baru, v_nonaktif),
    v_total;
END;
$$;

REVOKE ALL ON FUNCTION public.refresh_outlets_data(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.refresh_outlets_data(jsonb) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';

SELECT 'Upload Data Outlet aman: fungsi refresh_outlets_data berhasil diperbarui' AS status;
