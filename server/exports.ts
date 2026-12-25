import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import {
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  TextRun,
} from 'docx';
import type { CitationItem } from '../src/types/caseleaf.ts';

function sanitizePdfText(text: string): string {
  return text
    .replace(/₹/g, 'INR ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x20-\x7E]/g, ' ');
}

export async function exportReportPdf(params: {
  caseTitle: string;
  matterNumber: string;
  reportTitle: string;
  content: string;
  citations: CitationItem[];
  gaps?: string[];
}): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const pageWidth = 595.28;
  const pageHeight = 841.89;
  const margin = 50;
  const maxWidth = pageWidth - margin * 2;

  let page = doc.addPage([pageWidth, pageHeight]);
  let y = pageHeight - 54;

  const newPage = () => {
    page = doc.addPage([pageWidth, pageHeight]);
    y = pageHeight - 54;
  };

  const drawWrapped = (text: string, size: number, f: typeof font, color = rgb(0.11, 0.16, 0.13), gap = 14) => {
    const clean = sanitizePdfText(text);
    if (!clean.trim()) {
      y -= 8;
      return;
    }
    const words = clean.split(/\s+/);
    let line = '';
    for (const w of words) {
      const candidate = line ? `${line} ${w}` : w;
      if (f.widthOfTextAtSize(candidate, size) <= maxWidth) {
        line = candidate;
      } else {
        if (y < 60) newPage();
        page.drawText(line, { x: margin, y, size, font: f, color });
        y -= gap;
        line = w;
      }
    }
    if (line) {
      if (y < 60) newPage();
      page.drawText(line, { x: margin, y, size, font: f, color });
      y -= gap;
    }
  };

  drawWrapped('CASELEAF AI — LEGAL RESEARCH REPORT', 9, bold, rgb(0.08, 0.23, 0.16), 14);
  drawWrapped(params.reportTitle, 16, bold, rgb(0.08, 0.15, 0.12), 20);
  drawWrapped(
    `Matter: ${params.caseTitle}${params.matterNumber ? ` (${params.matterNumber})` : ''} | Generated: ${new Date().toLocaleDateString('en-IN')}`,
    9.5,
    font,
    rgb(0.35, 0.42, 0.38),
    18,
  );

  page.drawLine({
    start: { x: margin, y: y + 6 },
    end: { x: pageWidth - margin, y: y + 6 },
    thickness: 0.8,
    color: rgb(0.71, 0.58, 0.29),
  });
  y -= 10;

  for (const para of params.content.split(/\n/)) {
    const clean = para.replace(/^#{1,4}\s*/, '').replace(/\*\*/g, '');
    if (para.startsWith('#')) {
      y -= 4;
      drawWrapped(clean, 12, bold, rgb(0.08, 0.23, 0.16), 17);
    } else {
      drawWrapped(clean, 10, font, rgb(0.11, 0.16, 0.13), 14);
    }
  }

  if (params.gaps && params.gaps.length > 0) {
    y -= 10;
    drawWrapped('Identified Evidence Gaps & Uncertainties', 12, bold, rgb(0.53, 0.42, 0.17), 16);
    for (const g of params.gaps) {
      drawWrapped(`- ${g}`, 9.5, font, rgb(0.25, 0.28, 0.26), 13);
    }
  }

  if (params.citations.length > 0) {
    y -= 12;
    drawWrapped('Verified References', 12, bold, rgb(0.08, 0.23, 0.16), 16);
    for (const c of params.citations) {
      drawWrapped(
        `[${c.citationIndex}] ${c.sourceTitle} (v${c.sourceVersion}, p. ${c.pageNumber}) — ${c.claimCategory}`,
        9.5,
        bold,
        rgb(0.08, 0.23, 0.16),
        13,
      );
      drawWrapped(`"${c.exactQuote}"`, 9, font, rgb(0.32, 0.38, 0.35), 12);
      y -= 4;
    }
  }

  const saved = await doc.save();
  return Buffer.from(saved);
}

export async function exportReportDocx(params: {
  caseTitle: string;
  matterNumber: string;
  reportTitle: string;
  content: string;
  citations: CitationItem[];
  gaps?: string[];
}): Promise<Buffer> {
  const children: Paragraph[] = [
    new Paragraph({
      children: [
        new TextRun({
          text: 'CASELEAF AI — LEGAL RESEARCH REPORT',
          bold: true,
          color: '143A2A',
          size: 18,
        }),
      ],
      spacing: { after: 100 },
    }),
    new Paragraph({
      text: params.reportTitle,
      heading: HeadingLevel.HEADING_1,
      spacing: { after: 120 },
    }),
    new Paragraph({
      children: [
        new TextRun({
          text: `Matter: ${params.caseTitle}${params.matterNumber ? ` (${params.matterNumber})` : ''} · Generated: ${new Date().toLocaleDateString('en-IN')}`,
          color: '52635A',
          size: 20,
        }),
      ],
      spacing: { after: 240 },
    }),
  ];

  for (const line of params.content.split(/\n/)) {
    const trimmed = line.trim();
    if (!trimmed) {
      children.push(new Paragraph({ text: '', spacing: { after: 80 } }));
      continue;
    }
    if (trimmed.startsWith('##')) {
      children.push(
        new Paragraph({
          text: trimmed.replace(/^#+\s*/, ''),
          heading: HeadingLevel.HEADING_2,
          spacing: { before: 160, after: 80 },
        }),
      );
    } else {
      children.push(
        new Paragraph({
          children: [new TextRun({ text: trimmed.replace(/\*\*/g, ''), size: 22 })],
          spacing: { after: 100 },
        }),
      );
    }
  }

  if (params.gaps && params.gaps.length > 0) {
    children.push(
      new Paragraph({
        text: 'Evidence Gaps & Uncertainties',
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 200, after: 80 },
      }),
    );
    for (const g of params.gaps) {
      children.push(new Paragraph({ text: `• ${g}`, spacing: { after: 60 } }));
    }
  }

  if (params.citations.length > 0) {
    children.push(
      new Paragraph({
        text: 'Verified References',
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 240, after: 100 },
      }),
    );
    for (const c of params.citations) {
      children.push(
        new Paragraph({
          children: [
            new TextRun({
              text: `[${c.citationIndex}] ${c.sourceTitle} (v${c.sourceVersion}, p. ${c.pageNumber}) — ${c.claimCategory}`,
              bold: true,
              color: '143A2A',
              size: 20,
            }),
          ],
          spacing: { after: 40 },
        }),
      );
      children.push(
        new Paragraph({
          children: [
            new TextRun({
              text: `"${c.exactQuote}"`,
              italics: true,
              color: '52635A',
              size: 19,
            }),
          ],
          spacing: { after: 120 },
        }),
      );
    }
  }

  const doc = new Document({ sections: [{ children }] });
  return await Packer.toBuffer(doc);
}
