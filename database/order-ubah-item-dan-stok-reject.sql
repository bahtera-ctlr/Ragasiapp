-- ====== UBAH ITEM ORDER (± Item) & STOK SAAT INVOICE DI-REJECT ======
-- Jalankan sekali di Supabase SQL Editor. Aman dijalankan ulang.
--
-- 1. Tabel order_item_changes   : riwayat perubahan barang order oleh ME (sebelum & sesudah).
-- 2. Fungsi ubah_item_order      : ME mengubah barang order yang invoice-nya BELUM di-release
--                                  (draft/posted). Stok disesuaikan otomatis:
--                                  barang dikurangi/dihapus → stok kembali, barang ditambah → stok dipotong.
-- 3. Trigger trg_invoice_stok_reject : invoice di-reject keuangan → stok barangnya dikembalikan.
--                                  Invoice yang sudah di-reject lalu di-release lagi → stok dipotong lagi
--                                  (ditolak bila stok tidak cukup).
--
-- Tidak mengubah fungsi/trigger lama (create_sales_order_v2, trg_reduce_stock_on_order, RBK).

-- ---------- 1. Riwayat perubahan ----------
CREATE TABLE IF NOT EXISTS public.order_item_changes (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id     UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  invoice_id   UUID REFERENCES public.invoices(id) ON DELETE CASCADE,
  changed_by   UUID,
  changed_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  items_before JSONB NOT NULL,
  items_after  JSONB NOT NULL,
  total_before NUMERIC,
  total_after  NUMERIC
);
CREATE INDEX IF NOT EXISTS order_item_changes_order_idx ON public.order_item_changes(order_id);

ALTER TABLE public.order_item_changes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS order_item_changes_select ON public.order_item_changes;
CREATE POLICY order_item_changes_select ON public.order_item_changes
  FOR SELECT TO authenticated USING (true);
-- Tidak ada policy INSERT/UPDATE/DELETE: baris hanya ditulis oleh fungsi ubah_item_order.

-- ---------- Bantuan: jumlah per barang dari isi order ----------
CREATE OR REPLACE FUNCTION public._qty_per_barang(p_items JSONB)
RETURNS TABLE(product_id UUID, qty NUMERIC)
LANGUAGE sql IMMUTABLE AS $$
  SELECT (e->>'product_id')::UUID, sum((e->>'quantity')::NUMERIC)
  FROM jsonb_array_elements(COALESCE(p_items, '[]'::JSONB)) e
  WHERE NULLIF(e->>'product_id', '') IS NOT NULL
  GROUP BY 1
$$;

