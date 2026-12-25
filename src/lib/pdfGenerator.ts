import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  amountInWordsINR,
  formatGstBps,
  formatIndianDate,
  formatINRPdf,
} from './money.ts';
import {
  PAYMENT_MODE_LABELS,
  type Invoice,
  type InvoiceItem,
  type Payment,
  type VehicleUnit,
} from '../types/database.ts';

export type InvoiceCopyLabel =
  | 'ORIGINAL FOR RECIPIENT'
  | 'DUPLICATE FOR TRANSPORTER'
  | 'TRIPLICATE FOR SUPPLIER';

export const INVOICE_COPIES: InvoiceCopyLabel[] = [
  'ORIGINAL FOR RECIPIENT',
  'DUPLICATE FOR TRANSPORTER',
  'TRIPLICATE FOR SUPPLIER',
];

export interface PdfLayoutSection {
  copy: InvoiceCopyLabel;
  name: string;
  page: number;
  startY: number;
  endY: number;
}

export interface PdfGenerationResult {
  doc: jsPDF;
  totalPages: number;
  copyPageCounts: number[];
  sections: PdfLayoutSection[];
}

async function loadImageAsDataUrl(
  url: string,
): Promise<{ dataUrl: string; w: number; h: number } | null> {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return null;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    const imgUrl = URL.createObjectURL(blob);
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = imgUrl;
    });
    const canvas = document.createElement('canvas');
    const maxDim = 320;
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    URL.revokeObjectURL(imgUrl);
    return { dataUrl: canvas.toDataURL('image/png'), w: canvas.width, h: canvas.height };
  } catch {
    return null;
  }
}

/** Split an item's retail unit list into bounded chunks so a single row never overflows an A4 page. */
function chunkUnits(units: VehicleUnit[], maxPerRow = 6): VehicleUnit[][] {
  if (units.length === 0) return [];
  const chunks: VehicleUnit[][] = [];
  for (let i = 0; i < units.length; i += maxPerRow) {
    chunks.push(units.slice(i, i + maxPerRow));
  }
  return chunks;
}

