import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import {
  buildDocumentPages,
  chunkDocumentPages,
  classifyDocumentCategory,
  generateSamplePdfBuffer,
} from './documents.ts';
import { sha256Hex } from './security.ts';
import type {
  ChatMessage,
  CollectionItem,
  ConversationSummary,
  CustomTemplate,
  DocumentPage,
  EvidenceChunk,
  IngestionJob,
  LanguageOption,
  LegalCase,
  LegalSource,
  RetrievalMode,
  SavedAnswer,
  UserProfile,
  WebSourceItem,
} from '../src/types/caseleaf.ts';

interface StoredUser {
  id: string;
  email: string;
  passwordHash: string;
  fullName: string;
  roleLabel: string;
  preferredLanguage: LanguageOption;
  preferredModel: string;
  emailConfirmed: boolean;
  resetTokenHash?: string;
  resetTokenExpiresAt?: string;
  createdAt: string;
}

interface StoredSession {
  tokenHash: string;
  userId: string;
  createdAt: string;
  expiresAt: string;
}

interface StoredConversation {
  id: string;
  caseId: string;
  userId: string;
  title: string;
  selectedSourceIds: string[];
  language: LanguageOption;
  mode: RetrievalMode;
  messages: ChatMessage[];
  updatedAt: string;
}

interface DatabaseState {
  users: StoredUser[];
  sessions: StoredSession[];
  cases: LegalCase[];
  caseMembers: Array<{ caseId: string; userId: string; role: 'owner' | 'editor' | 'viewer' }>;
  collections: CollectionItem[];
  sources: LegalSource[];
  pages: DocumentPage[];
  chunks: EvidenceChunk[];
  embeddings: Record<string, number[]>;
  jobs: IngestionJob[];
  conversations: StoredConversation[];
  savedAnswers: Array<SavedAnswer & { userId: string }>;
  webSources: WebSourceItem[];
  templates: Array<CustomTemplate & { userId: string }>;
}

const DATA_DIR = path.resolve(process.cwd(), '.caseleaf-data');
const BLOBS_DIR = path.join(DATA_DIR, 'blobs');
const STATE_FILE = path.join(DATA_DIR, 'workspace.json');

function ensureDirs(): void {
  fs.mkdirSync(BLOBS_DIR, { recursive: true });
}

function emptyState(): DatabaseState {
  return {
    users: [],
    sessions: [],
    cases: [],
    caseMembers: [],
    collections: [],
    sources: [],
    pages: [],
    chunks: [],
    embeddings: {},
    jobs: [],
    conversations: [],
    savedAnswers: [],
    webSources: [],
    templates: [],
  };
}

let stateCache: DatabaseState | null = null;

export function getState(): DatabaseState {
  if (stateCache) return stateCache;
  ensureDirs();
  if (fs.existsSync(STATE_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) as DatabaseState;
      stateCache = { ...emptyState(), ...parsed };
      return stateCache;
    } catch {
      stateCache = emptyState();
      return stateCache;
    }
  }
  stateCache = emptyState();
  return stateCache;
}

