import crypto from 'node:crypto';
import mammoth from 'mammoth';
import * as XLSX from 'xlsx';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type {
  BoundingBox,
  DocumentCategory,
  DocumentPage,
  EvidenceChunk,
  SourceKind,
  TranscriptSegment,
  UncertainFlag,
} from '../src/types/caseleaf.ts';

const WATERMARK_PATTERNS = [
  /scanned\s+(with|by)\s+camscanner/i,
  /camscanner/i,
  /adobe\s+scan/i,
  /tapscanner/i,
  /internal\s+draft\s+copy\s*[-—]*\s*do\s+not\s+distribute/i,
  /watermark\s*[:\-].*$/i,
  /^[-_=*~]{6,}$/,
  /^\s*page\s+\d+\s+of\s+\d+\s*$/i,
  /^\s*confidential\s*$/i,
];

const SIGNATURE_NOISE_PATTERNS = [
  /\[illegible\s+scribble\]/i,
  /\/s\/\s*_{2,}/i,
  /^\s*x\s*_{4,}\s*$/i,
  /^\s*_{6,}\s*$/,
];

export function detectSourceKind(filename: string, mimeType: string): SourceKind {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.pdf') || mimeType === 'application/pdf') return 'pdf';
  if (lower.endsWith('.docx') || lower.endsWith('.doc')) return 'docx';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'md';
  if (lower.endsWith('.txt')) return 'txt';
  if (lower.endsWith('.csv') || lower.endsWith('.xlsx') || lower.endsWith('.xls')) return 'spreadsheet';
  if (/\.(png|jpe?g|webp)$/.test(lower) || mimeType.startsWith('image/')) return 'image';
  if (/\.(mp3|wav|m4a)$/.test(lower) || mimeType.startsWith('audio/')) return 'audio';
  if (/\.(mp4|webm)$/.test(lower) || mimeType.startsWith('video/')) return 'video';
  return 'txt';
}