export async function generateInvoicePdfWithMeta(
  invoice: Invoice,
  items: InvoiceItem[],
  payments: Payment[],
  copies: InvoiceCopyLabel[] = ['ORIGINAL FOR RECIPIENT'],
): Promise<PdfGenerationResult> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth(); // 210mm
  const pageH = doc.internal.pageSize.getHeight(); // 297mm
  const margin = 10;
  const bottomFooterH = 11; // bottom border + page number strip
  const contentW = pageW - margin * 2;
  const pageLimitY = pageH - bottomFooterH;
  const headerBandH = 33.5; // top bar + logo/company/invoice header + divider
  const continuationTopY = margin + headerBandH + 2;

  const isLEV = invoice.invoice_prefix_snapshot === 'LEV-';
  const accent: [number, number, number] = isLEV ? [0, 160, 112] : [16, 144, 208];
  const accentSoft: [number, number, number] = isLEV ? [230, 246, 240] : [230, 244, 252];

  const logoSrc =
    invoice.company_logo_mode_snapshot === 'full' ? '/logo.png' : '/logo-emblem.png';
  const logo = await loadImageAsDataUrl(logoSrc);

  const sections: PdfLayoutSection[] = [];
  const copyPageCounts: number[] = [];

  const drawWatermark = () => {
    if (invoice.status !== 'cancelled') return;
    doc.saveGraphicsState();
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(58);
    doc.setTextColor(235, 160, 160);
    doc.text('CANCELLED', pageW / 2, pageH / 2, {
      align: 'center',
      angle: 35,
    });
    doc.restoreGraphicsState();
  };

  const drawPageChrome = (copyLabel: InvoiceCopyLabel) => {
    // Outer page border
    doc.setDrawColor(...accent);
    doc.setLineWidth(0.5);
    doc.rect(margin, margin, contentW, pageH - margin * 2);

    // Top banner
    doc.setFillColor(...accentSoft);
    doc.rect(margin + 0.25, margin + 0.25, contentW - 0.5, 6.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(...accent);
    doc.text('TAX INVOICE', margin + 3, margin + 4.7);
    doc.setTextColor(16, 16, 32);
    doc.setFontSize(7.5);
    doc.text(copyLabel, pageW - margin - 3, margin + 4.7, { align: 'right' });

    const hy = margin + 7.5;

    // Logo
    let textX = margin + 3.5;
    if (logo) {
      if (invoice.company_logo_mode_snapshot === 'full') {
        const lh = 19.5;
        const lw = (logo.w / logo.h) * lh;
        doc.addImage(logo.dataUrl, 'PNG', margin + 3, hy + 1, lw, lh);
        textX = margin + 3 + lw + 3;
      } else {
        const lw = 21;
        const lh = (logo.h / logo.w) * lw;
        doc.addImage(logo.dataUrl, 'PNG', margin + 3, hy + 0.8, lw, lh);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.2);
        doc.setTextColor(16, 16, 32);
        doc.text('LUCKY MOTORS', margin + 3 + lw / 2, hy + lh + 3.2, { align: 'center' });
        textX = margin + 3 + lw + 4;
      }
    }

    // Company details (left)
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11.5);
    doc.setTextColor(16, 16, 32);
    doc.text(invoice.company_name_snapshot, textX, hy + 5.5);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.6);
    const addrLines = doc.splitTextToSize(invoice.company_address_snapshot, 88);
    doc.text(addrLines.slice(0, 2), textX, hy + 9.5);
    doc.setFont('helvetica', 'bold');
    doc.text(`GSTIN: ${invoice.company_gstin_snapshot}`, textX, hy + 16);
    doc.setFont('helvetica', 'normal');
    const contactLine = [
      invoice.company_phone_snapshot ? `Ph: ${invoice.company_phone_snapshot}` : '',
      invoice.company_email_snapshot || '',
    ]
      .filter(Boolean)
      .join('  |  ');
    if (contactLine) {
      doc.text(contactLine, textX, hy + 20, { maxWidth: 88 });
    }

    // Invoice number & metadata (right)
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.text(invoice.invoice_number, pageW - margin - 3, hy + 6, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.7);
    doc.text(`Date: ${formatIndianDate(invoice.invoice_date)}`, pageW - margin - 3, hy + 10.5, {
      align: 'right',
    });
    doc.text(
      `${invoice.invoice_type.toUpperCase()} SALE  |  ${invoice.supply_type === 'intra' ? 'INTRA-STATE' : 'INTER-STATE'}`,
      pageW - margin - 3,
      hy + 14.5,
      { align: 'right' },
    );
    doc.text(
      `Place of Supply: ${invoice.place_of_supply_state} (${invoice.place_of_supply_code})`,
      pageW - margin - 3,
      hy + 18.5,
      { align: 'right' },
    );

    const dividerY = margin + headerBandH;
    doc.setDrawColor(...accent);
    doc.setLineWidth(0.4);
    doc.line(margin, dividerY, pageW - margin, dividerY);

    drawWatermark();
  };

  const stampCopyFooters = (startPage: number, endPage: number, copyLabel: InvoiceCopyLabel) => {
    const count = endPage - startPage + 1;
    const shortCopy = copyLabel.split(' ')[0];
    for (let p = startPage; p <= endPage; p++) {
      doc.setPage(p);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.setTextColor(100, 110, 120);
      doc.text(
        `${invoice.invoice_number}  ·  ${shortCopy}  ·  Page ${p - startPage + 1} of ${count}`,
        pageW - margin - 3,
        pageH - margin + 3.2 - 4,
        { align: 'right' },
      );
      doc.text(
        `${invoice.company_name_snapshot}`,
        margin + 3,
        pageH - margin + 3.2 - 4,
      );
    }
  };

  copies.forEach((copyLabel, copyIdx) => {
    if (copyIdx > 0) doc.addPage();
    const copyStartPage = doc.getNumberOfPages();
    const drawnPages = new Set<number>([copyStartPage]);

    drawPageChrome(copyLabel);
    let y = margin + headerBandH;

    const currentPage = () => doc.getNumberOfPages();

    const startNewPage = () => {
      doc.addPage();
      drawPageChrome(copyLabel);
      drawnPages.add(currentPage());
      y = continuationTopY;
    };

    const ensureSpace = (neededH: number) => {
      if (y + neededH > pageLimitY) {
        startNewPage();
      }
    };

    const recordSection = (name: string, startY: number, startPg: number) => {
      sections.push({
        copy: copyLabel,
        name,
        page: startPg,
        startY,
        endY: currentPage() === startPg ? y : pageLimitY,
      });
    };

    // --- Billed To / Shipped To (first page of each copy) ---
    const halfW = contentW / 2;
    const addrStartY = y;
    const billedName = invoice.customer_shop_name
      ? `${invoice.customer_shop_name} (${invoice.customer_name})`
      : invoice.customer_name;
    const billedLines = [
      ...doc.splitTextToSize(invoice.customer_address || '', halfW - 6),
      invoice.customer_phone ? `Ph: ${invoice.customer_phone}` : '',
      invoice.customer_gstin ? `GSTIN: ${invoice.customer_gstin}` : '',
      `State: ${invoice.place_of_supply_state} (${invoice.place_of_supply_code})`,
    ].filter(Boolean) as string[];
    const shippedLines = [
      ...doc.splitTextToSize(invoice.shipped_to_address || invoice.customer_address || '', halfW - 6),
      `State: ${invoice.place_of_supply_state} (${invoice.place_of_supply_code})`,
    ].filter(Boolean) as string[];
    const billedNameLines = doc.splitTextToSize(billedName, halfW - 6);
    const shippedNameLines = doc.splitTextToSize(invoice.shipped_to_name || billedName, halfW - 6);

    const addrH =
      Math.max(
        billedNameLines.length * 4 + billedLines.length * 3.5,
        shippedNameLines.length * 4 + shippedLines.length * 3.5,
      ) + 10;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(...accent);
    doc.text(`BILLED TO (${invoice.invoice_type.toUpperCase()})`, margin + 3, y + 4.5);
    doc.text('SHIPPED TO', margin + halfW + 3, y + 4.5);

    doc.setTextColor(16, 16, 32);
    doc.setFontSize(8.3);
    doc.text(billedNameLines, margin + 3, y + 8.5);
    doc.text(shippedNameLines, margin + halfW + 3, y + 8.5);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.3);
    doc.text(billedLines, margin + 3, y + 8.5 + billedNameLines.length * 4);
    doc.text(shippedLines, margin + halfW + 3, y + 8.5 + shippedNameLines.length * 4);

    y += addrH;
    doc.setDrawColor(180, 190, 200);
    doc.setLineWidth(0.25);
    doc.line(margin + halfW, addrStartY, margin + halfW, y);
    doc.line(margin, y, pageW - margin, y);

    // --- Line items table (multi-page with repeated header + unit chunking) ---
    const isIntra = invoice.supply_type === 'intra';
    const headRow = isIntra
      ? [['#', 'Vehicle / Particulars', 'HSN', 'Qty', 'Price\n(incl.)', 'Disc.', 'Taxable', 'GST', 'CGST', 'SGST', 'Total']]
      : [['#', 'Vehicle / Particulars', 'HSN', 'Qty', 'Price\n(incl.)', 'Disc.', 'Taxable', 'GST', 'IGST', 'Total']];

    const bodyRows: string[][] = [];
    items.forEach((it, idx) => {
      const headerDesc = [
        `${it.model_name_snapshot}${it.old_name_snapshot ? ` (${it.old_name_snapshot})` : ''}`,
        [
          it.part_code_snapshot ? `Code: ${it.part_code_snapshot}` : '',
          it.serial_no_snapshot ? `S/N: ${it.serial_no_snapshot}` : '',
          it.battery_name_snapshot,
          it.range_label_snapshot,
          it.mileage_snapshot ? `Mileage: ${it.mileage_snapshot}` : '',
          it.colour_name_snapshot,
        ]
          .filter(Boolean)
          .join(' | '),
      ]
        .filter(Boolean)
        .join('\n');

      const filledUnits = (it.units ?? []).filter(
        (u) =>
          u.chassis_no?.trim() ||
          u.motor_no?.trim() ||
          u.battery_no?.trim() ||
          u.charger_no?.trim(),
      );
      const unitChunks = filledUnits.length > 0 ? chunkUnits(filledUnits, 6) : [];

      const formatUnit = (u: VehicleUnit, num: number) =>
        `Unit ${num}: ${[
          u.chassis_no?.trim() ? `CH: ${u.chassis_no.trim()}` : '',
          u.motor_no?.trim() ? `MT: ${u.motor_no.trim()}` : '',
          u.battery_no?.trim() ? `BT: ${u.battery_no.trim()}` : '',
          u.charger_no?.trim() ? `CG: ${u.charger_no.trim()}` : '',
        ]
          .filter(Boolean)
          .join(' | ')}`;

      const firstChunkText =
        unitChunks.length > 0
          ? unitChunks[0].map((u, ui) => formatUnit(u, ui + 1)).join('\n')
          : '';

      const firstDesc = [headerDesc, firstChunkText].filter(Boolean).join('\n');
      const common = [
        String(idx + 1),
        firstDesc,
        it.hsn_sac_snapshot || '8711',
        String(it.qty),
        formatINRPdf(it.unit_price_incl_paise),
        it.discount_paise + (it.bill_discount_share_paise ?? 0) > 0
          ? formatINRPdf(it.discount_paise + (it.bill_discount_share_paise ?? 0))
          : '-',
        formatINRPdf(it.taxable_paise),
        formatGstBps(it.gst_rate_bps),
      ];
      bodyRows.push(
        isIntra
          ? [...common, formatINRPdf(it.cgst_paise), formatINRPdf(it.sgst_paise), formatINRPdf(it.line_total_incl_paise)]
          : [...common, formatINRPdf(it.igst_paise), formatINRPdf(it.line_total_incl_paise)],
      );

      // Emit continuation rows for any additional retail units beyond 6 so a single giant row never overflows a page
      for (let c = 1; c < unitChunks.length; c++) {
        const offset = c * 6;
        const contText = unitChunks[c]
          .map((u, ui) => formatUnit(u, offset + ui + 1))
          .join('\n');
        const emptyCols = isIntra ? ['', '', '', '', '', '', '', '', ''] : ['', '', '', '', '', '', '', ''];
        bodyRows.push(['', `${it.model_name_snapshot} (contd.)\n${contText}`, ...emptyCols]);
      }
    });

    const tableStartPg = currentPage();
    const tableStartY = y;

    autoTable(doc, {
      startY: y,
      margin: {
        top: margin + headerBandH + 0.5,
        bottom: bottomFooterH + 1,
        left: margin,
        right: margin,
      },
      showHead: 'everyPage',
      rowPageBreak: 'avoid',
      theme: 'grid',
      head: headRow,
      body: bodyRows,
      styles: {
        fontSize: 6.4,
        cellPadding: 1.6,
        textColor: [16, 16, 32],
        lineColor: [190, 200, 210],
        lineWidth: 0.2,
        valign: 'top',
        overflow: 'linebreak',
      },
      headStyles: {
        fillColor: accentSoft,
        textColor: [16, 16, 32],
        fontStyle: 'bold',
        halign: 'center',
        fontSize: 6.4,
      },
      columnStyles: isIntra
        ? {
            0: { halign: 'center', cellWidth: 6 },
            1: { cellWidth: 53 },
            2: { halign: 'center', cellWidth: 10 },
            3: { halign: 'center', cellWidth: 8 },
            4: { halign: 'right', cellWidth: 19 },
            5: { halign: 'right', cellWidth: 15 },
            6: { halign: 'right', cellWidth: 19 },
            7: { halign: 'center', cellWidth: 9 },
            8: { halign: 'right', cellWidth: 16 },
            9: { halign: 'right', cellWidth: 16 },
            10: { halign: 'right', cellWidth: 19, fontStyle: 'bold' },
          }
        : {
            0: { halign: 'center', cellWidth: 6 },
            1: { cellWidth: 61 },
            2: { halign: 'center', cellWidth: 11 },
            3: { halign: 'center', cellWidth: 8 },
            4: { halign: 'right', cellWidth: 20 },
            5: { halign: 'right', cellWidth: 16 },
            6: { halign: 'right', cellWidth: 20 },
            7: { halign: 'center', cellWidth: 10 },
            8: { halign: 'right', cellWidth: 18 },
            9: { halign: 'right', cellWidth: 20, fontStyle: 'bold' },
          },
      didDrawPage: (data) => {
        // Draw repeated page border + header on every new page added by autoTable
        const pg = data.pageNumber;
        if (!drawnPages.has(pg)) {
          drawnPages.add(pg);
          drawPageChrome(copyLabel);
        }
      },
    });

    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 3;
    recordSection('items', tableStartY, tableStartPg);

    // --- Totals, Amount in Words & Payment Details (never overlap!) ---
    const leftW = contentW * 0.56;
    const rightX = margin + leftW + 3;
    const rightW = contentW - leftW - 6;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    const wordsLines = doc.splitTextToSize(amountInWordsINR(invoice.grand_total_paise), leftW - 4);
    const payTexts = payments.map((p) => {
      const extra =
        p.mode === 'bajaj_finance'
          ? ` (DP: ${formatINRPdf(p.down_payment_paise)}, Fin: ${formatINRPdf(p.financed_amount_paise)}${p.loan_reference ? `, Loan: ${p.loan_reference}` : ''})`
          : p.reference
            ? ` (Ref: ${p.reference})`
            : '';
      return doc.splitTextToSize(
        `${formatIndianDate(p.payment_date)} - ${PAYMENT_MODE_LABELS[p.mode]}: ${formatINRPdf(p.amount_paise)}${extra}`,
        leftW - 4,
      );
    });
    const payLineCount = payTexts.reduce((s, arr) => s + arr.length, 0);

    const totRows: Array<[string, string, boolean?]> = [
      ['Gross Total (incl. GST)', formatINRPdf(invoice.items_gross_paise)],
    ];
    if (invoice.items_discount_paise > 0) {
      totRows.push(['Item Discount', `- ${formatINRPdf(invoice.items_discount_paise)}`]);
    }
    if ((invoice.bill_discount_paise ?? 0) > 0) {
      totRows.push(['Bill Discount', `- ${formatINRPdf(invoice.bill_discount_paise)}`]);
    }
    totRows.push(['Taxable Value', formatINRPdf(invoice.taxable_total_paise)]);
    if (isIntra) {
      totRows.push(['CGST', formatINRPdf(invoice.cgst_total_paise)]);
      totRows.push(['SGST', formatINRPdf(invoice.sgst_total_paise)]);
    } else {
      totRows.push(['IGST', formatINRPdf(invoice.igst_total_paise)]);
    }
    totRows.push([
      'Round Off',
      `${(invoice.round_off_paise ?? 0) >= 0 ? '+' : ''}${formatINRPdf(invoice.round_off_paise ?? 0)}`,
    ]);
    totRows.push(['Grand Total', formatINRPdf(invoice.grand_total_paise), true]);
    totRows.push(['Amount Paid', formatINRPdf(invoice.amount_paid_paise)]);
    totRows.push(['Balance Due', formatINRPdf(invoice.balance_due_paise), true]);

    const leftH = 8 + wordsLines.length * 3.8 + (payTexts.length > 0 ? 7 + payLineCount * 3.6 : 0);
    const rightH = totRows.reduce((s, [, , bold]) => s + (bold ? 5.2 : 4.2), 4);
    const totalsBlockH = Math.max(leftH, rightH) + 5;

    // Keep totals summary intact on one page whenever it fits on a blank page
    if (totalsBlockH <= pageLimitY - continuationTopY) {
      ensureSpace(totalsBlockH);
    } else {
      ensureSpace(Math.max(rightH + 6, 28));
    }

    const totStartPg = currentPage();
    const totStartY = y;

    // Draw right totals column first (always stays intact on totStartPg)
    let ty = y + 3;
    totRows.forEach(([label, val, bold]) => {
      doc.setFont('helvetica', bold ? 'bold' : 'normal');
      doc.setFontSize(bold ? 8.4 : 7.5);
      doc.setTextColor(16, 16, 32);
      if (label === 'Grand Total') {
        doc.setFillColor(...accentSoft);
        doc.rect(rightX - 1, ty - 3.3, rightW + 2, 4.8, 'F');
      }
      doc.text(label, rightX, ty);
      doc.text(val, rightX + rightW, ty, { align: 'right' });
      ty += bold ? 5.2 : 4.2;
    });

    // Draw left amount in words + payments
    let ly = y + 3;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(100, 110, 120);
    doc.text('AMOUNT IN WORDS', margin + 3, ly);
    ly += 4;
    doc.setTextColor(16, 16, 32);
    doc.setFontSize(8);
    doc.text(wordsLines, margin + 3, ly);
    ly += wordsLines.length * 3.8 + 3;

    if (payTexts.length > 0) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.2);
      doc.setTextColor(...accent);
      doc.text('PAYMENT DETAILS', margin + 3, ly);
      ly += 3.8;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.1);
      doc.setTextColor(16, 16, 32);
      for (const lineArr of payTexts) {
        const lh = lineArr.length * 3.5 + 0.8;
        if (currentPage() === totStartPg && ly + lh <= pageLimitY) {
          doc.text(lineArr, margin + 3, ly);
          ly += lh;
        } else {
          // Spill extra payments safely onto next page
          y = Math.max(ty, ly);
          ensureSpace(lh + 4);
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(7.1);
          doc.setTextColor(16, 16, 32);
          doc.text(lineArr, margin + 3, y);
          y += lh;
          ly = y;
          ty = y;
        }
      }
    }

    y = Math.max(ty, ly) + 2;
    recordSection('totals', totStartY, totStartPg);
    doc.setDrawColor(180, 190, 200);
    doc.setLineWidth(0.25);
    doc.line(margin, y, pageW - margin, y);
    y += 4;
    if (y > pageLimitY) startNewPage();

    // --- Warranty per item (skip lines with 0/0 warranty; flows cleanly line-by-line) ---
    const uniqueModelWarranties = Array.from(
      new Map(
        items
          .filter((it) => it.battery_warranty_months_snapshot > 0 || it.charger_warranty_months_snapshot > 0)
          .map((it) => {
            const isVehicle = (it.line_type ?? 'vehicle') === 'vehicle';
            const line = isVehicle
              ? `${it.model_name_snapshot}: Battery ${it.battery_warranty_months_snapshot} months, Charger ${it.charger_warranty_months_snapshot} months`
              : `${it.model_name_snapshot}: Warranty ${it.battery_warranty_months_snapshot} months`;
            return [`${it.model_name_snapshot}|${line}`, line];
          }),
      ).values(),
    );
    if (uniqueModelWarranties.length > 0) {
      ensureSpace(10);
      const warStartPg = currentPage();
      const warStartY = y;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.4);
      doc.setTextColor(...accent);
      doc.text('WARRANTY (PER ITEM)', margin + 3, y);
      y += 3.8;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.1);
      doc.setTextColor(16, 16, 32);
      for (const wLine of uniqueModelWarranties) {
        const wrapped = doc.splitTextToSize(`• ${wLine}`, contentW - 6);
        const h = wrapped.length * 3.5 + 0.5;
        ensureSpace(h);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.1);
        doc.setTextColor(16, 16, 32);
        doc.text(wrapped, margin + 3, y);
        y += h;
      }
      recordSection('warranty', warStartY, warStartPg);
      y += 2.5;
      if (y > pageLimitY) startNewPage();
    }

    // --- Terms & Conditions (flows cleanly line-by-line across pages!) ---
    const termsW = contentW * 0.62 - 4;
    const bankX = margin + contentW * 0.64;
    const bankW = contentW * 0.34;
    const bankLines = [
      invoice.company_bank_name_snapshot ? `Bank: ${invoice.company_bank_name_snapshot}` : '',
      invoice.company_bank_account_snapshot ? `A/C: ${invoice.company_bank_account_snapshot}` : '',
      invoice.company_bank_ifsc_snapshot ? `IFSC: ${invoice.company_bank_ifsc_snapshot}` : '',
      invoice.company_bank_branch_snapshot ? `Branch: ${invoice.company_bank_branch_snapshot}` : '',
      invoice.company_upi_snapshot ? `UPI: ${invoice.company_upi_snapshot}` : '',
    ].filter(Boolean);
    const hasQr = Boolean(invoice.company_upi_qr_snapshot);
    const qrSize = 23;
    const bankTextWrapped = bankLines.flatMap((l) => doc.splitTextToSize(l, bankW));
    const bankBlockH =
      bankLines.length > 0 || hasQr
        ? 4.5 + bankTextWrapped.length * 3.5 + (hasQr ? qrSize + 6 : 0) + 2
        : 0;

    // Pre-split all terms lines preserving manual newlines
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.0);
    const termsParagraphs = (invoice.terms_text || '-').split(/\r?\n/);
    const termsLines: string[] = [];
    for (const para of termsParagraphs) {
      if (!para.trim()) {
        termsLines.push('');
      } else {
        termsLines.push(...doc.splitTextToSize(para, termsW));
      }
    }

    // Reserve at least heading + 2 lines (and Bank box height if placing side-by-side)
    ensureSpace(Math.max(12, Math.min(bankBlockH, 46)));
    const termsStartPg = currentPage();
    const termsStartY = y;

    const placeBankBesideTerms = bankBlockH > 0 && y + bankBlockH <= pageLimitY;
    const bankTopY = y;

    // Draw Bank/UPI box beside terms if it fits cleanly on this page
    if (placeBankBesideTerms) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.4);
      doc.setTextColor(...accent);
      doc.text('BANK / UPI DETAILS', bankX, bankTopY);
      let by = bankTopY + 4;
      if (bankTextWrapped.length > 0) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.0);
        doc.setTextColor(16, 16, 32);
        doc.text(bankTextWrapped, bankX, by);
        by += bankTextWrapped.length * 3.5 + 1.5;
      }
      if (hasQr) {
        try {
          const qrFormat = invoice.company_upi_qr_snapshot.startsWith('data:image/jpeg')
            ? 'JPEG'
            : 'PNG';
          doc.addImage(invoice.company_upi_qr_snapshot, qrFormat, bankX, by, qrSize, qrSize);
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(6);
          doc.setTextColor(80, 90, 100);
          doc.text('Scan to Pay via UPI', bankX + qrSize / 2, by + qrSize + 2.8, {
            align: 'center',
          });
        } catch {
          // ignore malformed QR image so PDF still renders cleanly
        }
      }
      recordSection('bank', bankTopY, termsStartPg);
    }

    // Draw Terms & Conditions line by line, auto-breaking cleanly across pages
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.4);
    doc.setTextColor(...accent);
    doc.text('TERMS & CONDITIONS', margin + 3, y);
    y += 4;
    for (const tLine of termsLines) {
      const lineH = tLine === '' ? 2.2 : 3.4;
      if (y + lineH > pageLimitY) {
        startNewPage();
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.2);
        doc.setTextColor(...accent);
        doc.text('TERMS & CONDITIONS (contd.)', margin + 3, y);
        y += 4;
      }
      if (tLine !== '') {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.0);
        doc.setTextColor(16, 16, 32);
        doc.text(tLine, margin + 3, y);
      }
      y += lineH;
    }

    // Ensure y moves past the side-by-side Bank/UPI box so nothing below overlaps it!
    if (placeBankBesideTerms && currentPage() === termsStartPg) {
      y = Math.max(y, bankTopY + bankBlockH);
    }
    recordSection('terms', termsStartY, termsStartPg);
    y += 3;
    if (y > pageLimitY) startNewPage();

    // If Bank/UPI didn't fit beside Terms, render it as its own clean block below
    if (bankBlockH > 0 && !placeBankBesideTerms) {
      ensureSpace(bankBlockH);
      const bPg = currentPage();
      const bStartY = y;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.4);
      doc.setTextColor(...accent);
      doc.text('BANK / UPI DETAILS', margin + 3, y);
      y += 4;
      if (bankTextWrapped.length > 0) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.0);
        doc.setTextColor(16, 16, 32);
        doc.text(bankTextWrapped, margin + 3, y);
        y += bankTextWrapped.length * 3.5 + 1.5;
      }
      if (hasQr) {
        try {
          const qrFormat = invoice.company_upi_qr_snapshot.startsWith('data:image/jpeg')
            ? 'JPEG'
            : 'PNG';
          doc.addImage(invoice.company_upi_qr_snapshot, qrFormat, margin + 3, y, qrSize, qrSize);
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(6);
          doc.setTextColor(80, 90, 100);
          doc.text('Scan to Pay via UPI', margin + 3 + qrSize / 2, y + qrSize + 2.8, {
            align: 'center',
          });
          y += qrSize + 5;
        } catch {
          // ignore malformed QR image
        }
      }
      recordSection('bank', bStartY, bPg);
      y += 2;
      if (y > pageLimitY) startNewPage();
    }

    // --- Cancelled reason banner (never overlaps terms or signatures) ---
    if (invoice.status === 'cancelled' && invoice.cancel_reason) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.8);
      const cLines = doc.splitTextToSize(
        `CANCELLED${invoice.cancelled_at ? ` (${formatIndianDate(invoice.cancelled_at)})` : ''}: ${invoice.cancel_reason}`,
        contentW - 10,
      );
      const ch = cLines.length * 3.8 + 4.5;
      ensureSpace(ch + 3);
      doc.setFillColor(254, 226, 226);
      doc.rect(margin + 3, y, contentW - 6, ch, 'F');
      doc.setTextColor(153, 27, 27);
      doc.text(cLines, margin + 5, y + 4.2);
      y += ch + 3;
    }

    // --- Signatures block (always intact, never overlaps anything above!) ---
    const sigBlockH = 22;
    ensureSpace(sigBlockH);
    const sigPg = currentPage();
    // Anchor neatly near bottom if room remains, otherwise directly below last content
    const sigTopY = Math.max(y + 2, pageLimitY - sigBlockH);
    const sigLineY = sigTopY + 15;

    doc.setDrawColor(90, 100, 110);
    doc.setLineWidth(0.25);
    doc.line(margin + 5, sigLineY, margin + 55, sigLineY);
    doc.line(pageW - margin - 60, sigLineY, pageW - margin - 5, sigLineY);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(16, 16, 32);
    doc.text('Customer Signature', margin + 30, sigLineY + 4, { align: 'center' });
    doc.text(`For ${invoice.company_name_snapshot}`, pageW - margin - 32.5, sigTopY + 4, {
      align: 'center',
    });
    doc.text('Authorised Signatory', pageW - margin - 32.5, sigLineY + 4, { align: 'center' });
    y = sigLineY + 6;
    recordSection('signatures', sigTopY, sigPg);

    const copyEndPage = currentPage();
    copyPageCounts.push(copyEndPage - copyStartPage + 1);
    stampCopyFooters(copyStartPage, copyEndPage, copyLabel);
  });

  return {
    doc,
    totalPages: doc.getNumberOfPages(),
    copyPageCounts,
    sections,
  };
}