-- ---------- 2. Ubah item order ----------
CREATE OR REPLACE FUNCTION public.ubah_item_order(p_invoice_id UUID, p_items JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid     UUID := auth.uid();
  v_inv     invoices%ROWTYPE;
  v_ord     orders%ROWTYPE;
  v_items   JSONB;
  v_total   NUMERIC;
  v_e       JSONB;
  v_pid     UUID;
  v_qty     NUMERIC;
  v_price   NUMERIC;
  v_disc    NUMERIC;
  v_prod    RECORD;
  r         RECORD;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Belum login';
  END IF;

  SELECT * INTO v_inv FROM invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice tidak ditemukan';
  END IF;
  IF v_inv.status NOT IN ('draft', 'posted') THEN
    RAISE EXCEPTION 'Invoice sudah diproses keuangan (status %), barang tidak bisa diubah lagi', v_inv.status;
  END IF;

  SELECT * INTO v_ord FROM orders WHERE id = v_inv.order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order tidak ditemukan';
  END IF;
  IF v_ord.marketing_id IS DISTINCT FROM v_uid
     AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = v_uid AND u.role = 'super_admin') THEN
    RAISE EXCEPTION 'Hanya ME pembuat order (atau super admin) yang boleh mengubah barang order ini';
  END IF;

  IF jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Order minimal berisi 1 barang';
  END IF;

  -- Periksa & rapikan setiap baris; subtotal dihitung ulang di sini
  v_items := '[]'::JSONB;
  v_total := 0;
  FOR v_e IN SELECT jsonb_array_elements(p_items)
  LOOP
    v_pid   := NULLIF(v_e->>'product_id', '')::UUID;
    v_qty   := (v_e->>'quantity')::NUMERIC;
    v_price := COALESCE((v_e->>'price')::NUMERIC, 0);
    v_disc  := COALESCE((v_e->>'discount')::NUMERIC, 0);

    IF v_qty IS NULL OR v_qty <= 0 OR v_qty <> trunc(v_qty) THEN
      RAISE EXCEPTION 'Jumlah barang "%" tidak valid', v_e->>'product_name';
    END IF;
    IF v_disc < 0 OR v_disc > 100 THEN
      RAISE EXCEPTION 'Diskon barang "%" tidak valid', v_e->>'product_name';
    END IF;

    IF v_pid IS NULL THEN
      -- Baris tanpa barang katalog (mis. Ongkos Kirim): hanya boleh yang memang sudah ada di order, tanpa diubah
      IF NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(v_ord.items) o
        WHERE NULLIF(o->>'product_id', '') IS NULL
          AND o->>'product_name' = v_e->>'product_name'
          AND (o->>'price')::NUMERIC = v_price
          AND (o->>'quantity')::NUMERIC = v_qty
          AND COALESCE((o->>'discount')::NUMERIC, 0) = v_disc
      ) THEN
        RAISE EXCEPTION 'Baris "%" tidak boleh ditambah/diubah dari sini', v_e->>'product_name';
      END IF;
    ELSE
      SELECT id, nama_barang, harga_jual_ragasi INTO v_prod FROM products WHERE id = v_pid;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Barang "%" tidak ada di katalog', v_e->>'product_name';
      END IF;
      -- Harga: barang lama boleh tetap harga lama; barang baru harus harga katalog sekarang
      IF v_price <> COALESCE(v_prod.harga_jual_ragasi, 0)
         AND NOT EXISTS (
           SELECT 1 FROM jsonb_array_elements(v_ord.items) o
           WHERE NULLIF(o->>'product_id', '') = v_pid::TEXT AND (o->>'price')::NUMERIC = v_price
         ) THEN
        RAISE EXCEPTION 'Harga barang "%" tidak sesuai katalog', v_prod.nama_barang;
      END IF;
      v_e := v_e || jsonb_build_object('product_name', v_prod.nama_barang);
    END IF;

    v_e := v_e || jsonb_build_object(
      'product_id', v_pid,
      'quantity', v_qty,
      'price', v_price,
      'discount', v_disc,
      'is_custom', v_pid IS NULL,
      'subtotal', v_price * (1 - v_disc / 100) * v_qty
    );
    v_items := v_items || jsonb_build_array(v_e);
    v_total := v_total + v_price * (1 - v_disc / 100) * v_qty;
  END LOOP;

  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) e WHERE NULLIF(e->>'product_id', '') IS NOT NULL) THEN
    RAISE EXCEPTION 'Order minimal berisi 1 barang (selain ongkos kirim)';
  END IF;

  -- Selisih stok per barang: positif = perlu stok tambahan, negatif = stok dikembalikan
  FOR r IN
    SELECT COALESCE(b.product_id, a.product_id) AS product_id,
           COALESCE(b.qty, 0) - COALESCE(a.qty, 0) AS delta
    FROM public._qty_per_barang(v_ord.items) a
    FULL JOIN public._qty_per_barang(v_items) b ON a.product_id = b.product_id
  LOOP
    CONTINUE WHEN r.delta = 0;
    IF r.delta > 0 THEN
      SELECT nama_barang, stok INTO v_prod FROM products WHERE id = r.product_id FOR UPDATE;
      IF COALESCE(v_prod.stok, 0) < r.delta THEN
        RAISE EXCEPTION 'Stok tidak mencukupi: % hanya tersedia %, tambahan yang diminta %',
          v_prod.nama_barang, COALESCE(v_prod.stok, 0), r.delta;
      END IF;
    END IF;
    UPDATE products SET stok = stok - r.delta, updated_at = now() WHERE id = r.product_id;
  END LOOP;

  INSERT INTO order_item_changes (order_id, invoice_id, changed_by, items_before, items_after, total_before, total_after)
  VALUES (v_ord.id, v_inv.id, v_uid, v_ord.items, v_items, v_inv.amount, v_total);

  UPDATE orders SET items = v_items, total_amount = v_total, updated_at = now() WHERE id = v_ord.id;
  UPDATE invoices SET amount = v_total, updated_at = now() WHERE id = v_inv.id;

  RETURN jsonb_build_object('ok', true, 'total', v_total, 'items', v_items);
END;
$$;

REVOKE ALL ON FUNCTION public.ubah_item_order(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ubah_item_order(UUID, JSONB) TO authenticated;

-- ---------- 3. Stok saat invoice di-reject / di-release lagi ----------
CREATE OR REPLACE FUNCTION public.invoice_stok_reject()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_items JSONB;
  r       RECORD;
BEGIN
  SELECT items INTO v_items FROM orders WHERE id = NEW.order_id;
  IF v_items IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.status = 'rejected' AND OLD.status IS DISTINCT FROM 'rejected' THEN
    -- Di-reject: kembalikan stok
    UPDATE products p SET stok = p.stok + q.qty, updated_at = now()
    FROM public._qty_per_barang(v_items) q
    WHERE p.id = q.product_id;

  ELSIF OLD.status = 'rejected' AND NEW.status IS DISTINCT FROM 'rejected' THEN
    -- Batal reject (mis. di-release lagi): potong stok lagi, tolak bila tidak cukup
    FOR r IN
      SELECT q.product_id, q.qty, p.nama_barang, p.stok
      FROM public._qty_per_barang(v_items) q
      JOIN products p ON p.id = q.product_id
      FOR UPDATE OF p
    LOOP
      IF COALESCE(r.stok, 0) < r.qty THEN
        RAISE EXCEPTION 'Stok tidak mencukupi untuk membuka kembali invoice ini: % hanya tersedia %, dibutuhkan %',
          r.nama_barang, COALESCE(r.stok, 0), r.qty;
      END IF;
      UPDATE products SET stok = stok - r.qty, updated_at = now() WHERE id = r.product_id;
    END LOOP;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_invoice_stok_reject ON public.invoices;
CREATE TRIGGER trg_invoice_stok_reject
  AFTER UPDATE OF status ON public.invoices
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.invoice_stok_reject();

NOTIFY pgrst, 'reload schema';

SELECT 'Siap: ubah_item_order, riwayat order_item_changes, dan stok kembali saat invoice di-reject' AS status;
