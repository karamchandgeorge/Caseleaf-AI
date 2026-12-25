export type LanguageOption = 'en' | 'hi' | 'hinglish';
export type RetrievalMode = 'gemini' | 'local_search';

export type SourceKind =
  | 'pdf'
  | 'scanned_pdf'
  | 'docx'
  | 'txt'
  | 'md'
  | 'spreadsheet'
  | 'image'
  | 'pasted_text'
  | 'web_page'
  | 'audio'
  | 'video';

export type DocumentCategory =
  | 'agreement'
  | 'legislation'
  | 'judgment'
  | 'case_record'
  | 'correspondence'
  | 'evidence';

export type SourceStatus =
  | 'queued'
  | 'processing'
  | 'ocr_review'
  | 'ready'
  | 'failed'
  | 'disabled';

export type ClaimCategory =
  | 'allegation'
  | 'finding'
  | 'obligation'
  | 'optional_service'
  | 'target'
  | 'proposal'
  | 'uncertain';

export type PrecisionLevel =
  | 'exact_text'
  | 'normalized_match'
  | 'region_only'
  | 'page_only'
  | 'timestamp';

export type ToolPreset =
  | 'chat'
  | 'agreement_review'
  | 'legal_risks'
  | 'student_explain'
  | 'timeline'
  | 'opposing_arguments'
  | 'broad_summary'
  | 'custom_template';

export interface UserProfile {
  id: string;
  email: string;
  fullName: string;
  roleLabel: string;
  preferredLanguage: LanguageOption;
  preferredModel: string;
  authMode: 'supabase' | 'local';
  emailConfirmed: boolean;
}

export interface LegalCase {
  id: string;
  ownerId: string;
  title: string;
  matterNumber: string;
  jurisdiction: string;
  courtOrForum: string;
  summary: string;
  status: 'active' | 'archived';
  isSample: boolean;
  sourceCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface CollectionItem {
  id: string;
  caseId: string;
  name: string;
  description: string;
  createdAt: string;
}

export interface UncertainFlag {
  kind: 'amount' | 'name' | 'date' | 'signature' | 'ocr_noise' | 'missing_price';
  text: string;
  note: string;
}

export interface BoundingBox {
  x: number; // normalized 0..1
  y: number;
  w: number;
  h: number;
}

export interface TranscriptSegment {
  startSec: number;
  endSec: number;
  speaker: string;
  text: string;
}

export interface DocumentPage {
  id: string;
  sourceId: string;
  caseId: string;
  versionNumber: number;
  pageNumber: number;
  rawText: string;
  cleanedText: string;
  extractionMethod: 'native' | 'gemini_vision' | 'manual_correction' | 'transcript' | 'web_snapshot';
  qualityScore: number;
  suppressedNoise: string[];
  uncertainFlags: UncertainFlag[];
  segments?: TranscriptSegment[];
  needsReview: boolean;
  createdAt: string;
}

export interface SourceVersion {
  versionNumber: number;
  sha256Hash: string;
  changeNote: string;
  createdAt: string;
  createdBy: string;
}

export interface LegalSource {
  id: string;
  caseId: string;
  collectionId: string | null;
  uploadedBy: string;
  title: string;
  originalFilename: string;
  sourceKind: SourceKind;
  documentCategory: DocumentCategory;
  jurisdiction: string;
  relevantDate: string | null;
  mimeType: string;
  byteSize: number;
  sha256Hash: string;
  tags: string[];
  currentVersion: number;
  status: SourceStatus;
  errorMessage: string;
  pageCount: number;
  hasUncertainFields: boolean;
  isSigned: boolean | null; // null = not verified; never guess
  isDeleted: boolean;
  approvedForAnswers: boolean;
  sourceUrl?: string;
  duplicateOfId?: string | null;
  hasPdfBinary?: boolean;
  createdAt: string;
  updatedAt: string;
  versions: SourceVersion[];
}

export interface EvidenceChunk {
  id: string;
  sourceId: string;
  sourceTitle: string;
  caseId: string;
  versionNumber: number;
  chunkIndex: number;
  pageNumber: number;
  sectionHeading: string;
  clauseRef: string;
  documentCategory: DocumentCategory;
  jurisdiction: string;
  relevantDate: string | null;
  content: string;
  rawContent: string;
  startOffset: number;
  endOffset: number;
  timestampStartSec?: number;
  timestampEndSec?: number;
  bbox?: BoundingBox;
  isActive: boolean;
}

export interface IngestionJob {
  id: string;
  caseId: string;
  sourceId: string;
  sourceTitle: string;
  stage: 'queued' | 'extracting' | 'vision_ocr' | 'chunking' | 'embedding' | 'ready' | 'failed' | 'cancelled';
  progressPct: number;
  batchCursor: number;
  totalItems: number;
  attempts: number;
  maxAttempts: number;
  lastError: string;
  updatedAt: string;
}

export interface CitationItem {
  id: string;
  citationIndex: number;
  evidenceChunkId: string;
  sourceId: string;
  sourceTitle: string;
  sourceKind: SourceKind;
  sourceVersion: number;
  claimText: string;
  claimCategory: ClaimCategory;
  exactQuote: string;
  pageNumber: number;
  timestampStartSec?: number;
  bbox?: BoundingBox;
  precisionLevel: PrecisionLevel;
  verified: boolean;
  sourceUrl?: string;
  highlightNote?: string;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  caseId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  modelUsed: string;
  retrievalMode: RetrievalMode;
  toolPreset: ToolPreset;
  citations: CitationItem[];
  gaps: string[];
  contraryNotes: string[];
  createdAt: string;
}

export interface ConversationSummary {
  id: string;
  caseId: string;
  title: string;
  selectedSourceIds: string[];
  language: LanguageOption;
  mode: RetrievalMode;
  messageCount: number;
  updatedAt: string;
}

export interface SavedAnswer {
  id: string;
  caseId: string;
  messageId: string | null;
  title: string;
  content: string;
  citations: CitationItem[];
  tags: string[];
  createdAt: string;
}

export interface WebSnapshot {
  id: string;
  webSourceId: string;
  contentText: string;
  contentHash: string;
  diffSummary: string;
  fetchedAt: string;
}

export interface WebSourceItem {
  id: string;
  caseId: string;
  sourceId: string | null;
  url: string;
  title: string;
  refreshIntervalHours: number;
  lastFetchedAt: string | null;
  approvalStatus: 'pending' | 'approved' | 'rejected';
  contentHash: string;
  snapshots: WebSnapshot[];
  createdAt: string;
}

export interface CustomTemplate {
  id: string;
  title: string;
  description: string;
  promptBody: string;
  category: string;
  createdAt: string;
}

export interface ModelOption {
  id: string;
  label: string;
  description: string;
  supportsVision: boolean;
  tier: 'standard' | 'discovered';
}

export interface SystemStatus {
  supabaseConfigured: boolean;
  geminiConfigured: boolean;
  authMode: 'supabase' | 'local';
  activeModel: string;
  siteUrl: string;
  storageMode: 'supabase_private_buckets' | 'local_isolated';
}
