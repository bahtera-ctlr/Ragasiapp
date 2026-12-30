-- ====== SALES ORDER ANTI DOBEL ======
-- Jalankan sekali di Supabase SQL Editor. Aman dijalankan ulang.
--
-- Masalah: order > 22 baris dipecah jadi beberapa invoice dan disimpan satu per satu.
-- Bila invoice ke-2 gagal, invoice ke-1 sudah terlanjur masuk; Post Order ditekan lagi → dobel.
--
-- 1. Tabel order_batches              : kode unik setiap Post Order (dibuat di browser).
-- 2. Fungsi create_sales_order_batch  : simpan SEMUA invoice sekaligus. Satu gagal → semua batal.
--                                       Kode yang sama dikirim lagi → tidak membuat order baru.
-- 3. Fungsi cek_order_kembar          : cari order outlet yang sama (48 jam terakhir) dengan isi sama.
--
-- Fungsi/trigger lama tidak diubah: create_sales_order_v2 tetap dipakai untuk menyimpan tiap invoice.

-- ---------- 1. Kode unik Post Order ----------
CREATE TABLE IF NOT EXISTS public.order_batches (
  batch_key  UUID PRIMARY KEY,
  user_id    UUID NOT NULL,
  outlet_id  TEXT NOT NULL,
  isi        TEXT NOT NULL,              -- sidik isi order (tanpa ongkir)
  order_ids  UUID[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- RLS aktif tanpa policy: hanya bisa diakses lewat fungsi di bawah.
ALTER TABLE public.order_batches ENABLE ROW LEVEL SECURITY;

-- ---------- 2. Simpan semua invoice sekaligus ----------
-- p_orders: [{ "total": 123, "items": [...] }, ...]  (satu elemen = satu invoice)
CREATE OR REPLACE FUNCTION public.create_sales_order_batch(
  p_batch_key        UUID,
  p_outlet_id        TEXT,
  p_shipping_request TEXT,
  p_orders           JSONB
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_isi   TEXT;
  v_lama  order_batches%ROWTYPE;
  v_o     JSONB;
  v_id    UUID;
  v_ids   UUID[] := '{}';
  v_baru  INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Belum login';
  END IF;
  IF p_batch_key IS NULL THEN
    RAISE EXCEPTION 'Kode order wajib diisi';
  END IF;
  IF p_orders IS NULL OR jsonb_typeof(p_orders) <> 'array' OR jsonb_array_length(p_orders) = 0 THEN
    RAISE EXCEPTION 'Order kosong';
  END IF;

  -- Ongkir tidak ikut sidik: saat Post diulang, ongkir harian bisa sudah menjadi 0
  SELECT md5(p_outlet_id || '|' || COALESCE(p_shipping_request, '') || '|' ||
             COALESCE(string_agg(b.baris, ';' ORDER BY b.baris), ''))
    INTO v_isi
  FROM (
    SELECT concat_ws(':', COALESCE(i->>'product_id', i->>'product_name'),
                     i->>'quantity', i->>'price', i->>'discount') AS baris
    FROM jsonb_array_elements(p_orders) o
    CROSS JOIN LATERAL jsonb_array_elements(o->'items') i
    WHERE NOT (i->>'product_id' IS NULL AND i->>'product_name' LIKE 'Ongkos Kirim%')
  ) b;

  -- Dua permintaan dengan kode sama: yang kedua menunggu yang pertama selesai
  INSERT INTO order_batches (batch_key, user_id, outlet_id, isi)
  VALUES (p_batch_key, v_uid, p_outlet_id, v_isi)
  ON CONFLICT (batch_key) DO NOTHING;
  GET DIAGNOSTICS v_baru = ROW_COUNT;

  IF v_baru = 0 THEN
    SELECT * INTO v_lama FROM order_batches WHERE batch_key = p_batch_key;
    IF v_lama.user_id <> v_uid OR v_lama.isi <> v_isi THEN
      RAISE EXCEPTION 'ORDER_SUDAH_MASUK_ISI_BEDA';
    END IF;
    v_ids := v_lama.order_ids;
  ELSE
    -- Kunci stok barang (urut id) supaya dua ME tidak mengambil stok yang sama bersamaan
    PERFORM 1 FROM products p
    WHERE p.id IN (
      SELECT (i->>'product_id')::UUID
      FROM jsonb_array_elements(p_orders) o
      CROSS JOIN LATERAL jsonb_array_elements(o->'items') i
      WHERE i->>'product_id' IS NOT NULL
    )
    ORDER BY p.id
    FOR UPDATE;

    FOR v_o IN SELECT value FROM jsonb_array_elements(p_orders)
    LOOP
      SELECT r.order_id INTO v_id
      FROM create_sales_order_v2(
        p_outlet_id        => p_outlet_id,
        p_total            => (v_o->>'total')::NUMERIC,
        p_items            => v_o->'items',
        p_shipping_request => p_shipping_request
      ) r;
      IF v_id IS NULL THEN
        RAISE EXCEPTION 'Order gagal disimpan';
      END IF;
      v_ids := v_ids || v_id;
    END LOOP;

    UPDATE order_batches SET order_ids = v_ids WHERE batch_key = p_batch_key;
  END IF;

  RETURN jsonb_build_object(
    'order_ids', to_jsonb(v_ids),
    'sudah_ada', v_baru = 0,
    'total', (SELECT COALESCE(sum(total_amount), 0) FROM orders WHERE id = ANY(v_ids)),
    'ongkir', (SELECT COALESCE(sum((i->>'price')::NUMERIC), 0)
               FROM orders o CROSS JOIN LATERAL jsonb_array_elements(o.items) i
               WHERE o.id = ANY(v_ids) AND i->>'product_id' IS NULL
                 AND i->>'product_name' LIKE 'Ongkos Kirim%')
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_sales_order_batch(UUID, TEXT, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_sales_order_batch(UUID, TEXT, TEXT, JSONB) TO authenticated;

-- ---------- 3. Peringatan order kembar ----------
-- Order (belum di-reject, 48 jam terakhir) yang minimal 80% barangnya ada di keranjang
-- dengan jumlah yang sama. Mencakup order ME lain, jadi hanya mengembalikan ringkasannya.
CREATE OR REPLACE FUNCTION public.cek_order_kembar(p_outlet_id TEXT, p_items JSONB)
RETURNS TABLE(order_id UUID, dibuat TIMESTAMPTZ, total NUMERIC, jumlah_barang INTEGER, jumlah_sama INTEGER)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT o.id, o.created_at AT TIME ZONE 'UTC', o.total_amount, s.n::INTEGER, s.sama::INTEGER
  FROM orders o
  CROSS JOIN LATERAL (
    SELECT count(*) AS n,
           count(*) FILTER (WHERE EXISTS (
             SELECT 1 FROM jsonb_array_elements(p_items) k
             WHERE k->>'product_id' = i->>'product_id'
               AND (k->>'quantity')::NUMERIC = (i->>'quantity')::NUMERIC
           )) AS sama
    FROM jsonb_array_elements(o.items) i
    WHERE i->>'product_id' IS NOT NULL
  ) s
  WHERE auth.uid() IS NOT NULL
    AND o.outlet_id = p_outlet_id
    AND o.created_at > (now() AT TIME ZONE 'UTC') - INTERVAL '48 hours'
    AND s.n > 0 AND s.sama >= s.n * 0.8
    AND NOT EXISTS (SELECT 1 FROM invoices v WHERE v.order_id = o.id AND v.status = 'rejected')
  ORDER BY o.created_at DESC
  LIMIT 5
$$;

REVOKE ALL ON FUNCTION public.cek_order_kembar(TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cek_order_kembar(TEXT, JSONB) TO authenticated;

NOTIFY pgrst, 'reload schema';

SELECT 'Siap: Sales Order anti dobel (create_sales_order_batch, cek_order_kembar)' AS status;
