'use client';

import { useMemo, useState } from 'react';
import { calculateSimilarity } from '@/lib/product-match';
import { normNsku, pakaiNsku, type Nsku } from '@/lib/nsku';

/**
 * Pilih NSKU untuk satu tulisan dari pesanan: pakai NSKU yang sudah ada (mis. BIOMAG PLUS)
 * atau buat NSKU baru. Tulisan itu diingat, jadi berikutnya otomatis dikenali.
 */
export default function NskuPicker({
  tulisan,
  daftar,
  onPilih,
  onBatal,
}: {
  tulisan: string;
  daftar: Nsku[];
  onPilih: (n: { id: string; nama: string }) => void;
  onBatal: () => void;
}) {
  const [nama, setNama] = useState(tulisan.trim().replace(/\s+/g, ' ').toUpperCase());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const kandidat = useMemo(() => {
    const q = nama.trim();
    const qn = normNsku(q);
    return daftar
      .map((n) => ({
        n,
        s: Math.max(calculateSimilarity(q, n.nama), calculateSimilarity(tulisan, n.nama), normNsku(n.nama).includes(qn) && qn.length >= 3 ? 80 : 0),
      }))
      .filter((x) => x.s >= 45)
      .sort((a, b) => b.s - a.s)
      .slice(0, 6)
      .map((x) => x.n);
  }, [nama, tulisan, daftar]);

  const samaPersis = daftar.find((n) => normNsku(n.nama) === normNsku(nama));

  async function pilih(p: { id: string } | { namaBaru: string }, namaTampil: string) {
    setBusy(true);
    setError(null);
    try {
      const r = await pakaiNsku(tulisan, p);
      onPilih({ id: r.id, nama: r.nama || namaTampil });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-2 border border-purple-300 bg-purple-50 rounded-lg p-2.5 space-y-2 text-gray-900">
      <p className="text-xs text-purple-800">
        NSKU untuk &ldquo;{tulisan}&rdquo; — pilih yang sudah ada supaya tidak dobel, atau buat baru.
      </p>
      {kandidat.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {kandidat.map((n) => (
            <button key={n.id} type="button" disabled={busy} onClick={() => pilih({ id: n.id }, n.nama)}
              className="text-xs px-2.5 py-1.5 rounded border border-purple-400 bg-white text-purple-800 hover:bg-purple-100 disabled:opacity-50">
              {n.nama} <span className="text-gray-500">({n.outlet} outlet)</span>
            </button>
          ))}
        </div>
      )}
      <div className="grid grid-cols-1 sm:flex gap-1.5">
        <input value={nama} onChange={(e) => setNama(e.target.value)} placeholder="Nama NSKU"
          className="flex-1 border border-gray-300 rounded-lg px-2.5 py-2 text-base sm:text-sm bg-white" />
        {samaPersis ? (
          <button type="button" disabled={busy} onClick={() => pilih({ id: samaPersis.id }, samaPersis.nama)}
            className="text-xs px-3 py-2 rounded bg-purple-600 text-white hover:bg-purple-700 disabled:opacity-50">
            Pakai {samaPersis.nama}
          </button>
        ) : (
          <button type="button" disabled={busy || !normNsku(nama)} onClick={() => pilih({ namaBaru: nama }, nama.toUpperCase())}
            className="text-xs px-3 py-2 rounded bg-purple-600 text-white hover:bg-purple-700 disabled:opacity-50">
            ➕ Buat NSKU baru
          </button>
        )}
        <button type="button" onClick={onBatal} className="text-xs px-3 py-2 rounded bg-gray-200 text-gray-700 hover:bg-gray-300">Batal</button>
      </div>
      {error && <p className="text-xs text-red-600">❌ {error}</p>}
    </div>
  );
}
