import express, { type Request, type Response, type NextFunction } from 'express';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import multer from 'multer';
import * as cheerio from 'cheerio';
import { z } from 'zod';
import { createServer as createViteServer } from 'vite';
import { getServerConfig } from './server/env.ts';
import {
  sanitizeFilename,
  sha256Hex,
  validateSafePublicUrl,
  validateUploadFile,
} from './server/security.ts';
import {
  buildDocumentPages,
  chunkDocumentPages,
  classifyDocumentCategory,
  detectSourceKind,
  extractDocumentContent,
} from './server/documents.ts';
import {
  DEFAULT_MODEL_ID,
  discoverModels,
  embedText,
  extractTextWithVision,
  generateStructuredLegalAnswer,
  sanitizeGeminiError,
  testGeminiConnection,
  transcribeMediaAudio,
} from './server/gemini.ts';
import { retrieveEvidence } from './server/retrieval.ts';
import { verifyProposedClaims } from './server/verifier.ts';
import { exportReportDocx, exportReportPdf } from './server/exports.ts';
import {
  createSessionForUser,
  deleteBlobsForSource,
  findUserBySessionToken,
  getSampleConversationQuestions,
  getState,
  getUserCases,
  isUserCaseMember,
  persistState,
  readBlobBySourceId,
  registerLocalUser,
  revokeSessionToken,
  saveBlob,
  seedSampleCaseForUser,
  toConversationSummary,
  toPublicUser,
  verifyLocalCredentials,
} from './server/store.ts';
import { createSupabaseUserClient, getSupabaseAdmin } from './server/supabase.ts';
import type {
  CitationItem,
  DocumentCategory,
  IngestionJob,
  LanguageOption,
  LegalCase,
  LegalSource,
  RetrievalMode,
  ToolPreset,
  UserProfile,
} from './src/types/caseleaf.ts';

interface AuthedRequest extends Request {
  user?: UserProfile;
  authToken?: string;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '4mb' }));

// Simple security headers suitable for iframe preview
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

function extractBearer(req: Request): string {
  const header = req.headers.authorization || '';
  if (header.toLowerCase().startsWith('bearer ')) {
    return header.slice(7).trim();
  }
  return '';
}

async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  const token = extractBearer(req);
  if (!token) {
    res.status(401).json({ error: 'Please sign in to access your legal workspace.' });
    return;
  }

  const cfg = getServerConfig();
  if (cfg.supabaseConfigured) {
    const sb = createSupabaseUserClient(token);
    if (sb) {
      const { data, error } = await sb.auth.getUser(token);
      if (!error && data?.user) {
        req.user = {
          id: data.user.id,
          email: data.user.email || '',
          fullName:
            (data.user.user_metadata?.full_name as string) ||
            (data.user.email || '').split('@')[0],
          roleLabel: (data.user.user_metadata?.role_label as string) || 'Advocate / Student',
          preferredLanguage: 'en',
          preferredModel: DEFAULT_MODEL_ID,
          authMode: 'supabase',
          emailConfirmed: Boolean(data.user.email_confirmed_at),
        };
        req.authToken = token;
        next();
        return;
      }
    }
  }

  const localUser = findUserBySessionToken(token);
  if (!localUser) {
    res.status(401).json({ error: 'Your session has expired. Please sign in again.' });
    return;
  }
  req.user = toPublicUser(localUser);
  req.authToken = token;
  next();
}

function assertCaseAccess(req: AuthedRequest, res: Response, caseId: string): boolean {
  if (!req.user || !caseId || !isUserCaseMember(req.user.id, caseId)) {
    res.status(403).json({ error: 'You do not have access to this case matter.' });
    return false;
  }
  return true;
}

// =============================================================================
// Persistent Resumable Ingestion Job Processor (Bounded Batches & Retries)
// =============================================================================
const runningJobs = new Set<string>();

async function processIngestionJob(jobId: string, uploadedBuffer?: Buffer): Promise<void> {
  if (runningJobs.has(jobId)) return;
  runningJobs.add(jobId);

  try {
    const s = getState();
    const job = s.jobs.find((j) => j.id === jobId);
    if (!job || job.stage === 'cancelled' || job.stage === 'ready') return;

    const source = s.sources.find((src) => src.id === job.sourceId);
    if (!source || source.isDeleted) {
      job.stage = 'cancelled';
      job.updatedAt = new Date().toISOString();
      persistState();
      return;
    }

    job.attempts += 1;
    job.stage = 'extracting';
    job.progressPct = 18;
    job.lastError = '';
    source.status = 'processing';
    source.errorMessage = '';
    persistState();

    const buffer = uploadedBuffer || readBlobBySourceId(source.id, source.currentVersion);
    if (!buffer) {
      throw new Error('Stored source file could not be read.');
    }

    let rawPages: Array<{ pageNumber: number; rawText: string; method?: 'native' | 'gemini_vision' | 'transcript' | 'web_snapshot' }> = [];
    const cfg = getServerConfig();

    if (source.sourceKind === 'image') {
      job.stage = 'vision_ocr';
      job.progressPct = 38;
      persistState();
      if (cfg.geminiConfigured) {
        const text = await extractTextWithVision({
          base64Data: buffer.toString('base64'),
          mimeType: source.mimeType || 'image/png',
          pageNumber: 1,
        });
        rawPages = [{ pageNumber: 1, rawText: text, method: 'gemini_vision' }];
      } else {
        rawPages = [
          {
            pageNumber: 1,
            rawText:
              '[UNCLEAR] Image uploaded while Gemini Vision OCR is unavailable. Connect GEMINI_API_KEY and click Reprocess, or paste verified text manually.',
            method: 'native',
          },
        ];
      }
    } else if (source.sourceKind === 'audio' || source.sourceKind === 'video') {
      job.stage = 'extracting';
      job.progressPct = 42;
      persistState();
      if (cfg.geminiConfigured && source.sourceKind === 'audio') {
        const transcript = await transcribeMediaAudio({
          base64Data: buffer.toString('base64'),
          mimeType: source.mimeType || 'audio/mpeg',
        });
        rawPages = [{ pageNumber: 1, rawText: transcript, method: 'transcript' }];
      } else {
        rawPages = [
          {
            pageNumber: 1,
            rawText:
              '[00:00] Media file stored securely. Automatic transcription requires live GEMINI_API_KEY or a pasted timestamped transcript.',
            method: 'transcript',
          },
        ];
      }
    } else {
      const extracted = await extractDocumentContent({
        sourceKind: source.sourceKind,
        buffer,
        filename: source.originalFilename,
      });
      if (extracted.isScannedLikely) {
        source.sourceKind = 'scanned_pdf';
      }
      rawPages = extracted.rawPages.map((p) => ({
        pageNumber: p.pageNumber,
        rawText: p.rawText,
        method: 'native',
      }));
    }

    if (source.isDeleted) {
      job.stage = 'cancelled';
      persistState();
      return;
    }

    job.stage = 'chunking';
    job.progressPct = 62;
    job.totalItems = rawPages.length;
    persistState();

    const built = buildDocumentPages({
      sourceId: source.id,
      caseId: source.caseId,
      versionNumber: source.currentVersion,
      rawPages,
    });

    // Replace previous pages & chunks for this source
    s.pages = s.pages.filter((p) => p.sourceId !== source.id);
    s.chunks = s.chunks.filter((c) => c.sourceId !== source.id);
    s.pages.push(...built.pages);

    const combinedSample = built.pages.map((p) => p.cleanedText).join('\n').slice(0, 3000);
    source.documentCategory = classifyDocumentCategory(source.title, combinedSample);
    source.pageCount = built.pages.length;
    source.hasUncertainFields = built.hasUncertainFields;
    if (built.overallSigned !== null) {
      source.isSigned = built.overallSigned;
    }

    const newChunks = chunkDocumentPages({
      sourceId: source.id,
      sourceTitle: source.title,
      caseId: source.caseId,
      versionNumber: source.currentVersion,
      documentCategory: source.documentCategory,
      jurisdiction: source.jurisdiction,
      relevantDate: source.relevantDate,
      pages: built.pages,
    });
    s.chunks.push(...newChunks);

    // Bounded embedding batch (max 8 chunks per pass to respect free-tier quotas)
    job.stage = 'embedding';
    job.progressPct = 78;
    job.totalItems = Math.max(1, newChunks.length);
    persistState();

    if (cfg.geminiConfigured) {
      const batch = newChunks.slice(0, 8);
      for (let i = 0; i < batch.length; i++) {
        if (source.isDeleted) break;
        const vec = await embedText(batch[i].content);
        if (vec) s.embeddings[batch[i].id] = vec;
        job.batchCursor = i + 1;
        job.progressPct = Math.min(96, 78 + Math.round(((i + 1) / Math.max(1, batch.length)) * 18));
      }
    }

    if (source.isDeleted) {
      job.stage = 'cancelled';
      persistState();
      return;
    }

    job.stage = 'ready';
    job.progressPct = 100;
    job.updatedAt = new Date().toISOString();
    source.status = built.hasUncertainFields || source.sourceKind === 'scanned_pdf' ? 'ocr_review' : 'ready';
    source.updatedAt = new Date().toISOString();
    persistState();
  } catch (err) {
    const s = getState();
    const job = s.jobs.find((j) => j.id === jobId);
    const source = job ? s.sources.find((src) => src.id === job.sourceId) : undefined;
    const message = err instanceof Error ? err.message : 'Document processing failed.';
    if (job) {
      job.lastError = sanitizeGeminiError(message);
      job.stage = job.attempts < job.maxAttempts ? 'queued' : 'failed';
      job.updatedAt = new Date().toISOString();
    }
    if (source && !source.isDeleted) {
      source.status = 'failed';
      source.errorMessage = sanitizeGeminiError(message);
      source.updatedAt = new Date().toISOString();
    }
    persistState();
  } finally {
    runningJobs.delete(jobId);
  }
}

