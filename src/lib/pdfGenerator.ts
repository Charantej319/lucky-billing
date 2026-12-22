import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  amountInWordsINR,
  formatGstBps,
  formatIndianDate,
  formatINRPdf,
} from './money';
import {
  PAYMENT_MODE_LABELS,
  type Invoice,
  type InvoiceItem,
  type Payment,
} from '../types/database';

export type InvoiceCopyLabel =
  | 'ORIGINAL FOR RECIPIENT'
  | 'DUPLICATE FOR TRANSPORTER'
  | 'TRIPLICATE FOR SUPPLIER';

export const INVOICE_COPIES: InvoiceCopyLabel[] = [
  'ORIGINAL FOR RECIPIENT',
  'DUPLICATE FOR TRANSPORTER',
  'TRIPLICATE FOR SUPPLIER',
];

async function loadImageAsDataUrl(url: string): Promise<{ dataUrl: string; w: number; h: number } | null> {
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

export async function generateInvoicePdf(
  invoice: Invoice,
  items: InvoiceItem[],
  payments: Payment[],
  copies: InvoiceCopyLabel[] = ['ORIGINAL FOR RECIPIENT'],
): Promise<jsPDF> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 10;
  const contentW = pageW - margin * 2;

  const isLEV = invoice.invoice_prefix_snapshot === 'LEV-';
  const accent: [number, number, number] = isLEV ? [0, 160, 112] : [16, 144, 208];
  const accentSoft: [number, number, number] = isLEV ? [230, 246, 240] : [230, 244, 252];

  const logoSrc = invoice.company_logo_mode_snapshot === 'full' ? '/logo.png' : '/logo-emblem.png';
  const logo = await loadImageAsDataUrl(logoSrc);

  copies.forEach((copyLabel, copyIdx) => {
    if (copyIdx > 0) doc.addPage();

    let y = margin;

    // Outer border
    doc.setDrawColor(...accent);
    doc.setLineWidth(0.5);
    doc.rect(margin, margin, contentW, pageH - margin * 2);

    // Header row
    const headerH = 29;
    doc.setFillColor(...accentSoft);
    doc.rect(margin, y, contentW, 6.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(...accent);
    doc.text('TAX INVOICE', margin + 3, y + 4.5);
    doc.setTextColor(16, 16, 32);
    doc.setFontSize(7.5);
    doc.text(copyLabel, pageW - margin - 3, y + 4.5, { align: 'right' });

    y += 7;

    // Logo
    let textX = margin + 4;
    if (logo) {
      if (invoice.company_logo_mode_snapshot === 'full') {
        const lh = 20;
        const lw = (logo.w / logo.h) * lh;
        doc.addImage(logo.dataUrl, 'PNG', margin + 3, y + 1, lw, lh);
        textX = margin + 3 + lw + 3;
      } else {
        const lw = 22;
        const lh = (logo.h / logo.w) * lw;
        doc.addImage(logo.dataUrl, 'PNG', margin + 3, y + 1, lw, lh);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.5);
        doc.setTextColor(16, 16, 32);
        doc.text('LUCKY MOTORS', margin + 3 + lw / 2, y + lh + 3.5, { align: 'center' });
        textX = margin + 3 + lw + 4;
      }
    }

    // Company details
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(16, 16, 32);
    doc.text(invoice.company_name_snapshot, textX, y + 6);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.text(invoice.company_address_snapshot, textX, y + 10.5, { maxWidth: 92 });
    doc.setFont('helvetica', 'bold');
    doc.text(`GSTIN: ${invoice.company_gstin_snapshot}`, textX, y + 15.5);
    doc.setFont('helvetica', 'normal');
    const contactLine = [
      invoice.company_phone_snapshot ? `Ph: ${invoice.company_phone_snapshot}` : '',
      invoice.company_email_snapshot || '',
    ].filter(Boolean).join('  |  ');
    if (contactLine) doc.text(contactLine, textX, y + 19.5);

    // Invoice number box on right
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.text(invoice.invoice_number, pageW - margin - 3, y + 7, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.text(`Date: ${formatIndianDate(invoice.invoice_date)}`, pageW - margin - 3, y + 11.5, { align: 'right' });
    doc.text(
      `${invoice.invoice_type.toUpperCase()} SALE  |  ${invoice.supply_type === 'intra' ? 'INTRA-STATE' : 'INTER-STATE'}`,
      pageW - margin - 3,
      y + 15.5,
      { align: 'right' },
    );
    doc.text(
      `Place of Supply: ${invoice.place_of_supply_state} (${invoice.place_of_supply_code})`,
      pageW - margin - 3,
      y + 19.5,
      { align: 'right' },
    );

    y += headerH - 3;
    doc.setDrawColor(...accent);
    doc.setLineWidth(0.4);
    doc.line(margin, y, pageW - margin, y);

    // Billed To / Shipped To two columns
    const halfW = contentW / 2;
    const addrStartY = y;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(...accent);
    doc.text(`BILLED TO (${invoice.invoice_type.toUpperCase()})`, margin + 3, y + 4.5);
    doc.text('SHIPPED TO', margin + halfW + 3, y + 4.5);

    doc.setTextColor(16, 16, 32);
    doc.setFontSize(8.5);
    const billedName = invoice.customer_shop_name
      ? `${invoice.customer_shop_name} (${invoice.customer_name})`
      : invoice.customer_name;
    doc.text(billedName, margin + 3, y + 9, { maxWidth: halfW - 6 });
    doc.text(invoice.shipped_to_name || billedName, margin + halfW + 3, y + 9, { maxWidth: halfW - 6 });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    const billedLines = [
      invoice.customer_address,
      invoice.customer_phone ? `Ph: ${invoice.customer_phone}` : '',
      invoice.customer_gstin ? `GSTIN: ${invoice.customer_gstin}` : '',
      `State: ${invoice.place_of_supply_state} (${invoice.place_of_supply_code})`,
    ].filter(Boolean);
    const shippedLines = [
      invoice.shipped_to_address || invoice.customer_address,
      `State: ${invoice.place_of_supply_state} (${invoice.place_of_supply_code})`,
    ].filter(Boolean);

    doc.text(billedLines, margin + 3, y + 13.5, { maxWidth: halfW - 6 });
    doc.text(shippedLines, margin + halfW + 3, y + 13.5, { maxWidth: halfW - 6 });

    const addrH = Math.max(24, Math.max(billedLines.length, shippedLines.length) * 4 + 12);
    y += addrH;
    doc.setDrawColor(180, 190, 200);
    doc.setLineWidth(0.25);
    doc.line(margin + halfW, addrStartY, margin + halfW, y);
    doc.line(margin, y, pageW - margin, y);

    // Line items table
    const isIntra = invoice.supply_type === 'intra';
    const headRow = isIntra
      ? [['#', 'Vehicle / Particulars', 'HSN', 'Qty', 'Price\n(incl.)', 'Disc.', 'Taxable', 'GST', 'CGST', 'SGST', 'Total']]
      : [['#', 'Vehicle / Particulars', 'HSN', 'Qty', 'Price\n(incl.)', 'Disc.', 'Taxable', 'GST', 'IGST', 'Total']];

    const bodyRows = items.map((it, idx) => {
      const descParts = [
        `${it.model_name_snapshot}${it.old_name_snapshot ? ` (${it.old_name_snapshot})` : ''}`,
        [
          it.battery_name_snapshot,
          it.range_label_snapshot,
          it.mileage_snapshot ? `Mileage: ${it.mileage_snapshot}` : '',
          it.colour_name_snapshot,
        ]
          .filter(Boolean)
          .join(' | '),
      ];
      if (invoice.invoice_type === 'retail' && it.units && it.units.length > 0) {
        it.units.forEach((u, uIdx) => {
          descParts.push(
            `Unit ${uIdx + 1}: CH: ${u.chassis_no} | MT: ${u.motor_no} | BT: ${u.battery_no} | CG: ${u.charger_no}`,
          );
        });
      }
      const desc = descParts.filter(Boolean).join('\n');
      const common = [
        String(idx + 1),
        desc,
        it.hsn_sac_snapshot || '8711',
        String(it.qty),
        formatINRPdf(it.unit_price_incl_paise),
        it.discount_paise > 0 ? formatINRPdf(it.discount_paise) : '-',
        formatINRPdf(it.taxable_paise),
        formatGstBps(it.gst_rate_bps),
      ];
      return isIntra
        ? [...common, formatINRPdf(it.cgst_paise), formatINRPdf(it.sgst_paise), formatINRPdf(it.line_total_incl_paise)]
        : [...common, formatINRPdf(it.igst_paise), formatINRPdf(it.line_total_incl_paise)];
    });

    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin },
      theme: 'grid',
      head: headRow,
      body: bodyRows,
      styles: {
        fontSize: 6.7,
        cellPadding: 1.8,
        textColor: [16, 16, 32],
        lineColor: [190, 200, 210],
        lineWidth: 0.2,
        valign: 'top',
      },
      headStyles: {
        fillColor: accentSoft,
        textColor: [16, 16, 32],
        fontStyle: 'bold',
        halign: 'center',
        fontSize: 6.6,
      },
      columnStyles: isIntra
        ? {
            0: { halign: 'center', cellWidth: 6 },
            1: { cellWidth: 52 },
            2: { halign: 'center', cellWidth: 11 },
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
            1: { cellWidth: 60 },
            2: { halign: 'center', cellWidth: 12 },
            3: { halign: 'center', cellWidth: 8 },
            4: { halign: 'right', cellWidth: 20 },
            5: { halign: 'right', cellWidth: 16 },
            6: { halign: 'right', cellWidth: 20 },
            7: { halign: 'center', cellWidth: 10 },
            8: { halign: 'right', cellWidth: 18 },
            9: { halign: 'right', cellWidth: 20, fontStyle: 'bold' },
          },
    });

    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 3;

    // Totals & Amount in Words section
    const leftW = contentW * 0.56;
    const rightX = margin + leftW + 3;
    const rightW = contentW - leftW - 6;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 110, 120);
    doc.text('AMOUNT IN WORDS', margin + 3, y + 3);
    doc.setTextColor(16, 16, 32);
    doc.setFontSize(8.2);
    doc.text(amountInWordsINR(invoice.grand_total_paise), margin + 3, y + 7.5, { maxWidth: leftW - 4 });

    // Payments list
    let payY = y + 14;
    if (payments.length > 0) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.3);
      doc.setTextColor(...accent);
      doc.text('PAYMENT DETAILS', margin + 3, payY);
      payY += 3.5;
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(16, 16, 32);
      doc.setFontSize(7.2);
      payments.forEach((p) => {
        const extra =
          p.mode === 'bajaj_finance'
            ? ` (DP: ${formatINRPdf(p.down_payment_paise)}, Fin: ${formatINRPdf(p.financed_amount_paise)}${p.loan_reference ? `, Loan: ${p.loan_reference}` : ''})`
            : p.reference
              ? ` (Ref: ${p.reference})`
              : '';
        doc.text(
          `${formatIndianDate(p.payment_date)} - ${PAYMENT_MODE_LABELS[p.mode]}: ${formatINRPdf(p.amount_paise)}${extra}`,
          margin + 3,
          payY,
          { maxWidth: leftW - 4 },
        );
        payY += 3.8;
      });
    }

    // Right totals box
    const totRows: Array<[string, string, boolean?]> = [
      ['Gross Total (incl. GST)', formatINRPdf(invoice.items_gross_paise)],
    ];
    if (invoice.items_discount_paise > 0) {
      totRows.push(['Discount', `- ${formatINRPdf(invoice.items_discount_paise)}`]);
    }
    totRows.push(['Taxable Value', formatINRPdf(invoice.taxable_total_paise)]);
    if (isIntra) {
      totRows.push(['CGST', formatINRPdf(invoice.cgst_total_paise)]);
      totRows.push(['SGST', formatINRPdf(invoice.sgst_total_paise)]);
    } else {
      totRows.push(['IGST', formatINRPdf(invoice.igst_total_paise)]);
    }
    totRows.push(['Grand Total', formatINRPdf(invoice.grand_total_paise), true]);
    totRows.push(['Amount Paid', formatINRPdf(invoice.amount_paid_paise)]);
    totRows.push(['Balance Due', formatINRPdf(invoice.balance_due_paise), true]);

    let ty = y + 3;
    totRows.forEach(([label, val, bold]) => {
      doc.setFont('helvetica', bold ? 'bold' : 'normal');
      doc.setFontSize(bold ? 8.5 : 7.6);
      doc.setTextColor(16, 16, 32);
      if (label === 'Grand Total') {
        doc.setFillColor(...accentSoft);
        doc.rect(rightX - 1, ty - 3.3, rightW + 2, 4.8, 'F');
      }
      doc.text(label, rightX, ty);
      doc.text(val, rightX + rightW, ty, { align: 'right' });
      ty += bold ? 5.2 : 4.2;
    });

    y = Math.max(payY + 2, ty + 2);
    doc.setDrawColor(180, 190, 200);
    doc.line(margin, y, pageW - margin, y);

    // Warranty per model + Terms + Bank details
    y += 4;
    const uniqueModelWarranties = Array.from(
      new Map(
        items.map((it) => [
          it.model_name_snapshot,
          `${it.model_name_snapshot}: Battery ${it.battery_warranty_months_snapshot} months, Charger ${it.charger_warranty_months_snapshot} months`,
        ]),
      ).values(),
    );

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(...accent);
    doc.text('WARRANTY (PER MODEL)', margin + 3, y);
    y += 3.8;
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(16, 16, 32);
    doc.setFontSize(7.2);
    uniqueModelWarranties.forEach((line) => {
      doc.text(`• ${line}`, margin + 3, y, { maxWidth: contentW - 6 });
      y += 3.6;
    });

    y += 2;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(...accent);
    doc.text('TERMS & CONDITIONS', margin + 3, y);
    y += 3.8;
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(16, 16, 32);
    doc.setFontSize(7.1);
    const termsLines = doc.splitTextToSize(invoice.terms_text || '-', contentW * 0.62 - 4);
    doc.text(termsLines, margin + 3, y);

    // Bank / UPI details on right
    const bankX = margin + contentW * 0.64;
    const bankLines = [
      invoice.company_bank_name_snapshot ? `Bank: ${invoice.company_bank_name_snapshot}` : '',
      invoice.company_bank_account_snapshot ? `A/C: ${invoice.company_bank_account_snapshot}` : '',
      invoice.company_bank_ifsc_snapshot ? `IFSC: ${invoice.company_bank_ifsc_snapshot}` : '',
      invoice.company_bank_branch_snapshot ? `Branch: ${invoice.company_bank_branch_snapshot}` : '',
      invoice.company_upi_snapshot ? `UPI: ${invoice.company_upi_snapshot}` : '',
    ].filter(Boolean);
    const hasQr = Boolean(invoice.company_upi_qr_snapshot);
    if (bankLines.length > 0 || hasQr) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(...accent);
      doc.text('BANK / UPI DETAILS', bankX, y - 3.8);
      let by = y;
      if (bankLines.length > 0) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.1);
        doc.setTextColor(16, 16, 32);
        doc.text(bankLines, bankX, by, { maxWidth: contentW * 0.34 });
        by += bankLines.length * 3.4 + 2;
      }
      if (hasQr) {
        try {
          const qrSize = 24;
          const qrFormat = invoice.company_upi_qr_snapshot.startsWith('data:image/jpeg') ? 'JPEG' : 'PNG';
          doc.addImage(invoice.company_upi_qr_snapshot, qrFormat, bankX, by, qrSize, qrSize);
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(6);
          doc.setTextColor(80, 90, 100);
          doc.text('Scan to Pay via UPI', bankX + qrSize / 2, by + qrSize + 2.8, { align: 'center' });
        } catch {
          // ignore malformed QR image so PDF still renders cleanly
        }
      }
    }

    // Cancelled metadata if applicable
    if (invoice.status === 'cancelled' && invoice.cancel_reason) {
      const cy = pageH - margin - 34;
      doc.setFillColor(254, 226, 226);
      doc.rect(margin + 3, cy, contentW - 6, 8, 'F');
      doc.setTextColor(153, 27, 27);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.text(
        `CANCELLED${invoice.cancelled_at ? ` (${formatIndianDate(invoice.cancelled_at)})` : ''}: ${invoice.cancel_reason}`,
        margin + 5,
        cy + 5.2,
        { maxWidth: contentW - 10 },
      );
    }

    // Signature lines at bottom of A4
    const sigY = pageH - margin - 10;
    doc.setDrawColor(90, 100, 110);
    doc.setLineWidth(0.25);
    doc.line(margin + 5, sigY, margin + 55, sigY);
    doc.line(pageW - margin - 60, sigY, pageW - margin - 5, sigY);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(16, 16, 32);
    doc.text('Customer Signature', margin + 30, sigY + 4, { align: 'center' });
    doc.text(`For ${invoice.company_name_snapshot}`, pageW - margin - 32.5, sigY - 12, { align: 'center' });
    doc.text('Authorised Signatory', pageW - margin - 32.5, sigY + 4, { align: 'center' });

    // Diagonal CANCELLED watermark across center
    if (invoice.status === 'cancelled') {
      doc.saveGraphicsState();
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(58);
      doc.setTextColor(220, 38, 38);
      doc.text('CANCELLED', pageW / 2, pageH / 2, {
        align: 'center',
        angle: 35,
      });
      doc.restoreGraphicsState();
    }
  });

  return doc;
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
      // User cancelled share sheet or unsupported
      if ((err as DOMException)?.name === 'AbortError') return 'shared';
    }
  }

  // Fallback: download PDF directly
  doc.save(fileName);
  return 'downloaded';
}
