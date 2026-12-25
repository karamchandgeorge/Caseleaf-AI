import type {
  ChatMessage,
  EvidenceChunk,
  LegalSource,
} from '../src/types/caseleaf.ts';

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\w\u0900-\u097F\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'had', 'her',
  'was', 'one', 'our', 'out', 'has', 'have', 'this', 'that', 'with', 'from',
  'what', 'when', 'where', 'which', 'who', 'will', 'would', 'about', 'does',
  'did', 'any', 'into', 'than', 'then', 'they', 'their', 'been', 'also', 'please',
  'tell', 'show', 'explain', 'give', 'kya', 'hai', 'aur', 'kaise', 'liye', 'mein',
]);

const CONTRARY_MARKERS = [
  'however',
  'notwithstanding',
  'provided that',
  'unless',
  'except',
  'unsigned',
  'draft',
  'disputed',
  'denied',
  'alleged',
  'contradict',
  'amended',
  'addendum',
  'sole arbitrator',
  'bengaluru',
  'deduction',
  'rejected',
];

function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || !b.length || a.length !== b.length) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  if (magA === 0 || magB === 0) return 0;
  return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

export function resolveFollowUpQuery(question: string, history: ChatMessage[]): string {
  const shortOrPronoun =
    question.split(/\s+/).length <= 8 ||
    /\b(it|that|this|those|they|clause|same|draft|price|rate|iska|usme|wo)\b/i.test(question);
  if (!shortOrPronoun || history.length === 0) return question;

  const prevUser = [...history].reverse().find((m) => m.role === 'user');
  if (!prevUser) return question;
  return `${prevUser.content.slice(0, 180)} — ${question}`;
}

export interface RetrievalParams {
  query: string;
  history: ChatMessage[];
  allCaseChunks: EvidenceChunk[];
  allowedSourcesById: Map<string, LegalSource>;
  embeddingsByChunkId: Map<string, number[]>;
  queryEmbedding?: number[] | null;
  selectedSourceIds?: string[];
  jurisdiction?: string;
  dateFrom?: string;
  dateTo?: string;
  topK?: number;
  broadSummary?: boolean;
}

export interface RetrievalResult {
  chunks: EvidenceChunk[];
  keywordHits: number;
  contraryFound: boolean;
  zeroKeywordFallback: boolean;
}

export function retrieveEvidence(params: RetrievalParams): RetrievalResult {
  const selectedSet =
    params.selectedSourceIds && params.selectedSourceIds.length > 0
      ? new Set(params.selectedSourceIds)
      : null;

  // 1. Pre-filter strictly by permission, active status, selected sources, jurisdiction & date
  const eligible = params.allCaseChunks.filter((chunk) => {
    if (!chunk.isActive) return false;
    const src = params.allowedSourcesById.get(chunk.sourceId);
    if (!src || src.isDeleted || !src.approvedForAnswers) return false;
    if (src.status !== 'ready' && src.status !== 'ocr_review') return false;
    if (chunk.versionNumber !== src.currentVersion) return false;
    if (selectedSet && !selectedSet.has(chunk.sourceId)) return false;
    if (
      params.jurisdiction &&
      params.jurisdiction !== 'All' &&
      chunk.jurisdiction.toLowerCase() !== params.jurisdiction.toLowerCase()
    ) {
      return false;
    }
    if (params.dateFrom && chunk.relevantDate && chunk.relevantDate < params.dateFrom) {
      return false;
    }
    if (params.dateTo && chunk.relevantDate && chunk.relevantDate > params.dateTo) {
      return false;
    }
    return true;
  });

  if (eligible.length === 0) {
    return { chunks: [], keywordHits: 0, contraryFound: false, zeroKeywordFallback: false };
  }

  // Broad summary: return representative coverage across every selected source in bounded batches
  if (params.broadSummary) {
    const cap = params.topK || 18;
    const bySource = new Map<string, EvidenceChunk[]>();
    for (const c of eligible) {
      const list = bySource.get(c.sourceId) || [];
      list.push(c);
      bySource.set(c.sourceId, list);
    }
    const picked: EvidenceChunk[] = [];
    let round = 0;
    while (picked.length < cap) {
      let addedAny = false;
      for (const list of bySource.values()) {
        if (round < list.length && picked.length < cap) {
          picked.push(list[round]);
          addedAny = true;
        }
      }
      if (!addedAny) break;
      round++;
    }
    return {
      chunks: picked,
      keywordHits: picked.length,
      contraryFound: picked.some((c) => isContrary(c.content)),
      zeroKeywordFallback: false,
    };
  }

  const resolvedQuery = resolveFollowUpQuery(params.query, params.history);
  const qTokens = tokenize(resolvedQuery).filter((t) => !STOP_WORDS.has(t));

  let keywordHits = 0;
  const scored = eligible.map((chunk) => {
    const hayLower = `${chunk.sectionHeading} ${chunk.clauseRef} ${chunk.sourceTitle} ${chunk.content}`.toLowerCase();
    let kwScore = 0;
    for (const tok of qTokens) {
      if (hayLower.includes(tok)) {
        kwScore += chunk.sectionHeading.toLowerCase().includes(tok) ? 1.8 : 1.0;
      }
    }
    if (kwScore > 0) keywordHits++;
    const normalizedKw = qTokens.length > 0 ? Math.min(1, kwScore / (qTokens.length * 1.2)) : 0;

    let semScore = 0;
    if (params.queryEmbedding) {
      const chunkVec = params.embeddingsByChunkId.get(chunk.id);
      if (chunkVec) {
        semScore = Math.max(0, cosineSimilarity(params.queryEmbedding, chunkVec));
      }
    }

    const contraryBonus = isContrary(chunk.content) ? 0.08 : 0;
    const score = params.queryEmbedding
      ? semScore * 0.62 + normalizedKw * 0.34 + contraryBonus
      : normalizedKw * 0.88 + contraryBonus;

    return { chunk, score, kwScore };
  });

  scored.sort((a, b) => b.score - a.score);

  const topK = params.topK || 10;
  const zeroKeywordFallback = keywordHits === 0 && !params.queryEmbedding;

  // CRITICAL: Zero keyword matches must NEVER block Gemini.
  // Fall back to returning the top representative chunks from the selected sources.
  const selected = zeroKeywordFallback
    ? eligible.slice(0, topK)
    : scored.slice(0, topK).map((s) => s.chunk);

  // Ensure contrary evidence is represented when available
  const hasContrary = selected.some((c) => isContrary(c.content));
  if (!hasContrary) {
    const contraryCandidate = scored.find((s) => isContrary(s.chunk.content) && !selected.includes(s.chunk));
    if (contraryCandidate && selected.length > 0) {
      selected[selected.length - 1] = contraryCandidate.chunk;
    }
  }

  return {
    chunks: selected,
    keywordHits,
    contraryFound: selected.some((c) => isContrary(c.content)),
    zeroKeywordFallback,
  };
}

function isContrary(text: string): boolean {
  const lower = text.toLowerCase();
  return CONTRARY_MARKERS.some((marker) => lower.includes(marker));
}
