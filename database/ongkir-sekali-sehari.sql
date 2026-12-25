-- Ongkir sekali sehari per outlet
-- Cek apakah outlet ini HARI INI (tanggal WIB) sudah punya order dengan baris "Ongkos Kirim" > 0
-- yang invoicenya tidak di-reject. Dipakai halaman Sales Order supaya ongkir Reguler tidak ditagih 2x.
-- SECURITY DEFINER: ME hanya bisa membaca order miliknya sendiri, padahal order outlet yang sama
-- bisa dibuat ME lain. Fungsi ini hanya mengembalikan ya/tidak + nomor order, bukan isi order.
-- Jalankan sekali di Supabase SQL Editor.

CREATE OR REPLACE FUNCTION cek_ongkir_hari_ini(p_outlet_id UUID)
RETURNS JSON
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT json_build_object(
    'sudah', o.id IS NOT NULL,
    'order_id', o.id,
    'ongkir', o.ongkir
  )
  FROM (SELECT 1) AS satu
  LEFT JOIN LATERAL (
    SELECT ord.id, (b->>'price')::numeric AS ongkir
    FROM orders ord
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(ord.items::jsonb) = 'array' THEN ord.items::jsonb ELSE '[]'::jsonb END
    ) AS b
    WHERE auth.uid() IS NOT NULL
      AND ord.outlet_id::text = p_outlet_id::text  -- orders.outlet_id bertipe teks di database
      -- created_at disimpan dalam UTC tanpa zona → ubah ke tanggal WIB
      AND ((ord.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Jakarta')::date
          = (NOW() AT TIME ZONE 'Asia/Jakarta')::date
      AND b->>'product_name' ILIKE 'Ongkos Kirim%'
      AND COALESCE((b->>'price')::numeric, 0) > 0
      AND NOT EXISTS (
        SELECT 1 FROM invoices inv WHERE inv.order_id::text = ord.id::text AND inv.status = 'rejected'
      )
    ORDER BY ord.created_at
    LIMIT 1
  ) AS o ON TRUE;
$$;

GRANT EXECUTE ON FUNCTION cek_ongkir_hari_ini(UUID) TO authenticated;