export function classifyDocumentCategory(title: string, sampleText: string): DocumentCategory {
  const combined = `${title} ${sampleText.slice(0, 2500)}`.toLowerCase();
  if (/(act,?\s*\d{4}|section\s+\d+|gazette|statute|ordinance|rules,?\s*\d{4}|bharatiya|ipc|crpc|cpc)/.test(combined)) {
    return 'legislation';
  }
  if (/(high\s+court|supreme\s+court|hon'ble|coram|petitioner|respondent|appellant|judgment|order\s+dated)/.test(combined)) {
    return 'judgment';
  }
  if (/(agreement|addendum|mou|memorandum\s+of\s+understanding|lease|indenture|contract|clause\s+\d+|whereas)/.test(combined)) {
    return 'agreement';
  }
  if (/(email|letter|notice\s+dated|dear\s+sir|dear\s+madam|transcript|call\s+recording|minutes\s+of)/.test(combined)) {
    return 'correspondence';
  }
  if (/(challan|invoice|receipt|ledger|balance\s+sheet|annexure|exhibit|bill\s+no)/.test(combined)) {
    return 'evidence';
  }
  return 'case_record';
}

export function cleanNoisyText(rawText: string, repeatedLines: Set<string> = new Set()): {
  cleanedText: string;
  suppressedNoise: string[];
  qualityScore: number;
  uncertainFlags: UncertainFlag[];
  isSigned: boolean | null;
} {
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  const suppressedNoise: string[] = [];
  const keptLines: string[] = [];
  const uncertainFlags: UncertainFlag[] = [];

  for (const originalLine of lines) {
    const trimmed = originalLine.trim();
    if (!trimmed) {
      keptLines.push('');
      continue;
    }

    if (repeatedLines.has(trimmed.toLowerCase()) && trimmed.length < 110) {
      suppressedNoise.push(`Repeated header/footer: ${trimmed.slice(0, 60)}`);
      continue;
    }

    if (WATERMARK_PATTERNS.some((re) => re.test(trimmed))) {
      suppressedNoise.push(`Watermark/scan artifact: ${trimmed.slice(0, 60)}`);
      continue;
    }

    if (SIGNATURE_NOISE_PATTERNS.some((re) => re.test(trimmed))) {
      suppressedNoise.push(`Signature line artifact: ${trimmed.slice(0, 60)}`);
      continue;
    }

    // Drop isolated broken OCR glyph fragments like "| ~ ^ _"
    const alnumCount = (trimmed.match(/[a-zA-Z0-9\u0900-\u097F]/g) || []).length;
    if (trimmed.length >= 3 && alnumCount / trimmed.length < 0.25 && !/[₹$€%()]/.test(trimmed)) {
      suppressedNoise.push(`Broken OCR fragment: ${trimmed.slice(0, 40)}`);
      continue;
    }

    keptLines.push(trimmed);
  }

  const cleanedText = keptLines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // Detect uncertain / smudged entities, missing prices, dates, or unsigned status
  const missingPriceMatches = cleanedText.match(/(?:rs\.?|inr|₹)\s*(?:_{2,}|\?{2,}|\[?\s*tbd\s*\]?|\[?\s*blank\s*\]?|\[?\s*missing\s*\]?)/gi);
  if (missingPriceMatches) {
    for (const m of missingPriceMatches.slice(0, 4)) {
      uncertainFlags.push({
        kind: 'missing_price',
        text: m,
        note: 'Rate or amount is blank/unspecified in the document. Do not assume or guess a price.',
      });
    }
  }

  const smudgedMatches = cleanedText.match(/\S*(?:\?{2,}|\[unclear[^\]]*\]|\[smudged[^\]]*\]|\[illegible[^\]]*\])\S*/gi);
  if (smudgedMatches) {
    for (const m of smudgedMatches.slice(0, 5)) {
      const kind = /\d/.test(m) || /rs|₹|inr/i.test(m) ? 'amount' : 'ocr_noise';
      uncertainFlags.push({
        kind,
        text: m,
        note: 'Low-confidence OCR reading — review against original scan before relying on it.',
      });
    }
  }

  if (/\b(?:cold[- ]chain|surcharge|additional\s+fee)\b[\s\S]{0,80}\b(?:to\s+be\s+mutually\s+agreed|tbd|unspecified|blank|not\s+specified)\b/i.test(cleanedText)) {
    uncertainFlags.push({
      kind: 'missing_price',
      text: 'Mutually agreed / unspecified surcharge',
      note: 'Pricing term is left open or unspecified — cannot state a binding figure.',
    });
  }

  // Careful signature assessment: NEVER infer a document was signed
  let isSigned: boolean | null = null;
  if (/\b(?:unsigned|not\s+signed|draft\s+—\s+for\s+discussion|signature\s+pending|execution\s+copy\s*\(unsigned\)|awaiting\s+signatures?)\b/i.test(rawText)) {
    isSigned = false;
    uncertainFlags.push({
      kind: 'signature',
      text: 'Unsigned / draft document',
      note: 'Document explicitly appears unsigned or in draft form. Do not treat proposals as binding obligations.',
    });
  } else if (/\b(?:duly\s+executed\s+and\s+signed|signed\s+on\s+\d{1,2}\s+\w+\s+\d{4}|digitally\s+signed\s+by)\b/i.test(cleanedText)) {
    isSigned = true;
  }

  // Compute readable quality score
  const rawLen = rawText.trim().length || 1;
  const weirdChars = (rawText.match(/[~^|`<>]/g) || []).length;
  const ratioPenalty = Math.min(0.45, (weirdChars / rawLen) * 5);
  const uncertaintyPenalty = Math.min(0.25, uncertainFlags.length * 0.06);
  const lengthPenalty = rawText.trim().length < 40 ? 0.35 : 0;
  const qualityScore = Math.max(0.15, Math.min(1, Number((1 - ratioPenalty - uncertaintyPenalty - lengthPenalty).toFixed(3))));

  return {
    cleanedText,
    suppressedNoise: Array.from(new Set(suppressedNoise)).slice(0, 12),
    qualityScore,
    uncertainFlags,
    isSigned,
  };
}

function findRepeatedHeadersFooters(pagesText: string[]): Set<string> {
  if (pagesText.length < 2) return new Set();
  const counts = new Map<string, number>();
  for (const page of pagesText) {
    const uniqueLines = new Set(
      page
        .split(/\r?\n/)
        .map((l) => l.trim().toLowerCase())
        .filter((l) => l.length > 5 && l.length < 110),
    );
    for (const line of uniqueLines) {
      counts.set(line, (counts.get(line) || 0) + 1);
    }
  }
  const threshold = Math.max(2, Math.ceil(pagesText.length * 0.65));
  const repeated = new Set<string>();
  for (const [line, count] of counts.entries()) {
    if (count >= threshold) repeated.add(line);
  }
  return repeated;
}

export async function extractPdfPages(buffer: Buffer): Promise<{
  pages: Array<{ pageNumber: number; text: string; needsVision: boolean }>;
  isScannedLikely: boolean;
}> {
  // Use pdfjs-dist legacy build safely in Node without workers
  const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const uint8 = new Uint8Array(buffer);
  const loadingTask = pdfjsLib.getDocument({
    data: uint8,
    useSystemFonts: true,
    disableFontFace: true,
  });
  const doc = await loadingTask.promise;
  const pages: Array<{ pageNumber: number; text: string; needsVision: boolean }> = [];
  let lowTextCount = 0;

  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    const lines: string[] = [];
    let currentY: number | null = null;
    let lineBuf: string[] = [];

    for (const item of content.items as Array<{ str?: string; transform?: number[] }>) {
      if (!item || typeof item.str !== 'string') continue;
      const y = item.transform ? Math.round(item.transform[5]) : 0;
      if (currentY !== null && Math.abs(y - currentY) > 5) {
        if (lineBuf.length) lines.push(lineBuf.join(' ').trim());
        lineBuf = [];
      }
      currentY = y;
      if (item.str.trim()) lineBuf.push(item.str);
    }
    if (lineBuf.length) lines.push(lineBuf.join(' ').trim());
    const text = lines.join('\n').trim();
    const needsVision = text.length < 40 || (text.match(/[]/g) || []).length > 3;
    if (needsVision) lowTextCount++;
    pages.push({ pageNumber: i, text, needsVision });
  }

  return {
    pages,
    isScannedLikely: pages.length > 0 && lowTextCount / pages.length >= 0.5,
  };
}

export async function extractDocumentContent(params: {
  sourceKind: SourceKind;
  buffer: Buffer;
  filename: string;
}): Promise<{
  rawPages: Array<{ pageNumber: number; rawText: string; segments?: TranscriptSegment[] }>;
  isScannedLikely: boolean;
}> {
  const { sourceKind, buffer } = params;

  if (sourceKind === 'pdf' || sourceKind === 'scanned_pdf') {
    const extracted = await extractPdfPages(buffer);
    return {
      rawPages: extracted.pages.map((p) => ({
        pageNumber: p.pageNumber,
        rawText: p.text,
      })),
      isScannedLikely: extracted.isScannedLikely,
    };
  }

  if (sourceKind === 'docx') {
    const res = await mammoth.extractRawText({ buffer });
    const fullText = (res.value || '').trim();
    const chunks = splitIntoPseudoPages(fullText, 2600);
    return {
      rawPages: chunks.map((rawText, idx) => ({ pageNumber: idx + 1, rawText })),
      isScannedLikely: false,
    };
  }

  if (sourceKind === 'spreadsheet') {
    const wb = XLSX.read(buffer, { type: 'buffer' });
    const rawPages: Array<{ pageNumber: number; rawText: string }> = [];
    wb.SheetNames.forEach((sheetName, idx) => {
      const sheet = wb.Sheets[sheetName];
      const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false });
      rawPages.push({
        pageNumber: idx + 1,
        rawText: `Sheet: ${sheetName}\n${csv}`.trim(),
      });
    });
    return {
      rawPages: rawPages.length ? rawPages : [{ pageNumber: 1, rawText: '' }],
      isScannedLikely: false,
    };
  }

  if (sourceKind === 'image') {
    return {
      rawPages: [{ pageNumber: 1, rawText: '' }],
      isScannedLikely: true,
    };
  }

  if (sourceKind === 'audio' || sourceKind === 'video') {
    return {
      rawPages: [{ pageNumber: 1, rawText: '' }],
      isScannedLikely: false,
    };
  }

  const text = buffer.toString('utf8').trim();
  const pseudoPages = splitIntoPseudoPages(text, 2800);
  return {
    rawPages: pseudoPages.map((rawText, idx) => ({ pageNumber: idx + 1, rawText })),
    isScannedLikely: false,
  };
}

function splitIntoPseudoPages(text: string, charsPerPage: number): string[] {
  if (!text) return [''];
  if (text.length <= charsPerPage) return [text];
  const paragraphs = text.split(/\n{2,}/);
  const pages: string[] = [];
  let current = '';
  for (const para of paragraphs) {
    if (current && current.length + para.length + 2 > charsPerPage) {
      pages.push(current.trim());
      current = para;
    } else {
      current = current ? `${current}\n\n${para}` : para;
    }
  }
  if (current.trim()) pages.push(current.trim());
  return pages.length ? pages : [text];
}

export function buildDocumentPages(params: {
  sourceId: string;
  caseId: string;
  versionNumber: number;
  rawPages: Array<{
    pageNumber: number;
    rawText: string;
    method?: DocumentPage['extractionMethod'];
    segments?: TranscriptSegment[];
  }>;
}): { pages: DocumentPage[]; overallSigned: boolean | null; hasUncertainFields: boolean } {
  const repeated = findRepeatedHeadersFooters(params.rawPages.map((p) => p.rawText));
  let overallSigned: boolean | null = null;
  let hasUncertainFields = false;

  const pages: DocumentPage[] = params.rawPages.map((rp) => {
    const cleaned = cleanNoisyText(rp.rawText, repeated);
    if (cleaned.isSigned === false) overallSigned = false;
    else if (cleaned.isSigned === true && overallSigned === null) overallSigned = true;
    if (cleaned.uncertainFlags.length > 0) hasUncertainFields = true;

    return {
      id: crypto.randomUUID(),
      sourceId: params.sourceId,
      caseId: params.caseId,
      versionNumber: params.versionNumber,
      pageNumber: rp.pageNumber,
      rawText: rp.rawText,
      cleanedText: cleaned.cleanedText,
      extractionMethod: rp.method || 'native',
      qualityScore: cleaned.qualityScore,
      suppressedNoise: cleaned.suppressedNoise,
      uncertainFlags: cleaned.uncertainFlags,
      segments: rp.segments,
      needsReview: cleaned.uncertainFlags.length > 0 || cleaned.qualityScore < 0.72,
      createdAt: new Date().toISOString(),
    };
  });

  return { pages, overallSigned, hasUncertainFields };
}

export function chunkDocumentPages(params: {
  sourceId: string;
  sourceTitle: string;
  caseId: string;
  versionNumber: number;
  documentCategory: DocumentCategory;
  jurisdiction: string;
  relevantDate: string | null;
  pages: DocumentPage[];
}): EvidenceChunk[] {
  const chunks: EvidenceChunk[] = [];
  let globalIdx = 0;

  for (const page of params.pages) {
    // Handle timestamped audio/video transcripts cleanly
    if (page.segments && page.segments.length > 0) {
      for (const seg of page.segments) {
        chunks.push({
          id: crypto.randomUUID(),
          sourceId: params.sourceId,
          sourceTitle: params.sourceTitle,
          caseId: params.caseId,
          versionNumber: params.versionNumber,
          chunkIndex: globalIdx++,
          pageNumber: page.pageNumber,
          sectionHeading: `Transcript (${formatTimestamp(seg.startSec)})`,
          clauseRef: `${seg.speaker} @ ${formatTimestamp(seg.startSec)}`,
          documentCategory: params.documentCategory,
          jurisdiction: params.jurisdiction,
          relevantDate: params.relevantDate,
          content: `${seg.speaker}: ${seg.text}`.trim(),
          rawContent: seg.text,
          startOffset: 0,
          endOffset: seg.text.length,
          timestampStartSec: seg.startSec,
          timestampEndSec: seg.endSec,
          isActive: true,
        });
      }
      continue;
    }

    const text = page.cleanedText || page.rawText;
    if (!text.trim()) continue;

    // Split carefully along clauses/paragraphs while preserving provisos with their parent clause
    const paragraphs = text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
    let buffer = '';
    let bufferStart = 0;
    let cursor = 0;
    let currentHeading = `Page ${page.pageNumber}`;
    let currentClause = '';

    const flush = (endOffset: number, approxIdx: number, totalParas: number) => {
      const content = buffer.trim();
      if (!content) return;
      const yStart = Math.min(0.82, Math.max(0.08, (approxIdx / Math.max(1, totalParas)) * 0.72 + 0.08));
      const bbox: BoundingBox = {
        x: 0.06,
        y: Number(yStart.toFixed(3)),
        w: 0.88,
        h: 0.14,
      };
      chunks.push({
        id: crypto.randomUUID(),
        sourceId: params.sourceId,
        sourceTitle: params.sourceTitle,
        caseId: params.caseId,
        versionNumber: params.versionNumber,
        chunkIndex: globalIdx++,
        pageNumber: page.pageNumber,
        sectionHeading: currentHeading,
        clauseRef: currentClause,
        documentCategory: params.documentCategory,
        jurisdiction: params.jurisdiction,
        relevantDate: params.relevantDate,
        content,
        rawContent: content,
        startOffset: bufferStart,
        endOffset,
        bbox,
        isActive: true,
      });
    };

    for (let i = 0; i < paragraphs.length; i++) {
      const p = paragraphs[i];
      const headingMatch = p.match(/^((?:Clause|Section|Article|Schedule|Annexure|Rule|Part)\s+[0-9A-Za-z.()\-]+[^\n]{0,70})/i);
      const isProviso = /^(?:provided\s+(?:that|further|always)|explanation\s*:|exception\s*:|subject\s+to)/i.test(p);

      if (headingMatch && !isProviso) {
        if (buffer.trim()) {
          flush(cursor, Math.max(0, i - 1), paragraphs.length);
          buffer = '';
        }
        currentHeading = headingMatch[1].trim().slice(0, 80);
        const refMatch = currentHeading.match(/^(?:Clause|Section|Article|Schedule|Annexure|Rule)\s+[0-9A-Za-z.()\-]+/i);
        currentClause = refMatch ? refMatch[0] : '';
        bufferStart = cursor;
        buffer = p;
      } else if (!isProviso && buffer.length + p.length > 1050 && buffer.trim()) {
        flush(cursor, Math.max(0, i - 1), paragraphs.length);
        bufferStart = cursor;
        buffer = p;
      } else {
        buffer = buffer ? `${buffer}\n\n${p}` : p;
      }
      cursor += p.length + 2;
    }

    if (buffer.trim()) {
      flush(cursor, paragraphs.length - 1, paragraphs.length);
    }
  }

  return chunks;
}

export function formatTimestamp(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

/**
 * Generates crisp real PDF binaries via pdf-lib for the fictional Indian sample case
 * so PDF.js renders real multi-page PDFs with clickable text highlights right out of the box.
 */
export async function generateSamplePdfBuffer(params: {
  title: string;
  subtitle: string;
  pages: string[];
  watermark?: string;
}): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const pageWidth = 595.28; // A4
  const pageHeight = 841.89;
  const marginX = 52;
  const maxWidth = pageWidth - marginX * 2;

  for (let pIdx = 0; pIdx < params.pages.length; pIdx++) {
    const page = pdfDoc.addPage([pageWidth, pageHeight]);
    let y = pageHeight - 54;

    if (params.watermark) {
      page.drawText(params.watermark, {
        x: 130,
        y: 430,
        size: 38,
        font: bold,
        color: rgb(0.86, 0.87, 0.86),
        opacity: 0.45,
      });
    }

    page.drawText(params.title, {
      x: marginX,
      y,
      size: 14,
      font: bold,
      color: rgb(0.08, 0.23, 0.16),
    });
    y -= 18;
    page.drawText(params.subtitle, {
      x: marginX,
      y,
      size: 9.5,
      font,
      color: rgb(0.35, 0.42, 0.38),
    });
    y -= 14;
    page.drawLine({
      start: { x: marginX, y },
      end: { x: pageWidth - marginX, y },
      thickness: 0.75,
      color: rgb(0.75, 0.8, 0.77),
    });
    y -= 24;

    const paragraphs = params.pages[pIdx].split('\n');
    for (const rawLine of paragraphs) {
      const line = rawLine.trim();
      if (!line) {
        y -= 10;
        continue;
      }
      const isHeading = /^(Clause|Section|Annexure|Schedule|DELIVERY|DRAFT|NOTE:|SIGNATURES)/i.test(line);
      const activeFont = isHeading ? bold : font;
      const size = isHeading ? 10.5 : 10;
      const wrapped = wrapTextLines(line, activeFont, size, maxWidth);
      for (const wLine of wrapped) {
        if (y < 64) break;
        page.drawText(wLine, {
          x: marginX,
          y,
          size,
          font: activeFont,
          color: rgb(0.11, 0.15, 0.13),
        });
        y -= 15;
      }
    }

    page.drawText(`Page ${pIdx + 1} of ${params.pages.length}`, {
      x: marginX,
      y: 30,
      size: 8.5,
      font,
      color: rgb(0.45, 0.5, 0.47),
    });
  }

  const bytes = await pdfDoc.save();
  return Buffer.from(bytes);
}

function wrapTextLines(
  text: string,
  font: { widthOfTextAtSize: (t: string, s: number) => number },
  size: number,
  maxWidth: number,
): string[] {
  const words = text.replace(/₹/g, 'INR ').replace(/[^\x20-\x7E]/g, ' ').split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}
