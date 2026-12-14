import type { ImportReport } from '@nexus/shared/browser';

/**
 * Builds the bulk import audit PDF. jsPDF is loaded only when someone asks for
 * the PDF, so it is not part of the main bundle (issue L10).
 */
export async function downloadImportPdf(report: ImportReport, adminName: string): Promise<void> {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const reportId = `REP-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const header = () => `Nexus IT Audit Report | ID: ${reportId} | Page ${doc.getNumberOfPages()}`;

  doc.setFontSize(20).setFont('helvetica', 'bold').setTextColor(15, 23, 42).text('NEXUS IT | ENTERPRISE ERP', 14, 20);
  doc.setFontSize(12).setFont('helvetica', 'normal').setTextColor(100, 116, 139).text('ASSET REGISTRY: BULK IMPORT AUDIT REPORT', 14, 27);
  doc.setFontSize(9).setTextColor(0, 0, 0);
  doc.text(`Report ID: ${reportId}`, 14, 40);
  doc.text(`Date Generated: ${new Date().toLocaleString()}`, 14, 45);
  doc.text(`Authorized Admin: ${adminName}`, 14, 50);
  doc.setFont('helvetica', 'bold').text('EXECUTIVE SUMMARY', 14, 60);
  doc.setFont('helvetica', 'normal').text(`Total Rows Processed: ${report.total}`, 14, 66);
  doc.setTextColor(16, 185, 129).text(`Successfully Imported: ${report.successCount}`, 14, 71);
  doc.setTextColor(244, 63, 94).text(`Rejected Rows: ${report.rejected.length} (need correcting)`, 14, 76);

  let y = 85;
  const drawHeader = (pageNumber: number, always: boolean) => {
    if (!always && pageNumber <= 1) return;
    doc.setFontSize(8).setTextColor(150).text(header(), 14, 10);
  };
  const tableEnd = () => (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y;

  if (report.rejected.length > 0) {
    doc.setFontSize(11).setFont('helvetica', 'bold').setTextColor(15, 23, 42).text('PART 1: REJECTED ROWS', 14, y);
    autoTable(doc, {
      startY: y + 4,
      head: [['CSV Row', 'Reason', 'Row Data']],
      body: report.rejected.map((r) => [String(r.row), r.reason, r.data]),
      theme: 'grid',
      styles: { fontSize: 8, cellPadding: 2, textColor: [40, 40, 40] },
      headStyles: { fillColor: [244, 63, 94], textColor: [255, 255, 255], fontStyle: 'bold' },
      margin: { top: 20, bottom: 20 },
      didDrawPage: (d) => drawHeader(d.pageNumber, false),
    });
    y = tableEnd() + 15;
  }

  if (report.successful.length > 0) {
    if (y > 260) {
      doc.addPage();
      y = 20;
    }
    doc.setFontSize(11).setFont('helvetica', 'bold').setTextColor(15, 23, 42).text('PART 2: IMPORTED UNITS', 14, y);
    autoTable(doc, {
      startY: y + 4,
      head: [['CSV Row', 'Unit', 'Serial Number', 'Service Tag']],
      body: report.successful.map((s) => [String(s.row), `${s.brand} ${s.model}`, s.serial, s.tag]),
      theme: 'striped',
      styles: { fontSize: 8, cellPadding: 1.5, textColor: [40, 40, 40] },
      headStyles: { fillColor: [44, 44, 44], textColor: [255, 255, 255], fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [248, 250, 252] },
      margin: { top: 20, bottom: 20 },
      didDrawPage: (d) => drawHeader(d.pageNumber, false),
    });
  }

  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFontSize(7).setTextColor(150).text('End of Report | Confidential.', 14, 285);
  }
  doc.save(`Nexus_Import_Audit_${new Date().toISOString().slice(0, 10)}.pdf`);
}