// =============================================================================
// Public Status & Auth Endpoints
// =============================================================================
app.get('/api/status', (_req, res) => {
  const cfg = getServerConfig();
  res.json({
    supabaseConfigured: cfg.supabaseConfigured,
    geminiConfigured: cfg.geminiConfigured,
    authMode: cfg.supabaseConfigured ? 'supabase' : 'local',
    activeModel: DEFAULT_MODEL_ID,
    siteUrl: cfg.siteUrl,
    storageMode: cfg.supabaseConfigured ? 'supabase_private_buckets' : 'local_isolated',
  });
});

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8, 'Password must be at least 8 characters.'),
  fullName: z.string().min(1).max(120),
  roleLabel: z.string().max(80).optional(),
});

app.post('/api/auth/register', async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid registration details.' });
    return;
  }

  const cfg = getServerConfig();
  if (cfg.supabaseConfigured) {
    const sb = createSupabaseUserClient('');
    if (sb) {
      const { data, error } = await sb.auth.signUp({
        email: parsed.data.email,
        password: parsed.data.password,
        options: {
          emailRedirectTo: `${cfg.siteUrl}/`,
          data: { full_name: parsed.data.fullName, role_label: parsed.data.roleLabel || 'Advocate / Student' },
        },
      });
      if (error) {
        res.status(400).json({ error: error.message });
        return;
      }
      if (!data.session) {
        res.json({
          requiresEmailConfirmation: true,
          message: `Verification link sent to ${parsed.data.email}. Confirm your email to sign in.`,
        });
        return;
      }
      res.json({
        token: data.session.access_token,
        user: {
          id: data.user?.id || '',
          email: parsed.data.email,
          fullName: parsed.data.fullName,
          roleLabel: parsed.data.roleLabel || 'Advocate / Student',
          preferredLanguage: 'en',
          preferredModel: DEFAULT_MODEL_ID,
          authMode: 'supabase',
          emailConfirmed: true,
        },
      });
      return;
    }
  }

  const created = registerLocalUser(parsed.data);
  if (created.error || !created.user) {
    res.status(409).json({ error: created.error || 'Could not create account.' });
    return;
  }

  // Seed fictional Indian sample case automatically so beginners start with rich evidence
  await seedSampleCaseForUser(created.user.id);
  const token = createSessionForUser(created.user.id);
  res.status(201).json({
    token,
    user: toPublicUser(created.user),
    message: 'Account created and fictional sample case loaded.',
  });
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

app.post('/api/auth/login', async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter a valid email and password.' });
    return;
  }

  const cfg = getServerConfig();
  if (cfg.supabaseConfigured) {
    const sb = createSupabaseUserClient('');
    if (sb) {
      const { data, error } = await sb.auth.signInWithPassword(parsed.data);
      if (error || !data.session || !data.user) {
        res.status(401).json({ error: error?.message || 'Invalid email or password.' });
        return;
      }
      res.json({
        token: data.session.access_token,
        user: {
          id: data.user.id,
          email: data.user.email || '',
          fullName: (data.user.user_metadata?.full_name as string) || data.user.email || 'Member',
          roleLabel: (data.user.user_metadata?.role_label as string) || 'Advocate / Student',
          preferredLanguage: 'en',
          preferredModel: DEFAULT_MODEL_ID,
          authMode: 'supabase',
          emailConfirmed: Boolean(data.user.email_confirmed_at),
        },
      });
      return;
    }
  }

  const user = verifyLocalCredentials(parsed.data.email, parsed.data.password);
  if (!user) {
    res.status(401).json({ error: 'Incorrect email or password.' });
    return;
  }
  const token = createSessionForUser(user.id);
  res.json({ token, user: toPublicUser(user) });
});

app.post('/api/auth/reset-request', async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (!email) {
    res.status(400).json({ error: 'Please enter your email address.' });
    return;
  }
  const cfg = getServerConfig();
  if (cfg.supabaseConfigured) {
    const sb = createSupabaseUserClient('');
    if (sb) {
      await sb.auth.resetPasswordForEmail(email, { redirectTo: `${cfg.siteUrl}/?reset=1` });
    }
  }
  res.json({
    ok: true,
    message:
      'If an account matches this email, password reset instructions have been prepared using your configured Site URL.',
  });
});

app.post('/api/auth/logout', (req, res) => {
  const token = extractBearer(req);
  if (token) revokeSessionToken(token);
  res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
  res.json({ user: req.user });
});

// =============================================================================
// Settings: Model Discovery, Connection Test & Preferences
// =============================================================================
app.get('/api/settings/models', requireAuth, async (_req, res) => {
  const result = await discoverModels();
  res.json(result);
});