export async function generateInvoicePdf(
  invoice: Invoice,
  items: InvoiceItem[],
  payments: Payment[],
  copies: InvoiceCopyLabel[] = ['ORIGINAL FOR RECIPIENT'],
): Promise<jsPDF> {
  const result = await generateInvoicePdfWithMeta(invoice, items, payments, copies);
  return result.doc;
}

export async function downloadInvoicePdf(
  invoice: Invoice,
  items: InvoiceItem[],
  payments: Payment[],
  copies: InvoiceCopyLabel[],
): Promise<void> {
  const doc = await generateInvoicePdf(invoice, items, payments, copies);
  const suffix = copies.length === 3 ? 'all-copies' : copies[0].toLowerCase().split(' ')[0];
  doc.save(`${invoice.invoice_number}-${suffix}.pdf`);
}

export async function shareInvoicePdf(
  invoice: Invoice,
  items: InvoiceItem[],
  payments: Payment[],
  copies: InvoiceCopyLabel[],
): Promise<'shared' | 'downloaded'> {
  const doc = await generateInvoicePdf(invoice, items, payments, copies);
  const fileName = `${invoice.invoice_number}.pdf`;
  const blob = doc.output('blob');
  const file = new File([blob], fileName, { type: 'application/pdf' });

  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.canShare === 'function' &&
    navigator.canShare({ files: [file] })
  ) {
    try {
      await navigator.share({
        title: `Tax Invoice ${invoice.invoice_number}`,
        text: `${invoice.company_name_snapshot} — Tax Invoice ${invoice.invoice_number} for ${invoice.customer_name} (${formatINRPdf(invoice.grand_total_paise)})`,
        files: [file],
      });
      return 'shared';
    } catch (err) {
      if ((err as DOMException)?.name === 'AbortError') return 'shared';
    }
  }

  doc.save(fileName);
  return 'downloaded';
}
