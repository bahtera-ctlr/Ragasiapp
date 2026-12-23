import { jsPDF, GState } from 'jspdf';
import { jenisOrderDariItems, LABEL_ORDER_PROMO } from './promo';

interface InvoiceItem {
  product_name?: string;
  nama_barang?: string;
  name?: string;
  customName?: string;
  qty?: number;
  quantity?: number;
  price?: number;
  harga?: number;
  customPrice?: number;
  discount?: number;
  subtotal?: number;
  product?: { name?: string; price?: number };
  [key: string]: unknown;
}

interface InvoiceForPDF {
  id: string;
  order_id?: string;
  items?: InvoiceItem[] | string | unknown;
  amount?: number;
  released_at?: string;
  order_created_at?: string;
  created_at?: string;
  status?: string;
  faktur_number?: string;
  faktur_officer_name?: string;
  pb?: boolean;
  outlet?: {
    name?: string;
    me?: string;
    nio?: string;
    NIO?: string;
    cluster?: string;
    top_hari?: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export function parseInvoiceItemsForPDF(invoice: InvoiceForPDF): InvoiceItem[] {
  if (!invoice?.items) return [];
  if (Array.isArray(invoice.items)) return invoice.items as InvoiceItem[];
  if (typeof invoice.items === 'string') {
    try { return JSON.parse(invoice.items); } catch { return []; }
  }
  return [];
}

export function formatOrderIdForPDF(orderId?: string): string {
  if (!orderId) return 'N/A';
  return orderId.slice(0, 8).toUpperCase();
}

export function formatDateForPDF(dateString?: string): string {
  if (!dateString) return '-';
  return new Date(dateString).toLocaleDateString('id-ID', {
    day: '2-digit', month: 'long', year: 'numeric',
  });
}

/** Invoice yang belum di-release keuangan (masih draft / posted) */
export function isBelumRelease(invoice: { status?: string }): boolean {
  return invoice.status === 'draft' || invoice.status === 'posted';
}

export function generateInvoicePDF(invoice: InvoiceForPDF): void {
  const items = parseInvoiceItemsForPDF(invoice);
  if (!items || items.length === 0) {
    alert('Invoice ini belum memiliki detail barang. Pastikan order sudah berisi item.');
    return;
  }

  try {
    const outlet = invoice.outlet || {};
    const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const pageWidth  = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const margin       = 14;
    const contentWidth = pageWidth - margin * 2;

    const PRIMARY   = [15,  98, 254] as const;
    const RED       = [220, 38,  38] as const;
    const GRAY_D    = [30,  30,  30] as const;
    const GRAY_M    = [110, 110, 110] as const;
    const LINE      = [200, 200, 200] as const;

    const rp       = (n: number) => `Rp ${n.toLocaleString('id-ID')}`;
    const setColor = (...c: readonly [number,number,number]) => pdf.setTextColor(c[0], c[1], c[2]);
    const setFill  = (...c: readonly [number,number,number]) => pdf.setFillColor(c[0], c[1], c[2]);
    const setDraw  = (...c: readonly [number,number,number]) => pdf.setDrawColor(c[0], c[1], c[2]);
    const hline = (yy: number, w = 0.2, c: readonly [number,number,number] = LINE) => {
      setDraw(...c); pdf.setLineWidth(w);
      pdf.line(margin, yy, margin + contentWidth, yy);
    };

    // ── KOP (ringkas, tanpa blok warna) ──────────────────────────
    let y = 10;
    try {
      pdf.addImage('/logo.png', 'PNG', margin, y, 10, 10);
    } catch { /* logo optional */ }

    setColor(...PRIMARY);
    pdf.setFontSize(12); pdf.setFont('helvetica', 'bold');
    pdf.text('PT. RAGASI', margin + 12, y + 4.5);
    setColor(...GRAY_M);
    pdf.setFontSize(7); pdf.setFont('helvetica', 'normal');
    pdf.text('Distributor Produk Farmasi & Kesehatan', margin + 12, y + 8.5);

    setColor(...GRAY_D);
    pdf.setFontSize(13); pdf.setFont('helvetica', 'bold');
    pdf.text('INVOICE', pageWidth - margin, y + 4.5, { align: 'right' });
    setColor(...GRAY_M);
    pdf.setFontSize(7); pdf.setFont('helvetica', 'normal');
    pdf.text('Dokumen Serah Terima Logistik', pageWidth - margin, y + 8.5, { align: 'right' });

    y += 12;
    hline(y, 0.5, PRIMARY);

    // ── STATUS "BELUM RELEASE" (satu baris tipis) ────────────────
    const belumRelease = isBelumRelease(invoice);
    if (belumRelease) {
      y += 1.5;
      setFill(254, 226, 226);
      pdf.rect(margin, y, contentWidth, 5.5, 'F');
      setColor(...RED);
      pdf.setFontSize(8); pdf.setFont('helvetica', 'bold');
      pdf.text('STATUS: BELUM RELEASE', margin + 2, y + 3.9);
      pdf.setFontSize(7); pdf.setFont('helvetica', 'normal');
      pdf.text('Menunggu persetujuan keuangan - isi & harga masih dapat berubah', pageWidth - margin - 2, y + 3.9, { align: 'right' });
      y += 5.5;
    }

    // ── INFO (dua kolom teks, tanpa kotak) ───────────────────────
    y += 5;
    const promo = jenisOrderDariItems(invoice.items);
    const statusOrder = promo ? LABEL_ORDER_PROMO[promo] : invoice.pb ? 'PB (Promo Bundling)' : 'Regular';

    setColor(...GRAY_M);
    pdf.setFontSize(6.5); pdf.setFont('helvetica', 'bold');
    pdf.text('KEPADA', margin, y);
    setColor(...GRAY_D);
    pdf.setFontSize(10); pdf.setFont('helvetica', 'bold');
    pdf.text(String(outlet.name || '-'), margin, y + 4.5);

    const leftRows: [string, string][] = [
      ['NIO', String(outlet.NIO || outlet.nio || '-')],
      ['ME', String(outlet.me || '-')],
      ['Cluster', String(outlet.cluster || '-')],
      ['Tempo', outlet.top_hari != null ? `${outlet.top_hari} hari` : '-'],
      ['Status', statusOrder],
    ];
    // 2 kolom kecil di kiri: NIO/ME/Cluster  |  Tempo/Status
    pdf.setFontSize(7.5);
    leftRows.forEach(([label, value], i) => {
      const col = i < 3 ? 0 : 1;
      const row = i < 3 ? i : i - 3;
      const lx = margin + col * 45;
      const ly = y + 9 + row * 4;
      setColor(...GRAY_M); pdf.setFont('helvetica', 'normal');
      pdf.text(label, lx, ly);
      setColor(...GRAY_D); pdf.setFont('helvetica', 'bold');
      pdf.text(`: ${value}`, lx + 13, ly);
    });

    const rightRows: [string, string][] = [
      ['No. Faktur', invoice.faktur_number || '-'],
      ['No. Order',  formatOrderIdForPDF(invoice.order_id)],
      ['Tgl. Order', formatDateForPDF(invoice.released_at || invoice.order_created_at || invoice.created_at)],
      ['Fakturis',   invoice.faktur_officer_name || '-'],
    ];
    const rx = margin + contentWidth - 62;
    rightRows.forEach(([label, value], i) => {
      const ly = y + 1 + i * 4.5;
      setColor(...GRAY_M); pdf.setFont('helvetica', 'normal');
      pdf.text(label, rx, ly);
      setColor(...GRAY_D); pdf.setFont('helvetica', 'bold');
      pdf.text(String(value), pageWidth - margin, ly, { align: 'right' });
    });

    y += 9 + 2 * 4 + 4;

    // ── TABEL ────────────────────────────────────────────────────
    // No(7) | Nama Barang(85) | Qty(12) | Harga(26) | Diskon(16) | Subtotal(sisa)
    const COL = {
      no:       { x: margin,        w: 7  },
      name:     { x: margin + 7,    w: 85 },
      qty:      { x: margin + 92,   w: 12 },
      price:    { x: margin + 104,  w: 26 },
      discount: { x: margin + 130,  w: 16 },
      sub:      { x: margin + 146,  w: contentWidth - 146 },
    };
    const HEAD_H = 6;
    const LINE_H = 3.6;

    const drawTableHeader = (yy: number) => {
      setFill(239, 244, 255);
      pdf.rect(margin, yy, contentWidth, HEAD_H, 'F');
      hline(yy, 0.4, PRIMARY);
      hline(yy + HEAD_H, 0.4, PRIMARY);
      setColor(...PRIMARY);
      pdf.setFontSize(7.5); pdf.setFont('helvetica', 'bold');
      const ty = yy + 4.1;
      pdf.text('No',          COL.no.x + 1,                    ty);
      pdf.text('Nama Barang', COL.name.x + 1,                  ty);
      pdf.text('Qty',         COL.qty.x + COL.qty.w,           ty, { align: 'right' });
      pdf.text('Harga',       COL.price.x + COL.price.w,       ty, { align: 'right' });
      pdf.text('Diskon',      COL.discount.x + COL.discount.w, ty, { align: 'right' });
      pdf.text('Subtotal',    COL.sub.x + COL.sub.w,           ty, { align: 'right' });
      return yy + HEAD_H;
    };

    y = drawTableHeader(y);

    let total = 0;
    items.forEach((item, idx) => {
      const itemName = item.product_name || item.nama_barang || item.name || item.customName || item.product?.name || '-';
      const qty      = item.qty || item.quantity || 0;
      const price    = item.price || item.harga || item.product?.price || item.customPrice || 0;
      // Diskon tersimpan sebagai PERSEN sesuai aturan cluster (mis. 7,5 / 12,5 / 20)
      const discount = Number(item.discount || 0);
      const subtotal = item.subtotal ?? qty * price * (1 - discount / 100);
      total += subtotal;

      pdf.setFontSize(7.5); pdf.setFont('helvetica', 'normal');
      const nameLines = pdf.splitTextToSize(String(itemName), COL.name.w - 2);
      const rowH = nameLines.length * LINE_H + 1.6;

      if (y + rowH > pageHeight - 14) {
        pdf.addPage();
        y = drawTableHeader(12);
        pdf.setFontSize(7.5); pdf.setFont('helvetica', 'normal');
      }

      const ty = y + 3.6;
      setColor(...GRAY_D);
      pdf.text(`${idx + 1}`, COL.no.x + 1, ty);
      nameLines.forEach((line: string, li: number) => {
        pdf.text(line, COL.name.x + 1, ty + li * LINE_H);
      });
      pdf.text(`${qty}`,  COL.qty.x + COL.qty.w,     ty, { align: 'right' });
      pdf.text(rp(price), COL.price.x + COL.price.w, ty, { align: 'right' });

      if (discount > 0) {
        setColor(...RED);
        pdf.text(`${discount.toLocaleString('id-ID')}%`, COL.discount.x + COL.discount.w, ty, { align: 'right' });
      } else {
        setColor(...GRAY_M);
        pdf.text('-', COL.discount.x + COL.discount.w, ty, { align: 'right' });
      }

      setColor(...GRAY_D);
      pdf.setFont('helvetica', 'bold');
      pdf.text(rp(subtotal), COL.sub.x + COL.sub.w, ty, { align: 'right' });

      hline(y + rowH, 0.1, [225, 225, 225]);
      y += rowH;
    });

    // ── TOTAL ────────────────────────────────────────────────────
    if (y + 8 > pageHeight - 14) { pdf.addPage(); y = 12; }
    hline(y, 0.4, PRIMARY);
    setColor(...GRAY_M);
    pdf.setFontSize(7.5); pdf.setFont('helvetica', 'normal');
    pdf.text(`${items.length} item`, margin + 1, y + 4.8);
    setColor(...PRIMARY);
    pdf.setFontSize(10); pdf.setFont('helvetica', 'bold');
    pdf.text('TOTAL', COL.price.x + COL.price.w, y + 5, { align: 'right' });
    pdf.text(rp(total), COL.sub.x + COL.sub.w, y + 5, { align: 'right' });
    y += 7;
    hline(y, 0.4, PRIMARY);

    // ── TANDA TANGAN (tanpa kotak) ───────────────────────────────
    y += 7;
    const SIG_H = 20;
    if (y + SIG_H > pageHeight - 10) { pdf.addPage(); y = 14; }

    const sigColW = contentWidth / 3;
    const sigLabels = ['Dibuat Oleh', 'Diperiksa Oleh', 'Diterima Oleh'];
    sigLabels.forEach((label, si) => {
      const cx = margin + si * sigColW + sigColW / 2;
      setColor(...GRAY_M);
      pdf.setFontSize(7.5); pdf.setFont('helvetica', 'normal');
      pdf.text(label, cx, y, { align: 'center' });
      setDraw(...GRAY_M); pdf.setLineWidth(0.2);
      pdf.line(cx - 22, y + 16, cx + 22, y + 16);
    });

    // ── FOOTER (teks kecil + nomor halaman) ──────────────────────
    const pages = pdf.getNumberOfPages();
    for (let pg = 1; pg <= pages; pg++) {
      pdf.setPage(pg);
      setColor(160, 160, 160);
      pdf.setFontSize(6.5); pdf.setFont('helvetica', 'normal');
      pdf.text('PT. RAGASI - Dokumen ini dicetak secara otomatis oleh sistem', margin, pageHeight - 6);
      pdf.text(`Hal ${pg}/${pages}`, pageWidth - margin, pageHeight - 6, { align: 'right' });

      // Watermark samar untuk invoice yang belum release
      if (belumRelease) {
        pdf.saveGraphicsState();
        pdf.setGState(new GState({ opacity: 0.1 }));
        setColor(...RED);
        pdf.setFontSize(60); pdf.setFont('helvetica', 'bold');
        pdf.text('BELUM RELEASE', pageWidth / 2, pageHeight / 2 + 20, { align: 'center', angle: 35 });
        pdf.restoreGraphicsState();
      }
    }

    const fakturLabel = invoice.faktur_number || formatOrderIdForPDF(invoice.order_id);
    const fileName = `${belumRelease ? 'BELUM_RELEASE_' : ''}FAKTUR_${(outlet.name || 'OUTLET').toString().replace(/\s+/g, '_')}_${fakturLabel}.pdf`;
    pdf.save(fileName);
  } catch (err) {
    console.error('Error generating PDF:', err);
    alert('Gagal membuat PDF invoice.');
  }
}
