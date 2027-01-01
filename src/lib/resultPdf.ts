import { jsPDF } from 'jspdf';
import type { ExamAttempt } from '../types/portal';

export interface GenerateResultPdfParams {
  attempt: ExamAttempt;
  instituteName: string;
  rank?: number;
  totalCandidates?: number;
  examTarget?: string;
  examSubject?: string;
  includeQuestions?: boolean;
}

function cleanPdfText(raw: unknown): string {
  const s = String(raw ?? '');
  return s
    .replace(/\$\$?/g, '')
    .replace(/\\frac\{([^}]+)\}\{([^}]+)\}/g, '($1)/($2)')
    .replace(/\\sqrt\{([^}]+)\}/g, 'sqrt($1)')
    .replace(/\\times/g, 'x')
    .replace(/\\cdot/g, '*')
    .replace(/\\pm/g, '+/-')
    .replace(/\\leq/g, '<=')
    .replace(/\\geq/g, '>=')
    .replace(/\\neq/g, '!=')
    .replace(/\\pi/g, 'pi')
    .replace(/\\theta/g, 'theta')
    .replace(/\\alpha/g, 'alpha')
    .replace(/\\beta/g, 'beta')
    .replace(/\\gamma/g, 'gamma')
    .replace(/\\Delta/g, 'Delta')
    .replace(/→|⇒/g, '->')
    .replace(/±/g, '+/-')
    .replace(/×/g, 'x')
    .replace(/÷/g, '/')
    .replace(/≤/g, '<=')
    .replace(/≥/g, '>=')
    .replace(/≠/g, '!=')
    .replace(/°/g, ' deg')
    .replace(/[–—]/g, '-')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatDateTime(iso?: string): string {
  if (!iso) return 'N/A';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function generateStudentResultPdf(params: GenerateResultPdfParams): { filename: string } {
  const {
    attempt,
    instituteName,
    rank,
    totalCandidates,
    examTarget,
    examSubject,
    includeQuestions = true,
  } = params;

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 14;
  const contentWidth = pageWidth - margin * 2;

  const finalScore = attempt.finalScore ?? attempt.autoScore ?? 0;
  const totalMarks = attempt.totalMarks || 0;
  const percentage =
    attempt.percentage ?? (totalMarks > 0 ? Math.max(0, Math.round((finalScore / totalMarks) * 100)) : 0);
  const accuracy = attempt.accuracy ?? 0;
  const correct = attempt.correctCount ?? 0;
  const incorrect = attempt.incorrectCount ?? 0;
  const skipped = attempt.unattemptedCount ?? 0;

  // Header Banner
  doc.setFillColor(0, 50, 160); // #0032A0
  doc.rect(0, 0, pageWidth, 34, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.text(cleanPdfText(instituteName || 'Examination Portal').toUpperCase(), margin, 14, {
    maxWidth: contentWidth - 48,
  });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(219, 234, 254);
  doc.text('OFFICIAL CBT EXAMINATION SCORECARD', margin, 22);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(255, 255, 255);
  doc.text(cleanPdfText(attempt.examCode || 'CBT'), pageWidth - margin, 14, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(219, 234, 254);
  doc.text(cleanPdfText(formatDateTime(attempt.submittedAt || attempt.startedAt)), pageWidth - margin, 22, {
    align: 'right',
  });

  let y = 42;

  // Student & Exam Info Card
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(margin, y, contentWidth, 34, 2, 2, 'FD');

  const col1X = margin + 4;
  const col2X = margin + contentWidth * 0.54;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text('STUDENT NAME', col1X, y + 6.5);
  doc.text('EXAMINATION', col2X, y + 6.5);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(15, 23, 42);
  doc.text(cleanPdfText(attempt.studentName || 'Student'), col1X, y + 12, { maxWidth: contentWidth * 0.48 });
  doc.text(cleanPdfText(attempt.examTitle || 'CBT Assessment'), col2X, y + 12, { maxWidth: contentWidth * 0.42 });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text('ROLL NO. / CLASS', col1X, y + 20.5);
  doc.text('RANK / STATUS', col2X, y + 20.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(30, 41, 59);
  const rollClass = `${cleanPdfText(attempt.rollNumber || attempt.studentUid?.slice(0, 10) || '-')}  |  ${cleanPdfText(
    attempt.classLevel || '-'
  )}`;
  doc.text(rollClass, col1X, y + 26, { maxWidth: contentWidth * 0.48 });

  const rankLabel = rank
    ? totalCandidates
      ? `Rank #${rank} of ${totalCandidates}`
      : `Rank #${rank}`
    : cleanPdfText(attempt.status || 'SUBMITTED');
  const metaParts = [rankLabel, examTarget ? cleanPdfText(examTarget) : '', examSubject ? cleanPdfText(examSubject) : '']
    .filter(Boolean)
    .join('  |  ');
  doc.text(metaParts, col2X, y + 26, { maxWidth: contentWidth * 0.42 });

  y += 41;

  // 4 KPI Metric Boxes
  const gap = 3;
  const boxW = (contentWidth - gap * 3) / 4;
  const kpis = [
    { label: 'FINAL SCORE', value: `${finalScore} / ${totalMarks}`, color: [0, 50, 160] as const },
    { label: 'PERCENTAGE', value: `${percentage}%`, color: [5, 150, 105] as const },
    { label: 'ACCURACY', value: `${accuracy}%`, color: [37, 99, 235] as const },
    { label: 'C / I / SKIPPED', value: `${correct} / ${incorrect} / ${skipped}`, color: [15, 23, 42] as const },
  ];

  kpis.forEach((box, idx) => {
    const bx = margin + idx * (boxW + gap);
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(bx, y, boxW, 20, 2, 2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(box.label, bx + 3.5, y + 6.5);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(box.color[0], box.color[1], box.color[2]);
    doc.text(box.value, bx + 3.5, y + 15);
  });

  y += 28;

  // Optional Question-Wise Breakdown Table
  const qResults = attempt.questionResults || [];
  if (includeQuestions && qResults.length > 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text(`Question-by-Question Performance (${qResults.length} Questions)`, margin, y);
    y += 4;

    const colWidths = [11, 20, 74, 21, 21, 21, 14]; // sums to 182mm = contentWidth
    const headers = ['Q#', 'Type', 'Question Preview', 'Student', 'Key', 'Status', 'Marks'];

    const drawTableHeader = (topY: number) => {
      doc.setFillColor(241, 245, 249);
      doc.setDrawColor(203, 213, 225);
      doc.rect(margin, topY, contentWidth, 7.5, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(51, 65, 85);
      let cx = margin;
      headers.forEach((h, i) => {
        doc.text(h, cx + 1.8, topY + 5);
        cx += colWidths[i];
      });
      return topY + 7.5;
    };

    y = drawTableHeader(y);

    qResults.forEach((qr, idx) => {
      const qPreview = cleanPdfText(qr.questionText || qr.title || `Question ${idx + 1}`).slice(0, 140);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.8);
      const wrapped = doc.splitTextToSize(qPreview, colWidths[2] - 3.5) as string[];
      const lines = wrapped.slice(0, 3);
      const rowH = Math.max(7.5, lines.length * 3.8 + 3);

      if (y + rowH > pageHeight - 18) {
        doc.addPage();
        y = 16;
        y = drawTableHeader(y);
      }

      if (idx % 2 === 1) {
        doc.setFillColor(248, 250, 252);
        doc.rect(margin, y, contentWidth, rowH, 'F');
      }
      doc.setDrawColor(226, 232, 240);
      doc.rect(margin, y, contentWidth, rowH, 'S');

      const shortType =
        qr.questionType === 'MULTI_MCQ'
          ? 'MULTI'
          : qr.questionType === 'NUMERICAL' || qr.questionType === 'INTEGER'
          ? 'INT/NUM'
          : qr.questionType === 'MATRIX'
          ? 'MATRIX'
          : qr.questionType === 'PASSAGE'
          ? 'PASSAGE'
          : 'MCQ';

      const marksStr = `${qr.marksAwarded > 0 ? `+${qr.marksAwarded}` : qr.marksAwarded}/${qr.maxMarks}`;
      const candAns = cleanPdfText(qr.candidateAnswer || '-').slice(0, 14);
      const offAns = cleanPdfText(qr.officialAnswer || '-').slice(0, 14);

      let cx = margin;
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(15, 23, 42);
      doc.text(`${idx + 1}`, cx + 1.8, y + 4.8);
      cx += colWidths[0];

      doc.setFont('helvetica', 'normal');
      doc.setTextColor(71, 85, 105);
      doc.text(shortType, cx + 1.8, y + 4.8);
      cx += colWidths[1];

      doc.setTextColor(15, 23, 42);
      doc.text(lines, cx + 1.8, y + 4.5);
      cx += colWidths[2];

      doc.text(candAns, cx + 1.8, y + 4.8);
      cx += colWidths[3];

      doc.setTextColor(5, 150, 105);
      doc.text(offAns, cx + 1.8, y + 4.8);
      cx += colWidths[4];

      if (qr.status === 'CORRECT') doc.setTextColor(5, 150, 105);
      else if (qr.status === 'INCORRECT') doc.setTextColor(220, 38, 38);
      else if (qr.status === 'OVERRIDDEN') doc.setTextColor(0, 50, 160);
      else doc.setTextColor(100, 116, 139);
      doc.setFont('helvetica', 'bold');
      doc.text(qr.status === 'UNATTEMPTED' ? 'SKIP' : qr.status, cx + 1.8, y + 4.8);
      cx += colWidths[5];

      doc.setTextColor(15, 23, 42);
      doc.text(marksStr, cx + 1.8, y + 4.8);

      y += rowH;
    });
  }

  // Footer on last page
  const footerY = Math.max(y + 10, pageHeight - 14);
  if (footerY > pageHeight - 8) {
    doc.addPage();
  }
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(148, 163, 184);
    doc.text(
      `Generated by ${cleanPdfText(instituteName || 'Portal')} | Official Digital Scorecard | Page ${p} of ${totalPages}`,
      pageWidth / 2,
      pageHeight - 7,
      { align: 'center' }
    );
  }

  const safeStudent = cleanPdfText(attempt.studentName || 'Student')
    .replace(/[^a-z0-9]+/gi, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  const safeCode = cleanPdfText(attempt.examCode || 'CBT')
    .replace(/[^a-z0-9]+/gi, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 20);
  const filename = `${safeStudent || 'Student'}_${safeCode || 'CBT'}_Scorecard.pdf`;

  doc.save(filename);
  return { filename };
}
