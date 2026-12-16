-- =====================================================================
-- RBK: Input Bulk (impor data barang kosong yang sudah ada)
-- =====================================================================
-- Fungsi baru rbk_impor dipakai oleh tombol "📥 Input Bulk RBK" di menu
-- Barang Kosong. Bedanya dengan rbk_catat (dari Sales Order):
--   • tiap baris membawa outlet, TANGGAL dan ME sendiri
--   • tanggal permintaan = tanggal dari data (bukan hari ini)
--   • ME = ME yang dipilih saat impor (bisa beda dengan ME outlet sekarang)
--   • tidak membuat order dan tidak mengubah stok
-- Aman dijalankan ulang. Tidak mengubah data yang sudah ada.
-- =====================================================================

CREATE OR REPLACE FUNCTION public.rbk_impor(
  p_batch_id UUID,
  p_items    JSONB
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
  v_tgl       DATE;
  v_me        TEXT;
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
  IF jsonb_array_length(p_items) > 500 THEN
    RAISE EXCEPTION 'Terlalu banyak baris dalam satu kali impor (maks 500)';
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

    -- Tanggal: wajib, tidak boleh di masa depan, maksimal 1 tahun ke belakang
    BEGIN
      v_tgl := (v_item->>'tanggal')::DATE;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'Tanggal tidak valid pada baris %', v_line;
    END;
    IF v_tgl IS NULL OR v_tgl > (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE
       OR v_tgl < (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE - 366 THEN
      RAISE EXCEPTION 'Tanggal di luar rentang pada baris %', v_line;
    END IF;

    -- Outlet
    IF coalesce(v_item->>'outlet_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'Outlet belum dipilih pada baris %', v_line;
    END IF;
    SELECT o.id, o.name, o.me, split_part(o.nio::TEXT, '-', 1) AS nio_dasar
    INTO v_outlet
    FROM outlets o WHERE o.id = (v_item->>'outlet_id')::UUID;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Outlet tidak ditemukan pada baris %', v_line;
    END IF;

    v_me := NULLIF(trim(left(coalesce(v_item->>'me', ''), 20)), '');
    v_me := coalesce(v_me, v_outlet.me);

    -- Barang (opsional — boleh NSKU / belum teridentifikasi)
    v_pid := NULL; v_nb := NULL; v_nama := NULL; v_isi := NULL; v_sat := NULL; v_stok := NULL;
    IF coalesce(v_item->>'product_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      SELECT p.id, p.nomor_barang, p.nama_barang, p.isi_box, p.satuan, p.stok
      INTO v_pid, v_nb, v_nama, v_isi, v_sat, v_stok
      FROM products p WHERE p.id = (v_item->>'product_id')::UUID;
    END IF;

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

    v_key := 'impor:' || p_batch_id::TEXT || ':' || v_line::TEXT;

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
      v_key, p_batch_id, NULL, 'impor_bulk',
      v_outlet.id, v_outlet.nio_dasar, v_outlet.name, v_me,
      v_user.id, v_user.name,
      v_pid, v_nb, v_nama,
      coalesce(v_nama, v_item->>'input_name'),
      left(v_item->>'input_name', 300), left(v_item->>'input_line', 500),
      ceil(v_qty)::INT, v_qty, left(coalesce(v_item->>'satuan_input', v_unit), 30),
      v_qty_dasar, CASE WHEN v_qty_dasar IS NOT NULL THEN v_sat END,
      v_stok,
      CASE WHEN v_pid IS NOT NULL THEN 'teridentifikasi' WHEN v_item->>'jenis' = 'nsku' THEN 'nsku' ELSE 'belum_teridentifikasi' END,
      'menunggu', NOW(), v_user.id,
      (v_tgl::TIMESTAMP + TIME '12:00') AT TIME ZONE 'Asia/Jakarta'
    )
    ON CONFLICT (request_key) DO NOTHING
    RETURNING id INTO v_id;

    IF v_id IS NULL THEN
      v_skipped := v_skipped + 1;
    ELSE
      v_inserted := v_inserted + 1;
      INSERT INTO out_of_stock_request_events (request_id, old_status, new_status, note, user_id, user_name)
      VALUES (v_id, NULL, 'menunggu', 'Diimpor lewat Input Bulk RBK (tanggal ' || to_char(v_tgl, 'DD/MM/YYYY') || ')', v_user.id, v_user.name);
    END IF;
    v_id := NULL;
  END LOOP;

  RETURN jsonb_build_object('dicatat', v_inserted, 'sudah_ada', v_skipped);
END;
$$;

REVOKE ALL ON FUNCTION public.rbk_impor(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rbk_impor(UUID, JSONB) TO authenticated;

NOTIFY pgrst, 'reload schema';

SELECT 'RBK: fungsi Input Bulk (rbk_impor) berhasil dibuat' AS status;
