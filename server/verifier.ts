import crypto from 'node:crypto';
import type {
  CitationItem,
  ClaimCategory,
  EvidenceChunk,
  LegalSource,
  PrecisionLevel,
} from '../src/types/caseleaf.ts';

export interface ProposedClaim {
  claimText: string;
  category: ClaimCategory;
  evidenceId: string;
  exactQuote: string;
}

export interface VerificationResult {
  verifiedCitations: CitationItem[];
  rejectedClaims: Array<{ claimText: string; reason: string }>;
  gaps: string[];
}

const VALID_CATEGORIES = new Set<ClaimCategory>([
  'allegation',
  'finding',
  'obligation',
  'optional_service',
  'target',
  'proposal',
  'uncertain',
]);

function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/[^\w\s₹.,;:/%()-]/g, '')
    .trim();
}

function tokenOverlapScore(quote: string, sourceText: string): number {
  const qTokens = normalizeText(quote)
    .split(/\s+/)
    .filter((t) => t.length > 2);
  if (qTokens.length === 0) return 0;
  const srcSet = new Set(normalizeText(sourceText).split(/\s+/));
  let hits = 0;
  for (const t of qTokens) {
    if (srcSet.has(t)) hits++;
  }
  return hits / qTokens.length;
}

export function verifyProposedClaims(params: {
  caseId: string;
  claims: ProposedClaim[];
  allowedChunks: EvidenceChunk[];
  allowedSourcesById: Map<string, LegalSource>;
}): VerificationResult {
  const chunkMap = new Map<string, EvidenceChunk>();
  for (const chunk of params.allowedChunks) {
    if (chunk.caseId === params.caseId && chunk.isActive) {
      chunkMap.set(chunk.id, chunk);
    }
  }

  const verifiedCitations: CitationItem[] = [];
  const rejectedClaims: Array<{ claimText: string; reason: string }> = [];
  const gaps: string[] = [];

  for (const rawClaim of params.claims) {
    const claimText = (rawClaim.claimText || '').trim();
    const exactQuote = (rawClaim.exactQuote || '').trim();
    const evidenceId = (rawClaim.evidenceId || '').trim();

    if (!claimText || !exactQuote || !evidenceId) {
      rejectedClaims.push({
        claimText: claimText || '(empty claim)',
        reason: 'Missing evidence ID or supporting quote.',
      });
      continue;
    }

    const chunk = chunkMap.get(evidenceId);
    if (!chunk) {
      rejectedClaims.push({
        claimText,
        reason: `Evidence ID "${evidenceId}" is outside your permitted selected sources.`,
      });
      continue;
    }

    const source = params.allowedSourcesById.get(chunk.sourceId);
    if (!source || source.isDeleted || !source.approvedForAnswers) {
      rejectedClaims.push({
        claimText,
        reason: 'Referenced source has been deleted, disabled, or is not approved for answers.',
      });
      continue;
    }

    if (chunk.versionNumber !== source.currentVersion) {
      rejectedClaims.push({
        claimText,
        reason: 'Citation referenced an outdated document version.',
      });
      continue;
    }

    const haystack = chunk.content;
    let precisionLevel: PrecisionLevel = 'page_only';
    let verified = false;
    let highlightNote = '';

    if (haystack.includes(exactQuote)) {
      verified = true;
      precisionLevel = chunk.timestampStartSec !== undefined ? 'timestamp' : 'exact_text';
    } else if (normalizeText(haystack).includes(normalizeText(exactQuote))) {
      verified = true;
      precisionLevel = chunk.timestampStartSec !== undefined ? 'timestamp' : 'normalized_match';
      highlightNote = 'Matched after ignoring line breaks and spacing differences.';
    } else {
      const overlap = tokenOverlapScore(exactQuote, haystack);
      if (overlap >= 0.78 && exactQuote.length >= 20) {
        verified = true;
        precisionLevel = chunk.bbox ? 'region_only' : 'page_only';
        highlightNote =
          'Approximate match only — verify exact wording directly on the highlighted page.';
      } else {
        rejectedClaims.push({
          claimText,
          reason: 'Quote could not be verified inside the cited passage.',
        });
        continue;
      }
    }

    if (verified) {
      const category: ClaimCategory = VALID_CATEGORIES.has(rawClaim.category)
        ? rawClaim.category
        : 'finding';

      verifiedCitations.push({
        id: crypto.randomUUID(),
        citationIndex: verifiedCitations.length + 1,
        evidenceChunkId: chunk.id,
        sourceId: source.id,
        sourceTitle: source.title,
        sourceKind: source.sourceKind,
        sourceVersion: source.currentVersion,
        claimText,
        claimCategory: category,
        exactQuote,
        pageNumber: chunk.pageNumber,
        timestampStartSec: chunk.timestampStartSec,
        bbox: chunk.bbox,
        precisionLevel,
        verified: true,
        sourceUrl: source.sourceUrl,
        highlightNote: highlightNote || undefined,
      });
    }
  }

  if (rejectedClaims.length > 0) {
    gaps.push(
      `Omitted ${rejectedClaims.length} unverified statement${rejectedClaims.length === 1 ? '' : 's'} because supporting wording could not be confirmed verbatim in the selected documents.`,
    );
  }

  return { verifiedCitations, rejectedClaims, gaps };
}
