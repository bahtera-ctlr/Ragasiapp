/**
 * Waktu dari database disimpan dalam UTC tanpa penanda zona ("2026-12-19T01:54:46").
 * Tanpa "Z", browser mengiranya jam lokal sehingga tampil 7 jam lebih awal dari WIB.
 */
export function waktuDb(s: string | null | undefined): Date {
  if (!s) return new Date();
  return new Date(/T\d/.test(s) && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(s) ? `${s}Z` : s);
}
