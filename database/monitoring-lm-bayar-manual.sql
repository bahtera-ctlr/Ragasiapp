-- ====== MONITORING FAKTUR LM: Pembayaran diisi manual oleh Admin Keuangan ======
-- Jalankan seluruh isi file ini di Supabase SQL Editor (aman dijalankan ulang).
-- Satu angka per outlet per tanggal pembanding; menggantikan angka pembayaran otomatis.

CREATE TABLE IF NOT EXISTS public.lm_bayar_manual (
  no_outlet        TEXT NOT NULL,
  tanggal_awal     DATE NOT NULL,
  jumlah           NUMERIC(15,2) NOT NULL CHECK (jumlah >= 0),
  dibuat_oleh      UUID DEFAULT auth.uid(),
  dibuat_oleh_nama TEXT,
  updated_at       TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (no_outlet, tanggal_awal)
);

ALTER TABLE public.lm_bayar_manual ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "lm_bayar_manual authenticated" ON public.lm_bayar_manual;
CREATE POLICY "lm_bayar_manual authenticated" ON public.lm_bayar_manual
  FOR ALL TO authenticated USING (true) WITH CHECK (true);
