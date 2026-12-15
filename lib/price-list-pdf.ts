import { jsPDF } from 'jspdf';

export type PriceListPdfRow = {
  nama_barang: string;
  principle: string | null;
  komposisi: string | null;
  golongan: string | null;
  poin?: number | null;
  hjr: number;
  stok: number | null;
  rate: number;
  nett: number;
};

export function generatePriceListPDF(
  clusterLabel: string,
  filterSummary: string,
  rows: PriceListPdfRow[],
  terms: { extra: string[]; general: string[] },
  /** Cluster 1: kolom pertama berisi Poin (menggantikan No). */
  showPoin = false
): void {
  if (!rows || rows.length === 0) {
    alert('Tidak ada data untuk diunduh. Sesuaikan filter terlebih dahulu.');
    return;
  }

  const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageWidth  = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const margin       = 12;
  const contentWidth = pageWidth - margin * 2;

  const PRIMARY   = [15,  98, 254] as const;
  const GRAY_D    = [30,  30,  30] as const;
  const GRAY_M    = [100, 100, 100] as const;
  const WHITE     = [255, 255, 255] as const;

  const rp       = (n: number) => `Rp ${Math.round(n).toLocaleString('id-ID')}`;
  const setColor = (...c: readonly [number, number, number]) => pdf.setTextColor(c[0], c[1], c[2]);
  const setFill  = (...c: readonly [number, number, number]) => pdf.setFillColor(c[0], c[1], c[2]);

  // ── HEADER BAND ──────────────────────────────────────────────
  setFill(...PRIMARY);
  pdf.rect(0, 0, pageWidth, 22, 'F');

  setColor(...WHITE);
  pdf.setFontSize(15);
  pdf.setFont('helvetica', 'bold');
  pdf.text('APOTEK RAGASI', margin, 10);
  pdf.setFontSize(8);
  pdf.setFont('helvetica', 'normal');
  pdf.text('Daftar Harga', margin, 16);

  pdf.setFontSize(9);
  pdf.text(new Date().toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' }), pageWidth - margin, 10, { align: 'right' });
  if (filterSummary) {
    pdf.setFontSize(8);
    pdf.text(filterSummary, pageWidth - margin, 16, { align: 'right' });
  }

  let y = 28;

  // Urutan kolom PDF: No (atau Poin untuk Cluster 1), Nama, Komposisi, Principle, Gol, HJR, Diskon, Nett, Stok
  const COL = {
    no:    { x: 0, w: showPoin ? 12 : 8 },
    nama:  { x: 0, w: 70 },
    komp:  { x: 0, w: 60 },
    princ: { x: 0, w: 34 },
    gol:   { x: 0, w: 12 },
    hjr:   { x: 0, w: 22 },
    disk:  { x: 0, w: 16 },
    nett:  { x: 0, w: 22 },
    stok:  { x: 0, w: 16 },
  };
  // Sisa lebar halaman diberikan ke kolom Komposisi
  const fixedWidth = (Object.keys(COL) as (keyof typeof COL)[]).reduce((sum, k) => sum + COL[k].w, 0);
  COL.komp.w += Math.max(0, contentWidth - fixedWidth);
  let cursor = margin;
  (Object.keys(COL) as (keyof typeof COL)[]).forEach((k) => {
    COL[k].x = cursor;
    cursor += COL[k].w;
  });

  const drawTableHeader = (yy: number) => {
    setFill(...PRIMARY);
    pdf.rect(margin, yy, contentWidth, 9, 'F');
    setColor(...WHITE);
    pdf.setFontSize(7);
    pdf.setFont('helvetica', 'bold');
    if (showPoin) pdf.text('Poin', COL.no.x + COL.no.w - 2, yy + 6, { align: 'right' });
    else pdf.text('No',          COL.no.x + 1,               yy + 6);
    pdf.text('Nama Barang', COL.nama.x + 1,              yy + 6);
    pdf.text('Komposisi',   COL.komp.x + 1,              yy + 6);
    pdf.text('Principle',   COL.princ.x + 1,             yy + 6);
    pdf.text('Gol',         COL.gol.x + 1,               yy + 6);
    pdf.text('HJR',         COL.hjr.x + COL.hjr.w - 1,   yy + 6, { align: 'right' });
    pdf.text('Diskon',      COL.disk.x + COL.disk.w - 1, yy + 6, { align: 'right' });
    pdf.text('Nett',        COL.nett.x + COL.nett.w - 1, yy + 6, { align: 'right' });
    pdf.text('Stok',        COL.stok.x + COL.stok.w - 1, yy + 6, { align: 'right' });
    return yy + 9;
  };

  y = drawTableHeader(y);

  rows.forEach((row, idx) => {
    const nameLines = pdf.splitTextToSize(row.nama_barang || '-', COL.nama.w - 2);
    const kompLines = pdf.splitTextToSize(row.komposisi || '-', COL.komp.w - 2);
    const princLines = pdf.splitTextToSize(row.principle || '-', COL.princ.w - 2);
    const lineCount = Math.max(nameLines.length, kompLines.length, princLines.length, 1);
    // Baris pertama di y + 4.5, baris berikutnya +3.6, ditambah jarak bawah
    // (rumus lama membuat komposisi 2 baris terpotong oleh baris berikutnya)
    const rowH = Math.max(4.5 + (lineCount - 1) * 3.6 + 2.2, 6.5);

    if (y + rowH > pageHeight - 14) {
      pdf.addPage();
      y = drawTableHeader(margin);
    }

    if (idx % 2 === 0) {
      setFill(248, 250, 255);
      pdf.rect(margin, y, contentWidth, rowH, 'F');
    }

    setColor(...GRAY_D);
    pdf.setFontSize(7);
    pdf.setFont('helvetica', 'normal');
    if (showPoin) {
      const poin = row.poin ? Number(row.poin).toLocaleString('id-ID') : '-';
      pdf.text(poin, COL.no.x + COL.no.w - 2, y + 4.5, { align: 'right' });
    } else {
      pdf.text(`${idx + 1}`, COL.no.x + 1, y + 4.5);
    }
    nameLines.forEach((line: string, li: number) => pdf.text(line, COL.nama.x + 1, y + 4.5 + li * 3.6));
    princLines.forEach((line: string, li: number) => pdf.text(line, COL.princ.x + 1, y + 4.5 + li * 3.6));
    kompLines.forEach((line: string, li: number) => pdf.text(line, COL.komp.x + 1, y + 4.5 + li * 3.6));
    pdf.text(row.golongan || '-', COL.gol.x + 1, y + 4.5);
    pdf.text(rp(row.hjr), COL.hjr.x + COL.hjr.w - 1, y + 4.5, { align: 'right' });
    setColor(...GRAY_M);
    pdf.text(`${row.rate}%`, COL.disk.x + COL.disk.w - 1, y + 4.5, { align: 'right' });
    setColor(...GRAY_D);
    pdf.setFont('helvetica', 'bold');
    pdf.text(rp(row.nett), COL.nett.x + COL.nett.w - 1, y + 4.5, { align: 'right' });
    pdf.setFont('helvetica', 'normal');
    const stok = row.stok ?? 0;
    if (stok <= 0) setColor(200, 40, 40); else setColor(...GRAY_D);
    pdf.text(`${stok.toLocaleString('id-ID')}`, COL.stok.x + COL.stok.w - 1, y + 4.5, { align: 'right' });
    setColor(...GRAY_D);

    y += rowH;
  });

  const totalPages = pdf.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    pdf.setPage(p);
    setColor(...GRAY_M);
    pdf.setFontSize(7);
    pdf.setFont('helvetica', 'normal');
    pdf.text(`Halaman ${p} dari ${totalPages} — ${rows.length} item`, pageWidth - margin, pageHeight - 6, { align: 'right' });
  }

  pdf.save(`daftar-harga-${clusterLabel.toLowerCase().replace(/\s+/g, '-')}-${Date.now()}.pdf`);
}
