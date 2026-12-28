-- ====== MONITORING FAKTUR LM (Admin Keuangan) ======
-- Jalankan seluruh isi file ini di Supabase SQL Editor (aman dijalankan ulang).
--
-- 1. aging_snapshot : foto saldo per faktur setiap hari (diambil dari invoice_aging / Cek Faktur
--                     setiap kali Cek Faktur di-upload). Dipakai untuk menghitung pembayaran.
-- 2. lm_catatan     : catatan hasil kunjungan & collection ME per outlet (diisi Keuangan).
-- 3. simpan_snapshot_aging()      : simpan foto hari ini (tanggal WIB), menimpa foto hari yang sama.
-- 4. daftar_snapshot_aging()      : daftar tanggal foto yang tersedia.
-- 5. monitoring_lm(tanggal, batas): rekap outlet yang punya faktur LM (lewat jatuh tempo > batas hari).

CREATE TABLE IF NOT EXISTS public.aging_snapshot (
  tanggal     DATE NOT NULL,
  no_faktur   TEXT NOT NULL,
  no_outlet   TEXT,
  nama_outlet TEXT,
  me          TEXT,
  tgl_faktur  DATE,
  tgl_japo    DATE,
  saldo       NUMERIC(15,2),
  PRIMARY KEY (tanggal, no_faktur)
);
CREATE INDEX IF NOT EXISTS idx_aging_snapshot_outlet ON public.aging_snapshot(tanggal, no_outlet);

ALTER TABLE public.aging_snapshot ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "aging_snapshot authenticated" ON public.aging_snapshot;
CREATE POLICY "aging_snapshot authenticated" ON public.aging_snapshot
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE TABLE IF NOT EXISTS public.lm_catatan (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  no_outlet       TEXT NOT NULL,
  catatan         TEXT NOT NULL,
  dibuat_oleh     UUID DEFAULT auth.uid(),
  dibuat_oleh_nama TEXT,
  created_at      TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_lm_catatan_outlet ON public.lm_catatan(no_outlet, created_at DESC);

ALTER TABLE public.lm_catatan ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "lm_catatan authenticated" ON public.lm_catatan;
CREATE POLICY "lm_catatan authenticated" ON public.lm_catatan
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- Simpan foto saldo hari ini (WIB). Dipanggil otomatis setelah upload Cek Faktur.
CREATE OR REPLACE FUNCTION public.simpan_snapshot_aging()
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_hari DATE := (NOW() AT TIME ZONE 'Asia/Jakarta')::date;
  v_jumlah INT;
BEGIN
  IF auth.uid() IS NULL THEN RETURN 0; END IF;
  DELETE FROM public.aging_snapshot WHERE tanggal = v_hari;
  INSERT INTO public.aging_snapshot (tanggal, no_faktur, no_outlet, nama_outlet, me, tgl_faktur, tgl_japo, saldo)
  SELECT v_hari, a.no_faktur, a.no_outlet, a.nama_outlet, a.me, a.tgl_faktur, a.tgl_japo, a.saldo
  FROM public.invoice_aging a;
  GET DIAGNOSTICS v_jumlah = ROW_COUNT;
  RETURN v_jumlah;
END;
$$;
GRANT EXECUTE ON FUNCTION public.simpan_snapshot_aging() TO authenticated;

CREATE OR REPLACE FUNCTION public.daftar_snapshot_aging()
RETURNS TABLE(tanggal DATE, jumlah_faktur BIGINT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.tanggal, COUNT(*) FROM public.aging_snapshot s
  WHERE auth.uid() IS NOT NULL
  GROUP BY s.tanggal ORDER BY s.tanggal DESC;
$$;
GRANT EXECUTE ON FUNCTION public.daftar_snapshot_aging() TO authenticated;

-- Rekap LM per outlet.
--   p_awal  : tanggal foto pembanding (mis. Jumat minggu lalu). Daftar outlet LM, jumlah faktur,
--             max usia & max due dihitung per tanggal ini.
--   saldo_kini : sisa saldo faktur-faktur LM tsb. sekarang (0 = LUNAS).
--   bayar      : total pembayaran outlet sejak p_awal (semua fakturnya, LM maupun tidak),
--                = penurunan saldo per faktur; faktur yang hilang dari Cek Faktur = lunas.
CREATE OR REPLACE FUNCTION public.monitoring_lm(p_awal DATE, p_batas INT DEFAULT 7)
RETURNS TABLE(
  no_outlet TEXT, nama_outlet TEXT, me TEXT,
  saldo_awal NUMERIC, saldo_kini NUMERIC, jumlah_lm INT,
  max_usia INT, max_due INT, bayar NUMERIC
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH awal AS (
    SELECT s.* FROM public.aging_snapshot s
    WHERE auth.uid() IS NOT NULL AND s.tanggal = p_awal
  ),
  lm AS (
    SELECT a.*, COALESCE(k.saldo, 0) AS saldo_sekarang
    FROM awal a
    LEFT JOIN public.invoice_aging k ON k.no_faktur = a.no_faktur
    WHERE a.tgl_japo IS NOT NULL AND (p_awal - a.tgl_japo) > p_batas AND COALESCE(a.saldo, 0) > 0
  ),
  bayar AS (
    SELECT a.no_outlet, SUM(GREATEST(COALESCE(a.saldo, 0) - COALESCE(k.saldo, 0), 0)) AS bayar
    FROM awal a
    LEFT JOIN public.invoice_aging k ON k.no_faktur = a.no_faktur
    GROUP BY a.no_outlet
  )
  SELECT
    lm.no_outlet,
    MAX(lm.nama_outlet),
    MAX(lm.me),
    SUM(lm.saldo),
    SUM(LEAST(lm.saldo_sekarang, lm.saldo)),
    COUNT(*)::INT,
    MAX(p_awal - lm.tgl_faktur)::INT,
    MAX(p_awal - lm.tgl_japo)::INT,
    COALESCE(MAX(b.bayar), 0)
  FROM lm
  LEFT JOIN bayar b ON b.no_outlet = lm.no_outlet
  GROUP BY lm.no_outlet
  ORDER BY MAX(lm.me), MAX(lm.nama_outlet);
$$;
GRANT EXECUTE ON FUNCTION public.monitoring_lm(DATE, INT) TO authenticated;

-- Foto pertama: ambil data Cek Faktur yang ada sekarang sebagai foto hari ini.
INSERT INTO public.aging_snapshot (tanggal, no_faktur, no_outlet, nama_outlet, me, tgl_faktur, tgl_japo, saldo)
SELECT (NOW() AT TIME ZONE 'Asia/Jakarta')::date, a.no_faktur, a.no_outlet, a.nama_outlet, a.me, a.tgl_faktur, a.tgl_japo, a.saldo
FROM public.invoice_aging a
ON CONFLICT (tanggal, no_faktur) DO NOTHING;
