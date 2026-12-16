-- =====================================================================
-- RBK: hapus historis (Super Admin → Kelola Data → 📋 RBK)
-- =====================================================================
-- Fungsi rbk_hapus menghapus permintaan RBK yang dipilih beserta riwayat
-- statusnya. Hanya super_admin. Order, invoice, alias barang tidak disentuh.
-- Aman dijalankan ulang. Menjalankan file ini tidak menghapus data apa pun.
-- =====================================================================

CREATE OR REPLACE FUNCTION public.rbk_hapus(p_ids UUID[])
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT;
  v_riwayat INT := 0;
  v_rbk INT := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Belum login';
  END IF;
  SELECT u.role INTO v_role FROM users u WHERE u.id = auth.uid();
  IF v_role IS DISTINCT FROM 'super_admin' THEN
    RAISE EXCEPTION 'Hanya Super Admin yang boleh menghapus RBK';
  END IF;
  IF p_ids IS NULL OR array_length(p_ids, 1) IS NULL THEN
    RETURN jsonb_build_object('dihapus', 0, 'riwayat', 0);
  END IF;
  IF array_length(p_ids, 1) > 5000 THEN
    RAISE EXCEPTION 'Maksimal 5000 baris sekali hapus';
  END IF;

  DELETE FROM out_of_stock_request_events WHERE request_id = ANY(p_ids);
  GET DIAGNOSTICS v_riwayat = ROW_COUNT;
  DELETE FROM out_of_stock_requests WHERE id = ANY(p_ids);
  GET DIAGNOSTICS v_rbk = ROW_COUNT;

  RETURN jsonb_build_object('dihapus', v_rbk, 'riwayat', v_riwayat);
END;
$$;

REVOKE ALL ON FUNCTION public.rbk_hapus(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rbk_hapus(UUID[]) TO authenticated;

NOTIFY pgrst, 'reload schema';

SELECT 'RBK: fungsi hapus historis (rbk_hapus) berhasil dibuat' AS status;