app.post('/api/settings/test-connection', requireAuth, async (req, res) => {
  const modelId = typeof req.body?.model === 'string' ? req.body.model : DEFAULT_MODEL_ID;
  const result = await testGeminiConnection(modelId);
  res.json(result);
});

app.patch('/api/settings/preferences', requireAuth, (req: AuthedRequest, res) => {
  const s = getState();
  const user = s.users.find((u) => u.id === req.user!.id);
  if (user) {
    if (['en', 'hi', 'hinglish'].includes(req.body?.preferredLanguage)) {
      user.preferredLanguage = req.body.preferredLanguage;
    }
    if (typeof req.body?.preferredModel === 'string' && req.body.preferredModel.trim()) {
      user.preferredModel = req.body.preferredModel.trim().slice(0, 80);
    }
    if (typeof req.body?.fullName === 'string' && req.body.fullName.trim()) {
      user.fullName = req.body.fullName.trim().slice(0, 120);
    }
    persistState();
    res.json({ user: toPublicUser(user) });
    return;
  }
  res.json({ user: req.user });
});

// =============================================================================
// Cases (Matters)
// =============================================================================
app.get('/api/cases', requireAuth, (req: AuthedRequest, res) => {
  res.json({ cases: getUserCases(req.user!.id) });
});

app.post('/api/cases', requireAuth, (req: AuthedRequest, res) => {
  const schema = z.object({
    title: z.string().min(2).max(160),
    matterNumber: z.string().max(80).optional(),
    jurisdiction: z.string().max(80).optional(),
    courtOrForum: z.string().max(120).optional(),
    summary: z.string().max(800).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid case details.' });
    return;
  }
  const s = getState();
  const now = new Date().toISOString();
  const newCase: LegalCase = {
    id: crypto.randomUUID(),
    ownerId: req.user!.id,
    title: parsed.data.title.trim(),
    matterNumber: parsed.data.matterNumber?.trim() || '',
    jurisdiction: parsed.data.jurisdiction?.trim() || 'India',
    courtOrForum: parsed.data.courtOrForum?.trim() || '',
    summary: parsed.data.summary?.trim() || '',
    status: 'active',
    isSample: false,
    createdAt: now,
    updatedAt: now,
  };
  s.cases.push(newCase);
  s.caseMembers.push({ caseId: newCase.id, userId: req.user!.id, role: 'owner' });
  persistState();
  res.status(201).json({ case: { ...newCase, sourceCount: 0 } });
});

app.post('/api/cases/load-sample', requireAuth, async (req: AuthedRequest, res) => {
  const sample = await seedSampleCaseForUser(req.user!.id);
  res.json({ case: sample });
});

app.delete('/api/cases/:caseId', requireAuth, (req: AuthedRequest, res) => {
  const { caseId } = req.params;
  if (!assertCaseAccess(req, res, caseId)) return;
  const s = getState();
  const target = s.cases.find((c) => c.id === caseId);
  if (!target || target.ownerId !== req.user!.id) {
    res.status(403).json({ error: 'Only the case owner can delete this matter.' });
    return;
  }
  const sourceIds = s.sources.filter((src) => src.caseId === caseId).map((src) => src.id);
  for (const sid of sourceIds) deleteBlobsForSource(sid);
  s.sources = s.sources.filter((src) => src.caseId !== caseId);
  s.pages = s.pages.filter((p) => p.caseId !== caseId);
  s.chunks = s.chunks.filter((c) => c.caseId !== caseId);
  s.jobs = s.jobs.filter((j) => j.caseId !== caseId);
  s.conversations = s.conversations.filter((conv) => conv.caseId !== caseId);
  s.savedAnswers = s.savedAnswers.filter((sa) => sa.caseId !== caseId);
  s.webSources = s.webSources.filter((ws) => ws.caseId !== caseId);
  s.collections = s.collections.filter((col) => col.caseId !== caseId);
  s.caseMembers = s.caseMembers.filter((m) => m.caseId !== caseId);
  s.cases = s.cases.filter((c) => c.id !== caseId);
  persistState();
  res.json({ ok: true });
});

// =============================================================================
// Knowledge Base: Sources, Collections, Uploads, Pasted Text, Correction & Jobs
// =============================================================================
app.get('/api/cases/:caseId/sources', requireAuth, (req: AuthedRequest, res) => {
  const { caseId } = req.params;
  if (!assertCaseAccess(req, res, caseId)) return;
  const s = getState();
  const sources = s.sources
    .filter((src) => src.caseId === caseId && !src.isDeleted)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const collections = s.collections.filter((c) => c.caseId === caseId);
  const jobs = s.jobs.filter((j) => j.caseId === caseId).slice(-25).reverse();
  const suggestions = getSampleConversationQuestions(sources);
  res.json({ sources, collections, jobs, suggestions });
});

app.post('/api/cases/:caseId/collections', requireAuth, (req: AuthedRequest, res) => {
  const { caseId } = req.params;
  if (!assertCaseAccess(req, res, caseId)) return;
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!name) {
    res.status(400).json({ error: 'Enter a collection name.' });
    return;
  }
  const s = getState();
  const item = {
    id: crypto.randomUUID(),
    caseId,
    name: name.slice(0, 80),
    description: typeof req.body?.description === 'string' ? req.body.description.slice(0, 240) : '',
    createdAt: new Date().toISOString(),
  };
  s.collections.push(item);
  persistState();
  res.status(201).json({ collection: item });
});

app.post('/api/cases/:caseId/sources/upload', requireAuth, upload.single('file'), async (req: AuthedRequest, res) => {
  const { caseId } = req.params;
  if (!assertCaseAccess(req, res, caseId)) return;

  const file = req.file;
  if (!file) {
    res.status(400).json({ error: 'Please select a file to upload.' });
    return;
  }

  const check = validateUploadFile(file.originalname, file.mimetype, file.size);
  if (!check.ok) {
    res.status(400).json({ error: check.error });
    return;
  }

  const s = getState();
  const now = new Date().toISOString();
  const hash = sha256Hex(file.buffer);
  const duplicate = s.sources.find((src) => src.caseId === caseId && !src.isDeleted && src.sha256Hash === hash);

  const safeName = sanitizeFilename(file.originalname);
  const ext = path.extname(safeName) || '.bin';
  const sourceId = crypto.randomUUID();
  saveBlob(sourceId, 1, ext, file.buffer);

  // If Supabase private storage is configured, mirror the encrypted upload directly there too
  const admin = getSupabaseAdmin();
  if (admin) {
    await admin.storage
      .from('case-documents')
      .upload(`${caseId}/${sourceId}/v1_${safeName}`, file.buffer, {
        contentType: file.mimetype,
        upsert: false,
      })
      .catch(() => null);
  }

  const rawTitle = typeof req.body?.title === 'string' && req.body.title.trim()
    ? req.body.title.trim()
    : file.originalname.replace(/\.[^.]+$/, '');
  const tagsRaw = typeof req.body?.tags === 'string' ? req.body.tags : '';
  const tags = tagsRaw.split(',').map((t: string) => t.trim().toLowerCase()).filter(Boolean).slice(0, 10);
  const collectionId = typeof req.body?.collectionId === 'string' && req.body.collectionId ? req.body.collectionId : null;
  const jurisdiction = typeof req.body?.jurisdiction === 'string' && req.body.jurisdiction.trim() ? req.body.jurisdiction.trim() : 'India';
  const relevantDate = typeof req.body?.relevantDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.relevantDate) ? req.body.relevantDate : null;
  const sourceKind = detectSourceKind(file.originalname, file.mimetype);

  const newSource: LegalSource = {
    id: sourceId,
    caseId,
    collectionId,
    uploadedBy: req.user!.id,
    title: rawTitle.slice(0, 160),
    originalFilename: safeName,
    sourceKind,
    documentCategory: 'case_record',
    jurisdiction,
    relevantDate,
    mimeType: file.mimetype || 'application/octet-stream',
    byteSize: file.size,
    sha256Hash: hash,
    tags,
    currentVersion: 1,
    status: 'queued',
    errorMessage: '',
    pageCount: 0,
    hasUncertainFields: false,
    isSigned: null,
    isDeleted: false,
    approvedForAnswers: true,
    duplicateOfId: duplicate ? duplicate.id : null,
    hasPdfBinary: sourceKind === 'pdf' || sourceKind === 'scanned_pdf',
    createdAt: now,
    updatedAt: now,
    versions: [{ versionNumber: 1, sha256Hash: hash, changeNote: 'Initial upload', createdAt: now, createdBy: req.user!.id }],
  };

  const job: IngestionJob = {
    id: crypto.randomUUID(),
    caseId,
    sourceId,
    sourceTitle: newSource.title,
    stage: 'queued',
    progressPct: 8,
    batchCursor: 0,
    totalItems: 1,
    attempts: 0,
    maxAttempts: 3,
    lastError: '',
    updatedAt: now,
  };

  s.sources.push(newSource);
  s.jobs.push(job);
  persistState();

  // Start async processing without blocking upload response
  setImmediate(() => {
    void processIngestionJob(job.id, file.buffer);
  });

  res.status(202).json({
    source: newSource,
    job,
    duplicateWarning: duplicate ? `Matches existing file "${duplicate.title}". Saved separately for review.` : undefined,
  });
});