export function persistState(): void {
  ensureDirs();
  if (!stateCache) return;
  const tmpFile = `${STATE_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(stateCache, null, 2), 'utf8');
  fs.renameSync(tmpFile, STATE_FILE);
}

export function saveBlob(sourceId: string, version: number, ext: string, buffer: Buffer): string {
  ensureDirs();
  const safeExt = ext.replace(/[^a-zA-Z0-9.]/g, '') || '.bin';
  const safeId = sourceId.replace(/[^a-zA-Z0-9-]/g, '');
  const filename = `${safeId}_v${version}${safeExt}`;
  const fullPath = path.resolve(BLOBS_DIR, filename);
  if (!fullPath.startsWith(BLOBS_DIR + path.sep)) {
    throw new Error('Invalid storage path.');
  }
  fs.writeFileSync(fullPath, buffer);
  return filename;
}

export function readBlobBySourceId(sourceId: string, version?: number): Buffer | null {
  ensureDirs();
  const safeId = sourceId.replace(/[^a-zA-Z0-9-]/g, '');
  const entries = fs.readdirSync(BLOBS_DIR);
  const prefix = version ? `${safeId}_v${version}.` : `${safeId}_v`;
  const match = entries.find((f) => f.startsWith(prefix));
  if (!match) return null;
  const fullPath = path.resolve(BLOBS_DIR, match);
  if (!fullPath.startsWith(BLOBS_DIR + path.sep)) return null;
  return fs.readFileSync(fullPath);
}

export function deleteBlobsForSource(sourceId: string): void {
  ensureDirs();
  const safeId = sourceId.replace(/[^a-zA-Z0-9-]/g, '');
  const entries = fs.readdirSync(BLOBS_DIR);
  for (const f of entries) {
    if (f.startsWith(`${safeId}_v`)) {
      const fullPath = path.resolve(BLOBS_DIR, f);
      if (fullPath.startsWith(BLOBS_DIR + path.sep)) {
        fs.unlinkSync(fullPath);
      }
    }
  }
}

export function toPublicUser(u: StoredUser): UserProfile {
  return {
    id: u.id,
    email: u.email,
    fullName: u.fullName,
    roleLabel: u.roleLabel,
    preferredLanguage: u.preferredLanguage,
    preferredModel: u.preferredModel,
    authMode: 'local',
    emailConfirmed: u.emailConfirmed,
  };
}

export function createSessionForUser(userId: string): string {
  const s = getState();
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = sha256Hex(rawToken);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 1000 * 60 * 60 * 24 * 14); // 14 days
  s.sessions.push({
    tokenHash,
    userId,
    createdAt: now.toISOString(),
    expiresAt: expiresAt.toISOString(),
  });
  persistState();
  return rawToken;
}

export function findUserBySessionToken(rawToken: string): StoredUser | null {
  if (!rawToken) return null;
  const s = getState();
  const tokenHash = sha256Hex(rawToken);
  const nowIso = new Date().toISOString();
  const session = s.sessions.find((ses) => ses.tokenHash === tokenHash && ses.expiresAt > nowIso);
  if (!session) return null;
  return s.users.find((u) => u.id === session.userId) || null;
}

export function revokeSessionToken(rawToken: string): void {
  const s = getState();
  const tokenHash = sha256Hex(rawToken);
  s.sessions = s.sessions.filter((ses) => ses.tokenHash !== tokenHash);
  persistState();
}

export function registerLocalUser(params: {
  email: string;
  password: string;
  fullName: string;
  roleLabel?: string;
}): { user?: StoredUser; error?: string } {
  const s = getState();
  const cleanEmail = params.email.trim().toLowerCase();
  if (s.users.some((u) => u.email === cleanEmail)) {
    return { error: 'An account with this email already exists. Please sign in.' };
  }
  const user: StoredUser = {
    id: crypto.randomUUID(),
    email: cleanEmail,
    passwordHash: bcrypt.hashSync(params.password, 10),
    fullName: params.fullName.trim() || cleanEmail.split('@')[0],
    roleLabel: params.roleLabel?.trim() || 'Advocate / Student',
    preferredLanguage: 'en',
    preferredModel: 'gemini-helium',
    emailConfirmed: true, // Confirmed immediately in local workspace mode
    createdAt: new Date().toISOString(),
  };
  s.users.push(user);
  persistState();
  return { user };
}

export function verifyLocalCredentials(email: string, password: string): StoredUser | null {
  const s = getState();
  const cleanEmail = email.trim().toLowerCase();
  const user = s.users.find((u) => u.email === cleanEmail);
  if (!user) return null;
  return bcrypt.compareSync(password, user.passwordHash) ? user : null;
}

export function isUserCaseMember(userId: string, caseId: string): boolean {
  const s = getState();
  return s.caseMembers.some((m) => m.caseId === caseId && m.userId === userId);
}

export function getUserCases(userId: string): LegalCase[] {
  const s = getState();
  const allowedIds = new Set(s.caseMembers.filter((m) => m.userId === userId).map((m) => m.caseId));
  return s.cases
    .filter((c) => allowedIds.has(c.id))
    .map((c) => ({
      ...c,
      sourceCount: s.sources.filter((src) => src.caseId === c.id && !src.isDeleted).length,
    }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function toConversationSummary(c: StoredConversation): ConversationSummary {
  return {
    id: c.id,
    caseId: c.caseId,
    title: c.title,
    selectedSourceIds: c.selectedSourceIds,
    language: c.language,
    mode: c.mode,
    messageCount: c.messages.length,
    updatedAt: c.updatedAt,
  };
}

/**
 * Seeds a realistic fictional Indian commercial arbitration sample case with contradictory
 * evidence and real rendered PDFs generated via pdf-lib so the user can test PDF.js citation
 * highlights, noisy scan review, missing pricing terms, and unsigned draft safeguards immediately.
 */
export async function seedSampleCaseForUser(userId: string): Promise<LegalCase> {
  const s = getState();
  const now = new Date().toISOString();

  // Check if user already has this sample case
  const existing = s.cases.find((c) => c.ownerId === userId && c.isSample);
  if (existing) return existing;

  const caseId = crypto.randomUUID();
  const sampleCase: LegalCase = {
    id: caseId,
    ownerId: userId,
    title: 'Mehta Logistics Pvt. Ltd. v. Deccan Freight Solutions LLP',
    matterNumber: 'ARB.PET./2025/0418 (Fictional)',
    jurisdiction: 'India',
    courtOrForum: 'High Court of Judicature at Bombay',
    summary:
      'Commercial freight & cold-chain dispute involving a signed 2024 Master Agreement (Mumbai seat, 3 arbitrators), an unsigned draft addendum proposing a Bengaluru sole arbitrator, a noisy delivery challan scan with disputed deductions, and an open cold-chain surcharge rate.',
    status: 'active',
    isSample: true,
    createdAt: now,
    updatedAt: now,
  };

  s.cases.push(sampleCase);
  s.caseMembers.push({ caseId, userId, role: 'owner' });

  const colContracts: CollectionItem = {
    id: crypto.randomUUID(),
    caseId,
    name: 'Agreements & Drafts',
    description: 'Signed contracts alongside unsigned draft proposals.',
    createdAt: now,
  };
  const colEvidence: CollectionItem = {
    id: crypto.randomUUID(),
    caseId,
    name: 'Evidence & Scans',
    description: 'Delivery challans, call transcripts, and statutory extracts.',
    createdAt: now,
  };
  s.collections.push(colContracts, colEvidence);

  // 1. Master Freight Services Agreement (Signed PDF)
  const doc1Id = crypto.randomUUID();
  const doc1PagesText = [
    [
      'MASTER FREIGHT SERVICES AGREEMENT (FICTIONAL SAMPLE)',
      'This Agreement is executed on 14 March 2024 between Mehta Logistics Pvt. Ltd. ("Client", Mumbai) and Deccan Freight Solutions LLP ("Carrier", Pune).',
      '',
      'Clause 4. Freight Charges and Pricing',
      '4.1 Standard dry-cargo line-haul shipments between Mumbai and Hyderabad shall be billed at INR 42 per kilometre, payable within 30 days of receiving an undisputed tax invoice.',
      '4.2 Optional Cold-Chain Reefer Service: Where the Client requests temperature-controlled transport, the applicable cold-chain surcharge rate shall be INR ____ [to be mutually agreed in writing prior to dispatch]. No cold-chain surcharge is binding unless fixed in a signed schedule.',
      '',
      'Clause 7. Delay Deductions and Exceptions',
      '7.1 Late delivery exceeding 24 hours attracts a liquidated target deduction of 2% of trip freight, provided that no deduction shall apply where delay is caused by force majeure, highway blockade, or customs inspection outside Carrier control.',
    ].join('\n'),
    [
      'Clause 12. Dispute Resolution and Arbitration',
      '12.1 Any dispute arising out of or relating to this Agreement shall be referred to arbitration under the Arbitration and Conciliation Act, 1996.',
      '12.2 The arbitral tribunal shall consist of three (3) arbitrators: one appointed by each party, and the presiding arbitrator appointed by the two party-nominated arbitrators.',
      '12.3 The seat and venue of arbitration shall be Mumbai, Maharashtra, and courts in Mumbai shall have exclusive jurisdiction subject to the Act.',
      '',
      'Clause 15. Amendments Only in Writing',
      'No modification, addendum, or oral variation of this Agreement shall be effective unless executed and signed in writing by authorized representatives of both parties.',
      '',
      'SIGNATURES',
      'Duly executed and signed on 14 March 2024.',
      'For Mehta Logistics Pvt. Ltd.: R. Mehta (Director) [Signed]',
      'For Deccan Freight Solutions LLP: S. Kulkarni (Designated Partner) [Signed]',
    ].join('\n'),
  ];
  const doc1Pdf = await generateSamplePdfBuffer({
    title: 'Master Freight Services Agreement',
    subtitle: 'Executed 14 March 2024 · Mumbai · Fictional Caseleaf Sample',
    pages: doc1PagesText,
  });
  saveBlob(doc1Id, 1, '.pdf', doc1Pdf);
  const built1 = buildDocumentPages({
    sourceId: doc1Id,
    caseId,
    versionNumber: 1,
    rawPages: doc1PagesText.map((rawText, idx) => ({ pageNumber: idx + 1, rawText, method: 'native' })),
  });
  const doc1: LegalSource = {
    id: doc1Id,
    caseId,
    collectionId: colContracts.id,
    uploadedBy: userId,
    title: 'Master Freight Services Agreement (Signed 2024)',
    originalFilename: 'master_freight_agreement_2024.pdf',
    sourceKind: 'pdf',
    documentCategory: 'agreement',
    jurisdiction: 'India',
    relevantDate: '2024-03-14',
    mimeType: 'application/pdf',
    byteSize: doc1Pdf.length,
    sha256Hash: sha256Hex(doc1Pdf),
    tags: ['signed', 'arbitration', 'pricing', 'mumbai'],
    currentVersion: 1,
    status: 'ready',
    errorMessage: '',
    pageCount: built1.pages.length,
    hasUncertainFields: built1.hasUncertainFields,
    isSigned: true,
    isDeleted: false,
    approvedForAnswers: true,
    hasPdfBinary: true,
    createdAt: now,
    updatedAt: now,
    versions: [{ versionNumber: 1, sha256Hash: sha256Hex(doc1Pdf), changeNote: 'Initial sample PDF', createdAt: now, createdBy: userId }],
  };
  s.sources.push(doc1);
  s.pages.push(...built1.pages);
  s.chunks.push(
    ...chunkDocumentPages({
      sourceId: doc1.id,
      sourceTitle: doc1.title,
      caseId,
      versionNumber: 1,
      documentCategory: doc1.documentCategory,
      jurisdiction: doc1.jurisdiction,
      relevantDate: doc1.relevantDate,
      pages: built1.pages,
    }),
  );

  // 2. Unsigned Draft Addendum No. 1 (CONTRADICTORY proposal!)
  const doc2Id = crypto.randomUUID();
  const doc2PagesText = [
    [
      'INTERNAL DRAFT COPY — DO NOT DISTRIBUTE',
      'DRAFT ADDENDUM NO. 1 — FOR DISCUSSION ONLY (UNSIGNED)',
      'Date on header: 02 November 2024',
      '',
      'Proposed Clause 1 (Rate Revision Proposal)',
      'Deccan Freight proposes revising standard line-haul freight from INR 42/km to INR 48/km effective 1 December 2024. Cold-chain surcharge remains blank (INR ____) pending vendor quotes.',
      '',
      'Proposed Clause 2 (Arbitration Amendment — Contradictory Draft)',
      'Notwithstanding Clause 12 of the Master Agreement dated 14 March 2024, disputes shall be decided by a sole arbitrator, and the seat of arbitration shall move from Mumbai to Bengaluru, Karnataka.',
      '',
      'SIGNATURES — Awaiting Signatures',
      'For Mehta Logistics Pvt. Ltd.: ____________________ [NOT SIGNED]',
      'For Deccan Freight Solutions LLP: ____________________ [NOT SIGNED]',
      'Scanned with CamScanner',
    ].join('\n'),
  ];
  const doc2Pdf = await generateSamplePdfBuffer({
    title: 'Draft Addendum No. 1 (Unsigned)',
    subtitle: 'Dated 02 November 2024 · Proposal Only · Not Executed',
    pages: doc2PagesText,
    watermark: 'UNSIGNED DRAFT',
  });
  saveBlob(doc2Id, 1, '.pdf', doc2Pdf);
  const built2 = buildDocumentPages({
    sourceId: doc2Id,
    caseId,
    versionNumber: 1,
    rawPages: doc2PagesText.map((rawText, idx) => ({ pageNumber: idx + 1, rawText, method: 'native' })),
  });
  const doc2: LegalSource = {
    id: doc2Id,
    caseId,
    collectionId: colContracts.id,
    uploadedBy: userId,
    title: 'Draft Addendum No. 1 (Unsigned Proposal)',
    originalFilename: 'draft_addendum_1_unsigned.pdf',
    sourceKind: 'pdf',
    documentCategory: 'agreement',
    jurisdiction: 'India',
    relevantDate: '2024-11-02',
    mimeType: 'application/pdf',
    byteSize: doc2Pdf.length,
    sha256Hash: sha256Hex(doc2Pdf),
    tags: ['unsigned', 'draft', 'contradictory', 'bengaluru'],
    currentVersion: 1,
    status: 'ocr_review',
    errorMessage: '',
    pageCount: built2.pages.length,
    hasUncertainFields: true,
    isSigned: false,
    isDeleted: false,
    approvedForAnswers: true,
    hasPdfBinary: true,
    createdAt: now,
    updatedAt: now,
    versions: [{ versionNumber: 1, sha256Hash: sha256Hex(doc2Pdf), changeNote: 'Initial sample draft', createdAt: now, createdBy: userId }],
  };
  s.sources.push(doc2);
  s.pages.push(...built2.pages);
  s.chunks.push(
    ...chunkDocumentPages({
      sourceId: doc2.id,
      sourceTitle: doc2.title,
      caseId,
      versionNumber: 1,
      documentCategory: doc2.documentCategory,
      jurisdiction: doc2.jurisdiction,
      relevantDate: doc2.relevantDate,
      pages: built2.pages,
    }),
  );

  // 3. Noisy Scanned Delivery Challan #DL-4092
  const doc3Id = crypto.randomUUID();
  const doc3PagesText = [
    [
      'MEHTA LOGISTICS — INTERNAL COPY',
      'DELIVERY CHALLAN #DL-4092',
      'Dispatch Date: 18 October 2024 | Route: Mumbai to Hyderabad',
      'Consignment: Dry Cargo + 2 Cold-Chain Pallets (optional service requested by warehouse email)',
      'Delay Recorded: 31 hours late. Carrier alleges heavy NH-48 monsoon landslide blockade (force majeure).',
      'Claimed deduction by Accounts: INR 18,400 [smudged figure — verify against ledger]',
      'Marginal handwritten note: "Cold-chain surcharge INR ??? agreed orally with supervisor."',
      '[illegible scribble]',
      '~ ^ | _ _',
      'Scanned with CamScanner',
    ].join('\n'),
  ];
  const doc3Pdf = await generateSamplePdfBuffer({
    title: 'Scanned Delivery Challan #DL-4092',
    subtitle: 'Dispatch 18 October 2024 · OCR Review Required',
    pages: doc3PagesText,
    watermark: 'SCAN COPY',
  });
  saveBlob(doc3Id, 1, '.pdf', doc3Pdf);
  const built3 = buildDocumentPages({
    sourceId: doc3Id,
    caseId,
    versionNumber: 1,
    rawPages: doc3PagesText.map((rawText, idx) => ({ pageNumber: idx + 1, rawText, method: 'native' })),
  });
  const doc3: LegalSource = {
    id: doc3Id,
    caseId,
    collectionId: colEvidence.id,
    uploadedBy: userId,
    title: 'Scanned Delivery Challan #DL-4092 (OCR Noise)',
    originalFilename: 'challan_dl_4092_scan.pdf',
    sourceKind: 'scanned_pdf',
    documentCategory: 'evidence',
    jurisdiction: 'India',
    relevantDate: '2024-10-18',
    mimeType: 'application/pdf',
    byteSize: doc3Pdf.length,
    sha256Hash: sha256Hex(doc3Pdf),
    tags: ['scan', 'ocr-review', 'challan', 'force-majeure'],
    currentVersion: 1,
    status: 'ocr_review',
    errorMessage: '',
    pageCount: built3.pages.length,
    hasUncertainFields: true,
    isSigned: null,
    isDeleted: false,
    approvedForAnswers: true,
    hasPdfBinary: true,
    createdAt: now,
    updatedAt: now,
    versions: [{ versionNumber: 1, sha256Hash: sha256Hex(doc3Pdf), changeNote: 'Initial noisy scan PDF', createdAt: now, createdBy: userId }],
  };
  s.sources.push(doc3);
  s.pages.push(...built3.pages);
  s.chunks.push(
    ...chunkDocumentPages({
      sourceId: doc3.id,
      sourceTitle: doc3.title,
      caseId,
      versionNumber: 1,
      documentCategory: doc3.documentCategory,
      jurisdiction: doc3.jurisdiction,
      relevantDate: doc3.relevantDate,
      pages: built3.pages,
    }),
  );

  // 4. Statutory Reference: Arbitration and Conciliation Act, 1996 (India)
  const doc4Id = crypto.randomUUID();
  const doc4Text = [
    'Section 7. Arbitration agreement',
    'An arbitration agreement must be in writing. It may be contained in a document signed by the parties, or in an exchange of letters, telex, telegrams or other means of telecommunication which provide a record of the agreement.',
    '',
    'Section 11. Appointment of arbitrators',
    'Parties are free to agree on a procedure for appointing the arbitrator or arbitrators. Failing agreement in a three-arbitrator panel, each party appoints one arbitrator and the two appointed arbitrators appoint the presiding arbitrator.',
    '',
    'Section 20. Place of arbitration',
    'The parties are free to agree on the place (seat) of arbitration. Failing any agreement, the place of arbitration shall be determined by the arbitral tribunal having regard to the circumstances of the case.',
    '',
    'Section 34. Application for setting aside arbitral award',
    'An arbitral award may be set aside by the court only on the limited statutory grounds listed in Section 34(2) and (2A), including invalidity of the arbitration agreement or violation of fundamental policy of Indian law. Provided that an award shall not be set aside merely on the ground of an erroneous application of the law or by reappreciation of evidence.',
  ].join('\n');
  const built4 = buildDocumentPages({
    sourceId: doc4Id,
    caseId,
    versionNumber: 1,
    rawPages: [{ pageNumber: 1, rawText: doc4Text, method: 'native' }],
  });
  const doc4: LegalSource = {
    id: doc4Id,
    caseId,
    collectionId: colEvidence.id,
    uploadedBy: userId,
    title: 'Arbitration & Conciliation Act, 1996 — Excerpts',
    originalFilename: 'arbitration_act_1996_excerpts.txt',
    sourceKind: 'txt',
    documentCategory: classifyDocumentCategory('Arbitration Act 1996', doc4Text),
    jurisdiction: 'India',
    relevantDate: '1996-08-16',
    mimeType: 'text/plain',
    byteSize: Buffer.byteLength(doc4Text, 'utf8'),
    sha256Hash: sha256Hex(doc4Text),
    tags: ['statute', 'india', 'section-7', 'section-20'],
    currentVersion: 1,
    status: 'ready',
    errorMessage: '',
    pageCount: 1,
    hasUncertainFields: false,
    isSigned: null,
    isDeleted: false,
    approvedForAnswers: true,
    hasPdfBinary: false,
    createdAt: now,
    updatedAt: now,
    versions: [{ versionNumber: 1, sha256Hash: sha256Hex(doc4Text), changeNote: 'Initial statutory excerpt', createdAt: now, createdBy: userId }],
  };
  s.sources.push(doc4);
  s.pages.push(...built4.pages);
  s.chunks.push(
    ...chunkDocumentPages({
      sourceId: doc4.id,
      sourceTitle: doc4.title,
      caseId,
      versionNumber: 1,
      documentCategory: doc4.documentCategory,
      jurisdiction: doc4.jurisdiction,
      relevantDate: doc4.relevantDate,
      pages: built4.pages,
    }),
  );

  // 5. Audio Call Transcript (Timestamped)
  const doc5Id = crypto.randomUUID();
  const segments = [
    {
      startSec: 72,
      endSec: 108,
      speaker: 'R. Mehta (Mehta Logistics)',
      text: 'We never signed Draft Addendum No. 1. Any move to Bengaluru or a sole arbitrator was only discussed as a proposal, and Clause 15 requires written signatures.',
    },
    {
      startSec: 225,
      endSec: 268,
      speaker: 'S. Kulkarni (Deccan Freight)',
      text: 'Our dispatch team relied on the 18 October challan email for the delay deduction dispute. NH-48 was blocked by a landslide for nearly 26 hours, so force majeure applies under Clause 7.1.',
    },
    {
      startSec: 378,
      endSec: 412,
      speaker: 'R. Mehta (Mehta Logistics)',
      text: 'We dispute whether the full 31-hour delay was force majeure. Regarding cold-chain pallets, we agree no written surcharge figure was ever finalized.',
    },
  ];
  const transcriptRaw = segments.map((seg) => `${seg.speaker}: ${seg.text}`).join('\n\n');
  const built5 = buildDocumentPages({
    sourceId: doc5Id,
    caseId,
    versionNumber: 1,
    rawPages: [{ pageNumber: 1, rawText: transcriptRaw, method: 'transcript', segments }],
  });
  const doc5: LegalSource = {
    id: doc5Id,
    caseId,
    collectionId: colEvidence.id,
    uploadedBy: userId,
    title: 'Settlement Call Recording — Transcript (12 Dec 2024)',
    originalFilename: 'settlement_call_2024_12_12.mp3',
    sourceKind: 'audio',
    documentCategory: 'correspondence',
    jurisdiction: 'India',
    relevantDate: '2024-12-12',
    mimeType: 'audio/mpeg',
    byteSize: 2480000,
    sha256Hash: sha256Hex(transcriptRaw),
    tags: ['transcript', 'audio', 'timestamps', 'contradiction'],
    currentVersion: 1,
    status: 'ready',
    errorMessage: '',
    pageCount: 1,
    hasUncertainFields: false,
    isSigned: null,
    isDeleted: false,
    approvedForAnswers: true,
    hasPdfBinary: false,
    createdAt: now,
    updatedAt: now,
    versions: [{ versionNumber: 1, sha256Hash: sha256Hex(transcriptRaw), changeNote: 'Timestamped call transcript', createdAt: now, createdBy: userId }],
  };
  s.sources.push(doc5);
  s.pages.push(...built5.pages);
  s.chunks.push(
    ...chunkDocumentPages({
      sourceId: doc5.id,
      sourceTitle: doc5.title,
      caseId,
      versionNumber: 1,
      documentCategory: doc5.documentCategory,
      jurisdiction: doc5.jurisdiction,
      relevantDate: doc5.relevantDate,
      pages: built5.pages,
    }),
  );

  // Sample Web Source with version diff
  const webSourceId = crypto.randomUUID();
  s.webSources.push({
    id: webSourceId,
    caseId,
    sourceId: doc4.id,
    url: 'https://www.indiacode.nic.in/handle/123456789/1978',
    title: 'India Code — Arbitration and Conciliation Act, 1996 (Sample Snapshot)',
    refreshIntervalHours: 168,
    lastFetchedAt: now,
    approvalStatus: 'approved',
    contentHash: sha256Hex(doc4Text),
    createdAt: now,
    snapshots: [
      {
        id: crypto.randomUUID(),
        webSourceId,
        contentText: doc4Text,
        contentHash: sha256Hex(doc4Text),
        diffSummary: 'Initial approved baseline snapshot (Sections 7, 11, 20, 34).',
        fetchedAt: now,
      },
    ],
  });

  // Starter Research Conversation
  const convId = crypto.randomUUID();
  s.conversations.push({
    id: convId,
    caseId,
    userId,
    title: 'Arbitration Seat & Missing Cold-Chain Rate',
    selectedSourceIds: [doc1.id, doc2.id, doc3.id, doc4.id, doc5.id],
    language: 'en',
    mode: 'gemini',
    messages: [],
    updatedAt: now,
  });

  // Starter Custom Template
  if (!s.templates.some((t) => t.userId === userId)) {
    s.templates.push(
      {
        id: crypto.randomUUID(),
        userId,
        title: 'Arbitration Clause Checklist (India)',
        description: 'Inspect seat, venue, tribunal size, governing law, and amendment clauses.',
        category: 'review',
        promptBody:
          'Check every arbitration and amendment clause across the selected sources. Confirm which version is signed vs unsigned, compare the seat/venue and number of arbitrators, and cite Section 7 and Section 20 of the Arbitration & Conciliation Act, 1996 if included.',
        createdAt: now,
      },
      {
        id: crypto.randomUUID(),
        userId,
        title: 'Moot Court Issue Brief (Student)',
        description: 'Frame crisp legal issues, arguments for both sides, and evidentiary gaps.',
        category: 'student',
        promptBody:
          'Prepare a structured law-student issue brief in plain English: (1) Key Issues, (2) Claimant Arguments, (3) Respondent Arguments, (4) Statutory Hooks from approved sources, and (5) Missing or Contradictory Evidence.',
        createdAt: now,
      },
    );
  }

  persistState();
  return sampleCase;
}

export function getSampleConversationQuestions(caseSources: LegalSource[]): string[] {
  const names = caseSources.map((s) => s.title.toLowerCase()).join(' ');
  if (names.includes('freight') || names.includes('addendum')) {
    return [
      'Is Draft Addendum No. 1 signed, and does it change the arbitration seat from Mumbai to Bengaluru?',
      'What is the agreed cold-chain surcharge rate in the agreement or challan?',
      'Compare the Claimant and Respondent positions on the 31-hour delay deduction.',
      'Explain Section 7 and Section 20 of the Arbitration Act for a law student using this dispute.',
    ];
  }
  if (caseSources.length === 0) {
    return [
      'Upload a contract, judgment, or scanned PDF to start source-verified legal research.',
    ];
  }
  return [
    'Summarize the key obligations, dates, and exceptions across the selected documents.',
    'Flag any unsigned drafts, missing prices, or contradictory clauses.',
    'Create a chronological timeline of events strictly from the approved sources.',
    'What are the strongest opposing arguments based on the evidence?',
  ];
}