app.post('/api/cases/:caseId/sources/paste', requireAuth, async (req: AuthedRequest, res) => {
  const { caseId } = req.params;
  if (!assertCaseAccess(req, res, caseId)) return;

  const schema = z.object({
    title: z.string().min(2).max(160),
    text: z.string().min(10).max(200000),
    tags: z.array(z.string()).optional(),
    collectionId: z.string().nullable().optional(),
    jurisdiction: z.string().optional(),
    relevantDate: z.string().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter a title and pasted text.' });
    return;
  }

  const s = getState();
  const now = new Date().toISOString();
  const buffer = Buffer.from(parsed.data.text, 'utf8');
  const sourceId = crypto.randomUUID();
  saveBlob(sourceId, 1, '.txt', buffer);

  const hash = sha256Hex(buffer);
  const newSource: LegalSource = {
    id: sourceId,
    caseId,
    collectionId: parsed.data.collectionId || null,
    uploadedBy: req.user!.id,
    title: parsed.data.title.trim(),
    originalFilename: 'pasted_note.txt',
    sourceKind: 'pasted_text',
    documentCategory: classifyDocumentCategory(parsed.data.title, parsed.data.text),
    jurisdiction: parsed.data.jurisdiction || 'India',
    relevantDate: parsed.data.relevantDate || null,
    mimeType: 'text/plain',
    byteSize: buffer.length,
    sha256Hash: hash,
    tags: (parsed.data.tags || []).slice(0, 10),
    currentVersion: 1,
    status: 'queued',
    errorMessage: '',
    pageCount: 0,
    hasUncertainFields: false,
    isSigned: null,
    isDeleted: false,
    approvedForAnswers: true,
    hasPdfBinary: false,
    createdAt: now,
    updatedAt: now,
    versions: [{ versionNumber: 1, sha256Hash: hash, changeNote: 'Pasted text', createdAt: now, createdBy: req.user!.id }],
  };
  const job: IngestionJob = {
    id: crypto.randomUUID(),
    caseId,
    sourceId,
    sourceTitle: newSource.title,
    stage: 'queued',
    progressPct: 10,
    batchCursor: 0,
    totalItems: 1,
    attempts: 0,
    maxAttempts: 3,
    lastError: '',
    updatedAt: now,
  };
  s.sources.push(newSource);
  s.jobs.push(job);
  persistState();

  await processIngestionJob(job.id, buffer);
  res.status(201).json({ source: newSource, job });
});

app.get('/api/cases/:caseId/sources/:sourceId/detail', requireAuth, (req: AuthedRequest, res) => {
  const { caseId, sourceId } = req.params;
  if (!assertCaseAccess(req, res, caseId)) return;
  const s = getState();
  const source = s.sources.find((src) => src.id === sourceId && src.caseId === caseId && !src.isDeleted);
  if (!source) {
    res.status(404).json({ error: 'Source not found or deleted.' });
    return;
  }
  const pages = s.pages
    .filter((p) => p.sourceId === sourceId && p.versionNumber === source.currentVersion)
    .sort((a, b) => a.pageNumber - b.pageNumber);
  res.json({ source, pages });
});

// Stream PDF binary safely with auth check (used by PDF.js viewer)
app.get('/api/cases/:caseId/sources/:sourceId/file', requireAuth, (req: AuthedRequest, res) => {
  const { caseId, sourceId } = req.params;
  if (!assertCaseAccess(req, res, caseId)) return;
  const s = getState();
  const source = s.sources.find((src) => src.id === sourceId && src.caseId === caseId && !src.isDeleted);
  if (!source) {
    res.status(404).json({ error: 'Source not found or deleted.' });
    return;
  }
  const buf = readBlobBySourceId(source.id, source.currentVersion);
  if (!buf) {
    res.status(404).json({ error: 'Binary file not available for this source.' });
    return;
  }
  res.setHeader('Content-Type', source.mimeType || 'application/octet-stream');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Disposition', `inline; filename="${sanitizeFilename(source.originalFilename)}"`);
  res.send(buf);
});

// Manual OCR text correction & version bump
app.patch('/api/cases/:caseId/sources/:sourceId/pages/:pageNumber', requireAuth, (req: AuthedRequest, res) => {
  const { caseId, sourceId, pageNumber } = req.params;
  if (!assertCaseAccess(req, res, caseId)) return;
  const correctedText = typeof req.body?.cleanedText === 'string' ? req.body.cleanedText.trim() : '';
  if (!correctedText) {
    res.status(400).json({ error: 'Corrected text cannot be empty.' });
    return;
  }
  const s = getState();
  const source = s.sources.find((src) => src.id === sourceId && src.caseId === caseId && !src.isDeleted);
  if (!source) {
    res.status(404).json({ error: 'Source not found.' });
    return;
  }
  const pNum = Number(pageNumber);
  const page = s.pages.find((p) => p.sourceId === sourceId && p.pageNumber === pNum && p.versionNumber === source.currentVersion);
  if (!page) {
    res.status(404).json({ error: 'Page not found.' });
    return;
  }
  page.cleanedText = correctedText;
  page.extractionMethod = 'manual_correction';
  page.needsReview = false;
  page.qualityScore = 1;
  source.updatedAt = new Date().toISOString();

  // Re-chunk source after correction
  const allPages = s.pages.filter((p) => p.sourceId === sourceId && p.versionNumber === source.currentVersion);
  source.hasUncertainFields = allPages.some((p) => p.needsReview);
  source.status = source.hasUncertainFields ? 'ocr_review' : 'ready';
  s.chunks = s.chunks.filter((c) => c.sourceId !== sourceId);
  s.chunks.push(
    ...chunkDocumentPages({
      sourceId: source.id,
      sourceTitle: source.title,
      caseId,
      versionNumber: source.currentVersion,
      documentCategory: source.documentCategory,
      jurisdiction: source.jurisdiction,
      relevantDate: source.relevantDate,
      pages: allPages,
    }),
  );
  persistState();
  res.json({ source, page });
});

// Toggle approval or update tags
app.patch('/api/cases/:caseId/sources/:sourceId', requireAuth, (req: AuthedRequest, res) => {
  const { caseId, sourceId } = req.params;
  if (!assertCaseAccess(req, res, caseId)) return;
  const s = getState();
  const source = s.sources.find((src) => src.id === sourceId && src.caseId === caseId && !src.isDeleted);
  if (!source) {
    res.status(404).json({ error: 'Source not found.' });
    return;
  }
  if (typeof req.body?.approvedForAnswers === 'boolean') {
    source.approvedForAnswers = req.body.approvedForAnswers;
  }
  if (Array.isArray(req.body?.tags)) {
    source.tags = req.body.tags.map((t: unknown) => String(t).trim()).filter(Boolean).slice(0, 12);
  }
  if (typeof req.body?.title === 'string' && req.body.title.trim()) {
    source.title = req.body.title.trim().slice(0, 160);
  }
  source.updatedAt = new Date().toISOString();
  persistState();
  res.json({ source });
});

// Reprocess / Retry ingestion job
app.post('/api/cases/:caseId/sources/:sourceId/reprocess', requireAuth, async (req: AuthedRequest, res) => {
  const { caseId, sourceId } = req.params;
  if (!assertCaseAccess(req, res, caseId)) return;
  const s = getState();
  const source = s.sources.find((src) => src.id === sourceId && src.caseId === caseId && !src.isDeleted);
  if (!source) {
    res.status(404).json({ error: 'Source not found.' });
    return;
  }
  const job: IngestionJob = {
    id: crypto.randomUUID(),
    caseId,
    sourceId: source.id,
    sourceTitle: source.title,
    stage: 'queued',
    progressPct: 10,
    batchCursor: 0,
    totalItems: Math.max(1, source.pageCount),
    attempts: 0,
    maxAttempts: 3,
    lastError: '',
    updatedAt: new Date().toISOString(),
  };
  s.jobs.push(job);
  source.status = 'queued';
  persistState();
  setImmediate(() => {
    void processIngestionJob(job.id);
  });
  res.json({ job, source });
});

// Immediate disable + purge derived data
app.delete('/api/cases/:caseId/sources/:sourceId', requireAuth, (req: AuthedRequest, res) => {
  const { caseId, sourceId } = req.params;
  if (!assertCaseAccess(req, res, caseId)) return;
  const s = getState();
  const source = s.sources.find((src) => src.id === sourceId && src.caseId === caseId);
  if (!source) {
    res.status(404).json({ error: 'Source not found.' });
    return;
  }
  // 1. Immediately disable from all queries & answers
  source.isDeleted = true;
  source.approvedForAnswers = false;
  source.status = 'disabled';
  source.updatedAt = new Date().toISOString();

  // 2. Purge derived pages, chunks, embeddings, jobs, and binary blobs
  const purgedChunkIds = s.chunks.filter((c) => c.sourceId === sourceId).map((c) => c.id);
  for (const cid of purgedChunkIds) delete s.embeddings[cid];
  s.pages = s.pages.filter((p) => p.sourceId !== sourceId);
  s.chunks = s.chunks.filter((c) => c.sourceId !== sourceId);
  s.jobs = s.jobs.filter((j) => j.sourceId !== sourceId);
  for (const conv of s.conversations) {
    conv.selectedSourceIds = conv.selectedSourceIds.filter((id) => id !== sourceId);
  }
  deleteBlobsForSource(sourceId);
  persistState();

  res.json({ ok: true, purgedChunks: purgedChunkIds.length });
});

// =============================================================================
// Authorised Public Website & Sitemap Import (with SSRF Protection)
// =============================================================================
app.get('/api/cases/:caseId/web-sources', requireAuth, (req: AuthedRequest, res) => {
  const { caseId } = req.params;
  if (!assertCaseAccess(req, res, caseId)) return;
  const s = getState();
  res.json({ webSources: s.webSources.filter((ws) => ws.caseId === caseId) });
});

app.post('/api/cases/:caseId/web-sources/import', requireAuth, async (req: AuthedRequest, res) => {
  const { caseId } = req.params;
  if (!assertCaseAccess(req, res, caseId)) return;
  const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
  const check = await validateSafePublicUrl(rawUrl);
  if (!check.ok || !check.url) {
    res.status(400).json({ error: check.error || 'URL blocked by security policy.' });
    return;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    const resp = await fetch(check.url.toString(), {
      signal: controller.signal,
      redirect: 'manual',
      headers: { 'User-Agent': 'CaseleafAI-ResearchBot/1.0' },
    });
    clearTimeout(timer);

    if (resp.status >= 300 && resp.status < 400) {
      res.status(400).json({ error: 'Redirecting URLs require importing the final destination directly.' });
      return;
    }
    if (!resp.ok) {
      res.status(400).json({ error: `Website returned HTTP ${resp.status}. Respecting access restrictions.` });
      return;
    }
    const html = await resp.text();
    const $ = cheerio.load(html);
    $('script, style, noscript, nav, footer').remove();
    const pageTitle = $('title').text().trim() || check.url.hostname;
    const textContent = $('body').text().replace(/\s+/g, ' ').trim().slice(0, 60000);

    if (!textContent) {
      res.status(400).json({ error: 'No readable text could be extracted from this page.' });
      return;
    }

    const s = getState();
    const now = new Date().toISOString();
    const hash = sha256Hex(textContent);

    // Create source pending user approval before being used in answers
    const sourceId = crypto.randomUUID();
    saveBlob(sourceId, 1, '.txt', Buffer.from(textContent, 'utf8'));
    const built = buildDocumentPages({
      sourceId,
      caseId,
      versionNumber: 1,
      rawPages: [{ pageNumber: 1, rawText: textContent, method: 'web_snapshot' }],
    });
    const newSource: LegalSource = {
      id: sourceId,
      caseId,
      collectionId: null,
      uploadedBy: req.user!.id,
      title: pageTitle.slice(0, 140),
      originalFilename: 'web_snapshot.txt',
      sourceKind: 'web_page',
      documentCategory: classifyDocumentCategory(pageTitle, textContent),
      jurisdiction: 'India',
      relevantDate: now.slice(0, 10),
      mimeType: 'text/plain',
      byteSize: Buffer.byteLength(textContent, 'utf8'),
      sha256Hash: hash,
      tags: ['web-snapshot'],
      currentVersion: 1,
      status: 'ready',
      errorMessage: '',
      pageCount: built.pages.length,
      hasUncertainFields: false,
      isSigned: null,
      isDeleted: false,
      approvedForAnswers: false, // Requires explicit approval
      sourceUrl: check.url.toString(),
      hasPdfBinary: false,
      createdAt: now,
      updatedAt: now,
      versions: [{ versionNumber: 1, sha256Hash: hash, changeNote: 'Imported web snapshot', createdAt: now, createdBy: req.user!.id }],
    };

    const webSourceId = crypto.randomUUID();
    const webSource = {
      id: webSourceId,
      caseId,
      sourceId,
      url: check.url.toString(),
      title: pageTitle.slice(0, 140),
      refreshIntervalHours: 168,
      lastFetchedAt: now,
      approvalStatus: 'pending' as const,
      contentHash: hash,
      createdAt: now,
      snapshots: [
        {
          id: crypto.randomUUID(),
          webSourceId,
          contentText: textContent,
          contentHash: hash,
          diffSummary: 'Initial imported snapshot — review and approve to include in answers.',
          fetchedAt: now,
        },
      ],
    };

    s.sources.push(newSource);
    s.pages.push(...built.pages);
    s.chunks.push(
      ...chunkDocumentPages({
        sourceId,
        sourceTitle: newSource.title,
        caseId,
        versionNumber: 1,
        documentCategory: newSource.documentCategory,
        jurisdiction: 'India',
        relevantDate: newSource.relevantDate,
        pages: built.pages,
      }),
    );
    s.webSources.push(webSource);
    persistState();
    res.status(201).json({ webSource, source: newSource });
  } catch {
    res.status(400).json({ error: 'Unable to fetch this public page within the timeout limit.' });
  }
});

app.patch('/api/cases/:caseId/web-sources/:webSourceId/approval', requireAuth, (req: AuthedRequest, res) => {
  const { caseId, webSourceId } = req.params;
  if (!assertCaseAccess(req, res, caseId)) return;
  const status = req.body?.approvalStatus;
  if (status !== 'approved' && status !== 'rejected') {
    res.status(400).json({ error: 'Invalid approval status.' });
    return;
  }
  const s = getState();
  const ws = s.webSources.find((w) => w.id === webSourceId && w.caseId === caseId);
  if (!ws) {
    res.status(404).json({ error: 'Website source not found.' });
    return;
  }
  ws.approvalStatus = status;
  if (ws.sourceId) {
    const linked = s.sources.find((src) => src.id === ws.sourceId && src.caseId === caseId);
    if (linked) linked.approvedForAnswers = status === 'approved';
  }
  persistState();
  res.json({ webSource: ws });
});

// =============================================================================
// Conversations, Searchable History, Saved Answers & Verified Legal Chat
// =============================================================================
app.get('/api/cases/:caseId/conversations', requireAuth, (req: AuthedRequest, res) => {
  const { caseId } = req.params;
  if (!assertCaseAccess(req, res, caseId)) return;
  const search = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
  const s = getState();
  const convs = s.conversations
    .filter((c) => c.caseId === caseId && c.userId === req.user!.id)
    .filter((c) => {
      if (!search) return true;
      return (
        c.title.toLowerCase().includes(search) ||
        c.messages.some((m) => m.content.toLowerCase().includes(search))
      );
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map(toConversationSummary);
  res.json({ conversations: convs });
});

app.post('/api/cases/:caseId/conversations', requireAuth, (req: AuthedRequest, res) => {
  const { caseId } = req.params;
  if (!assertCaseAccess(req, res, caseId)) return;
  const s = getState();
  const activeSourceIds = s.sources
    .filter((src) => src.caseId === caseId && !src.isDeleted && src.approvedForAnswers)
    .map((src) => src.id);
  const conv = {
    id: crypto.randomUUID(),
    caseId,
    userId: req.user!.id,
    title: typeof req.body?.title === 'string' && req.body.title.trim() ? req.body.title.trim().slice(0, 120) : 'New Research',
    selectedSourceIds: Array.isArray(req.body?.selectedSourceIds) ? req.body.selectedSourceIds : activeSourceIds,
    language: (['en', 'hi', 'hinglish'].includes(req.body?.language) ? req.body.language : 'en') as LanguageOption,
    mode: (req.body?.mode === 'local_search' ? 'local_search' : 'gemini') as RetrievalMode,
    messages: [],
    updatedAt: new Date().toISOString(),
  };
  s.conversations.push(conv);
  persistState();
  res.status(201).json({ conversation: toConversationSummary(conv), messages: [] });
});

app.get('/api/cases/:caseId/conversations/:convId', requireAuth, (req: AuthedRequest, res) => {
  const { caseId, convId } = req.params;
  if (!assertCaseAccess(req, res, caseId)) return;
  const s = getState();
  const conv = s.conversations.find((c) => c.id === convId && c.caseId === caseId && c.userId === req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }
  res.json({ conversation: toConversationSummary(conv), messages: conv.messages });
});

app.delete('/api/cases/:caseId/conversations/:convId', requireAuth, (req: AuthedRequest, res) => {
  const { caseId, convId } = req.params;
  if (!assertCaseAccess(req, res, caseId)) return;
  const s = getState();
  s.conversations = s.conversations.filter(
    (c) => !(c.id === convId && c.caseId === caseId && c.userId === req.user!.id),
  );
  persistState();
  res.json({ ok: true });
});

app.delete('/api/cases/:caseId/conversations/:convId/messages/:msgId', requireAuth, (req: AuthedRequest, res) => {
  const { caseId, convId, msgId } = req.params;
  if (!assertCaseAccess(req, res, caseId)) return;
  const s = getState();
  const conv = s.conversations.find((c) => c.id === convId && c.caseId === caseId && c.userId === req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }
  conv.messages = conv.messages.filter((m) => m.id !== msgId);
  conv.updatedAt = new Date().toISOString();
  persistState();
  res.json({ ok: true, messages: conv.messages });
});

const chatSchema = z.object({
  conversationId: z.string(),
  question: z.string().min(1).max(6000),
  selectedSourceIds: z.array(z.string()).optional(),
  language: z.enum(['en', 'hi', 'hinglish']).optional(),
  mode: z.enum(['gemini', 'local_search']).optional(),
  toolPreset: z
    .enum([
      'chat',
      'agreement_review',
      'legal_risks',
      'student_explain',
      'timeline',
      'opposing_arguments',
      'broad_summary',
      'custom_template',
    ])
    .optional(),
  model: z.string().optional(),
  jurisdiction: z.string().optional(),
  dateFrom: z.string().optional(),
  dateTo: z.string().optional(),
  editMessageId: z.string().optional(),
});

app.post('/api/cases/:caseId/chat', requireAuth, async (req: AuthedRequest, res) => {
  const { caseId } = req.params;
  if (!assertCaseAccess(req, res, caseId)) return;
  const parsed = chatSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter a question.' });
    return;
  }

  const s = getState();
  const conv = s.conversations.find(
    (c) => c.id === parsed.data.conversationId && c.caseId === caseId && c.userId === req.user!.id,
  );
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }

  // Handle edit / retry truncation cleanly
  if (parsed.data.editMessageId) {
    const idx = conv.messages.findIndex((m) => m.id === parsed.data.editMessageId);
    if (idx >= 0) conv.messages = conv.messages.slice(0, idx);
  }

  const language: LanguageOption = parsed.data.language || conv.language || 'en';
  const requestedMode: RetrievalMode = parsed.data.mode || conv.mode || 'gemini';
  const toolPreset: ToolPreset = parsed.data.toolPreset || 'chat';
  const selectedSourceIds = parsed.data.selectedSourceIds ?? conv.selectedSourceIds;

  conv.language = language;
  conv.mode = requestedMode;
  conv.selectedSourceIds = selectedSourceIds;
  if (conv.messages.length === 0 && conv.title === 'New Research') {
    conv.title = parsed.data.question.slice(0, 68);
  }

  const userMsg = {
    id: crypto.randomUUID(),
    conversationId: conv.id,
    caseId,
    role: 'user' as const,
    content: parsed.data.question,
    modelUsed: '',
    retrievalMode: requestedMode,
    toolPreset,
    citations: [] as CitationItem[],
    gaps: [] as string[],
    contraryNotes: [] as string[],
    createdAt: new Date().toISOString(),
  };
  conv.messages.push(userMsg);

  // Build strict permission-checked source map
  const allowedSources = s.sources.filter(
    (src) => src.caseId === caseId && !src.isDeleted && src.approvedForAnswers,
  );
  const allowedSourcesById = new Map(allowedSources.map((src) => [src.id, src]));
  const allCaseChunks = s.chunks.filter((c) => c.caseId === caseId && c.isActive);
  const embMap = new Map(Object.entries(s.embeddings));

  const cfg = getServerConfig();
  const useGemini = requestedMode === 'gemini' && cfg.geminiConfigured;
  const queryEmbedding = useGemini ? await embedText(parsed.data.question) : null;

  const retrieved = retrieveEvidence({
    query: parsed.data.question,
    history: conv.messages.slice(0, -1),
    allCaseChunks,
    allowedSourcesById,
    embeddingsByChunkId: embMap,
    queryEmbedding,
    selectedSourceIds,
    jurisdiction: parsed.data.jurisdiction,
    dateFrom: parsed.data.dateFrom,
    dateTo: parsed.data.dateTo,
    broadSummary: toolPreset === 'broad_summary',
    topK: toolPreset === 'broad_summary' ? 16 : 10,
  });

  let assistantContent = '';
  let verifiedCitations: CitationItem[] = [];
  let gaps: string[] = [];
  let contraryNotes: string[] = [];
  let modelUsed = 'local-search';
  let suggestedFollowUps: string[] = [];
  let geminiNotice = '';

  if (useGemini) {
    try {
      const targetModel = parsed.data.model || DEFAULT_MODEL_ID;
      let structured = await generateStructuredLegalAnswer({
        question: parsed.data.question,
        history: conv.messages.slice(0, -1),
        evidence: retrieved.chunks,
        language,
        toolPreset,
        modelId: targetModel,
      });

      let verification = verifyProposedClaims({
        caseId,
        claims: structured.claims,
        allowedChunks: retrieved.chunks,
        allowedSourcesById,
      });

      // Retry once if verifier rejected claims or output was empty
      if (
        (structured.claims.length > 0 && verification.verifiedCitations.length === 0) ||
        !structured.answerMarkdown.trim()
      ) {
        structured = await generateStructuredLegalAnswer({
          question: parsed.data.question,
          history: conv.messages.slice(0, -1),
          evidence: retrieved.chunks,
          language,
          toolPreset,
          modelId: targetModel,
          retryNote:
            'Previous output contained quotes that could not be verified verbatim. Copy exactQuote strictly character-for-character from the provided evidence blocks, or omit unsupported claims.',
        });
        verification = verifyProposedClaims({
          caseId,
          claims: structured.claims,
          allowedChunks: retrieved.chunks,
          allowedSourcesById,
        });
      }

      assistantContent =
        structured.answerMarkdown.trim() ||
        'I reviewed your selected sources, but could not verify supporting text for that question.';
      verifiedCitations = verification.verifiedCitations;
      gaps = [...structured.gaps, ...verification.gaps];
      contraryNotes = structured.contraryNotes;
      suggestedFollowUps = structured.suggestedFollowUps;
      modelUsed = targetModel;
    } catch (err) {
      geminiNotice = sanitizeGeminiError(err instanceof Error ? err.message : 'Gemini call failed.');
    }
  }

  // Separate explicit Local Search path (or transparent fallback message when Gemini unavailable)
  if (!assistantContent) {
    const localBuilt = buildLocalSearchAnswer({
      question: parsed.data.question,
      chunks: retrieved.chunks,
      allowedSourcesById,
      language,
      geminiUnavailableReason:
        geminiNotice ||
        (requestedMode === 'gemini' && !cfg.geminiConfigured
          ? 'Gemini is currently unavailable because GEMINI_API_KEY is not configured on the server. Showing verified Local Search excerpts instead.'
          : ''),
    });
    assistantContent = localBuilt.markdown;
    verifiedCitations = localBuilt.citations;
    gaps = localBuilt.gaps;
    contraryNotes = localBuilt.contraryNotes;
    suggestedFollowUps = getSampleConversationQuestions(
      allowedSources.filter((src) => selectedSourceIds.length === 0 || selectedSourceIds.includes(src.id)),
    ).slice(0, 3);
    modelUsed = requestedMode === 'local_search' ? 'local-search' : 'local-search (Gemini unavailable)';
  }

  if (retrieved.zeroKeywordFallback && retrieved.chunks.length > 0) {
    gaps.unshift(
      'Exact keyword matches were low, so retrieval broadened across the selected documents to avoid missing relevant context.',
    );
  }

  const assistantMsg = {
    id: crypto.randomUUID(),
    conversationId: conv.id,
    caseId,
    role: 'assistant' as const,
    content: assistantContent,
    modelUsed,
    retrievalMode: useGemini && !geminiNotice ? ('gemini' as const) : ('local_search' as const),
    toolPreset,
    citations: verifiedCitations,
    gaps: Array.from(new Set(gaps)),
    contraryNotes: Array.from(new Set(contraryNotes)),
    createdAt: new Date().toISOString(),
  };

  conv.messages.push(assistantMsg);
  conv.updatedAt = new Date().toISOString();
  persistState();

  res.json({
    conversation: toConversationSummary(conv),
    userMessage: userMsg,
    assistantMessage: assistantMsg,
    suggestedFollowUps,
    geminiUnavailable: Boolean(geminiNotice || (requestedMode === 'gemini' && !cfg.geminiConfigured)),
  });
});

function buildLocalSearchAnswer(params: {
  question: string;
  chunks: Array<{
    id: string;
    sourceId: string;
    sourceTitle: string;
    versionNumber: number;
    pageNumber: number;
    sectionHeading: string;
    content: string;
    timestampStartSec?: number;
    bbox?: { x: number; y: number; w: number; h: number };
  }>;
  allowedSourcesById: Map<string, LegalSource>;
  language: LanguageOption;
  geminiUnavailableReason?: string;
}): {
  markdown: string;
  citations: CitationItem[];
  gaps: string[];
  contraryNotes: string[];
} {
  if (params.chunks.length === 0) {
    return {
      markdown:
        'No approved passages were found in your selected sources for this matter. Upload a document or select approved sources in the sidebar to begin.',
      citations: [],
      gaps: ['No eligible documents matched your current case and source selection.'],
      contraryNotes: [],
    };
  }

  const top = params.chunks.slice(0, 5);
  const citations: CitationItem[] = [];
  const gaps: string[] = [];
  const contraryNotes: string[] = [];
  const lines: string[] = [];

  if (params.geminiUnavailableReason) {
    lines.push(params.geminiUnavailableReason);
    lines.push('');
  }

  lines.push(
    params.language === 'hi'
      ? 'चयनित दस्तावेज़ों से सीधे सत्यापित अंश नीचे दिए गए हैं:'
      : params.language === 'hinglish'
        ? 'Selected documents se directly verified passages niche diye gaye hain:'
        : 'Here are the most relevant verified excerpts directly from your selected sources:',
  );
  lines.push('');

  top.forEach((chunk, idx) => {
    const src = params.allowedSourcesById.get(chunk.sourceId);
    if (!src) return;
    const excerpt = chunk.content.replace(/\s+/g, ' ').trim().slice(0, 220);
    const num = idx + 1;
    const isUnsigned = /not signed|unsigned|draft/i.test(chunk.content);
    const isMissingPrice = /____|\?\?\?|mutually agreed/i.test(chunk.content);
    const category = isUnsigned
      ? 'proposal'
      : isMissingPrice
        ? 'uncertain'
        : /alleges|dispute/i.test(chunk.content)
          ? 'allegation'
          : 'finding';

    citations.push({
      id: crypto.randomUUID(),
      citationIndex: num,
      evidenceChunkId: chunk.id,
      sourceId: src.id,
      sourceTitle: src.title,
      sourceKind: src.sourceKind,
      sourceVersion: src.currentVersion,
      claimText: chunk.sectionHeading,
      claimCategory: category,
      exactQuote: excerpt,
      pageNumber: chunk.pageNumber,
      timestampStartSec: chunk.timestampStartSec,
      bbox: chunk.bbox,
      precisionLevel: chunk.timestampStartSec !== undefined ? 'timestamp' : 'exact_text',
      verified: true,
      sourceUrl: src.sourceUrl,
    });

    const prefix = isUnsigned
      ? 'Unsigned draft / proposal'
      : isMissingPrice
        ? 'Missing / unspecified term'
        : chunk.sectionHeading;
    lines.push(`- **${prefix}** (${src.title}, p. ${chunk.pageNumber}): "${excerpt}" [${num}]`);

    if (isUnsigned) contraryNotes.push(`"${src.title}" appears unsigned or draft — do not treat it as binding without signed proof.`);
    if (isMissingPrice) gaps.push(`A pricing rate or amount in "${src.title}" (p. ${chunk.pageNumber}) is blank or uncertain and must not be guessed.`);
  });

  return {
    markdown: lines.join('\n'),
    citations,
    gaps: Array.from(new Set(gaps)),
    contraryNotes: Array.from(new Set(contraryNotes)),
  };
}

// Saved Answers
app.get('/api/cases/:caseId/saved-answers', requireAuth, (req: AuthedRequest, res) => {
  const { caseId } = req.params;
  if (!assertCaseAccess(req, res, caseId)) return;
  const s = getState();
  const list = s.savedAnswers.filter((sa) => sa.caseId === caseId && sa.userId === req.user!.id);
  res.json({ savedAnswers: list });
});

app.post('/api/cases/:caseId/saved-answers', requireAuth, (req: AuthedRequest, res) => {
  const { caseId } = req.params;
  if (!assertCaseAccess(req, res, caseId)) return;
  const schema = z.object({
    title: z.string().min(2).max(160),
    content: z.string().min(1),
    messageId: z.string().nullable().optional(),
    citations: z.array(z.any()).optional(),
    tags: z.array(z.string()).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid saved answer payload.' });
    return;
  }
  const s = getState();
  const item = {
    id: crypto.randomUUID(),
    caseId,
    userId: req.user!.id,
    messageId: parsed.data.messageId || null,
    title: parsed.data.title.trim(),
    content: parsed.data.content,
    citations: (parsed.data.citations || []) as CitationItem[],
    tags: (parsed.data.tags || []).slice(0, 8),
    createdAt: new Date().toISOString(),
  };
  s.savedAnswers.push(item);
  persistState();
  res.status(201).json({ savedAnswer: item });
});

app.delete('/api/cases/:caseId/saved-answers/:id', requireAuth, (req: AuthedRequest, res) => {
  const { caseId, id } = req.params;
  if (!assertCaseAccess(req, res, caseId)) return;
  const s = getState();
  s.savedAnswers = s.savedAnswers.filter(
    (sa) => !(sa.id === id && sa.caseId === caseId && sa.userId === req.user!.id),
  );
  persistState();
  res.json({ ok: true });
});

// Custom Templates
app.get('/api/templates', requireAuth, (req: AuthedRequest, res) => {
  const s = getState();
  res.json({ templates: s.templates.filter((t) => t.userId === req.user!.id) });
});

app.post('/api/templates', requireAuth, (req: AuthedRequest, res) => {
  const schema = z.object({
    title: z.string().min(2).max(120),
    description: z.string().max(240).optional(),
    promptBody: z.string().min(10).max(4000),
    category: z.string().max(40).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid template.' });
    return;
  }
  const s = getState();
  const tpl = {
    id: crypto.randomUUID(),
    userId: req.user!.id,
    title: parsed.data.title.trim(),
    description: parsed.data.description?.trim() || '',
    promptBody: parsed.data.promptBody.trim(),
    category: parsed.data.category || 'custom',
    createdAt: new Date().toISOString(),
  };
  s.templates.push(tpl);
  persistState();
  res.status(201).json({ template: tpl });
});

// =============================================================================
// PDF & DOCX Report Exports with Verified References
// =============================================================================
app.post('/api/cases/:caseId/export', requireAuth, async (req: AuthedRequest, res) => {
  const { caseId } = req.params;
  if (!assertCaseAccess(req, res, caseId)) return;

  const format = req.body?.format === 'docx' ? 'docx' : 'pdf';
  const reportTitle = typeof req.body?.title === 'string' && req.body.title.trim() ? req.body.title.trim() : 'Caseleaf Research Report';
  const content = typeof req.body?.content === 'string' ? req.body.content : '';
  const citations = Array.isArray(req.body?.citations) ? (req.body.citations as CitationItem[]) : [];
  const gaps = Array.isArray(req.body?.gaps) ? (req.body.gaps as string[]) : [];

  if (!content.trim()) {
    res.status(400).json({ error: 'Select a research answer before exporting.' });
    return;
  }

  const s = getState();
  const legalCase = s.cases.find((c) => c.id === caseId);
  if (!legalCase) {
    res.status(404).json({ error: 'Case not found.' });
    return;
  }

  if (format === 'docx') {
    const buffer = await exportReportDocx({
      caseTitle: legalCase.title,
      matterNumber: legalCase.matterNumber,
      reportTitle,
      content,
      citations,
      gaps,
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `attachment; filename="${sanitizeFilename(reportTitle)}.docx"`);
    res.send(buffer);
    return;
  }

  const buffer = await exportReportPdf({
    caseTitle: legalCase.title,
    matterNumber: legalCase.matterNumber,
    reportTitle,
    content,
    citations,
    gaps,
  });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${sanitizeFilename(reportTitle)}.pdf"`);
  res.send(buffer);
});

// =============================================================================
// Vite Dev Middleware or Static Production Build
// =============================================================================
async function start(): Promise<void> {
  const cfg = getServerConfig();
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(cfg.port, '0.0.0.0', () => {
    console.log(`Caseleaf AI running on http://localhost:${cfg.port}`);
  });
}

void start();
