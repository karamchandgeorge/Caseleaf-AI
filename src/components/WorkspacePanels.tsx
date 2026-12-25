import React, { useRef, useState } from 'react';
import {
  Upload,
  Trash2,
  RefreshCw,
  Eye,
  Plus,
  Globe,
  CheckCircle2,
  XCircle,
  Download,
  Bookmark,
  FileCheck,
  AlertTriangle,
  Wifi,
} from 'lucide-react';
import { apiDownloadBlob, apiFetch } from '../lib/api.ts';
import type {
  CollectionItem,
  CustomTemplate,
  IngestionJob,
  LanguageOption,
  LegalCase,
  LegalSource,
  ModelOption,
  RetrievalMode,
  SavedAnswer,
  SystemStatus,
  ToolPreset,
  UserProfile,
  WebSourceItem,
} from '../types/caseleaf.ts';

/* =========================================================================
   Knowledge Base Panel
   ========================================================================= */
export function KnowledgeBasePanel(props: {
  caseId: string;
  sources: LegalSource[];
  collections: CollectionItem[];
  jobs: IngestionJob[];
  selectedSourceIds: string[];
  onToggleSelect: (id: string) => void;
  onRefresh: () => void;
  onInspectSource: (id: string) => void;
}) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteTitle, setPasteTitle] = useState('');
  const [pasteText, setPasteText] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [newCollection, setNewCollection] = useState('');
  const [filterCat, setFilterCat] = useState('all');

  const uploadFiles = async (fileList: FileList | File[]) => {
    setError('');
    setNotice('');
    setUploading(true);
    try {
      for (const file of Array.from(fileList)) {
        const fd = new FormData();
        fd.append('file', file);
        if (tagsInput.trim()) fd.append('tags', tagsInput.trim());
        const res = await apiFetch<{ duplicateWarning?: string }>(
          `/api/cases/${props.caseId}/sources/upload`,
          { method: 'POST', body: fd },
        );
        setNotice(
          res.duplicateWarning ||
            `Queued "${file.name}" for extraction, scan cleanup, and indexing.`,
        );
      }
      setTagsInput('');
      props.onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  };

  const handlePasteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      await apiFetch(`/api/cases/${props.caseId}/sources/paste`, {
        method: 'POST',
        body: JSON.stringify({
          title: pasteTitle,
          text: pasteText,
          tags: tagsInput.split(',').map((t) => t.trim()).filter(Boolean),
        }),
      });
      setPasteTitle('');
      setPasteText('');
      setPasteOpen(false);
      setNotice('Pasted text indexed and added to this matter.');
      props.onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save pasted text.');
    }
  };

  const handleCreateCollection = async () => {
    if (!newCollection.trim()) return;
    await apiFetch(`/api/cases/${props.caseId}/collections`, {
      method: 'POST',
      body: JSON.stringify({ name: newCollection.trim() }),
    });
    setNewCollection('');
    props.onRefresh();
  };

  const handleDelete = async (src: LegalSource) => {
    try {
      await apiFetch(`/api/cases/${props.caseId}/sources/${src.id}`, { method: 'DELETE' });
      setNotice(`Disabled "${src.title}" and purged derived index data.`);
      props.onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    }
  };

  const handleReprocess = async (src: LegalSource) => {
    await apiFetch(`/api/cases/${props.caseId}/sources/${src.id}/reprocess`, { method: 'POST' });
    setNotice(`Reprocessing "${src.title}".`);
    props.onRefresh();
  };

  const handleToggleApproved = async (src: LegalSource) => {
    await apiFetch(`/api/cases/${props.caseId}/sources/${src.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ approvedForAnswers: !src.approvedForAnswers }),
    });
    props.onRefresh();
  };

  const filtered = props.sources.filter(
    (s) => filterCat === 'all' || s.documentCategory === filterCat,
  );

  return (
    <div className="p-6 max-w-5xl mx-auto space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="font-editorial text-2xl text-[#13221B] font-medium">Knowledge base</h2>
          <p className="text-sm text-[#52635A] mt-0.5">
            Upload PDFs, scans, DOCX, TXT, Markdown, spreadsheets, images, or media recordings. Files remain private to this matter.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setPasteOpen((v) => !v)}
            className="px-3.5 py-2 text-xs font-medium bg-white border border-[#DFE6E1] text-[#143A2A] hover:bg-[#F3F7F5] rounded-md whitespace-nowrap"
          >
            Paste text
          </button>
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-[#143A2A] text-white hover:bg-[#1D4D38] rounded-md whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            Upload files
          </button>
        </div>
      </div>

      {/* Drag and drop zone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (e.dataTransfer.files.length) void uploadFiles(e.dataTransfer.files);
        }}
        className={`p-6 border border-dashed rounded-md text-center transition-colors ${
          dragging ? 'border-[#143A2A] bg-[#F3F7F5]' : 'border-[#CBD6CF] bg-white'
        }`}
      >
        <input
          ref={fileRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => e.target.files && void uploadFiles(e.target.files)}
        />
        <p className="text-sm font-medium text-[#13221B]">
          {uploading ? 'Uploading and queueing documents...' : 'Drop documents here or click Upload files'}
        </p>
        <p className="text-xs text-[#52635A] mt-1">
          Max 25 MB per file · PDF, DOCX, TXT, MD, XLSX, CSV, PNG/JPG, MP3/WAV, MP4
        </p>
        <div className="mt-3 max-w-xs mx-auto">
          <input
            type="text"
            value={tagsInput}
            onChange={(e) => setTagsInput(e.target.value)}
            placeholder="Optional tags (comma-separated)"
            className="w-full h-9 px-3 text-xs bg-[#FAFBF9] border border-[#DFE6E1] rounded-md"
          />
        </div>
      </div>

      {pasteOpen && (
        <form onSubmit={handlePasteSubmit} className="p-4 bg-white border border-[#DFE6E1] rounded-md space-y-3">
          <input
            type="text"
            required
            value={pasteTitle}
            onChange={(e) => setPasteTitle(e.target.value)}
            placeholder="Document title (e.g., Witness Note or Email Chain)"
            className="w-full h-10 px-3 text-sm border border-[#DFE6E1] rounded-md"
          />
          <textarea
            required
            rows={5}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder="Paste legal text, contract clauses, or timestamped transcript..."
            className="w-full p-3 text-sm border border-[#DFE6E1] rounded-md"
          />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setPasteOpen(false)} className="px-3 py-1.5 text-xs text-[#52635A]">
              Cancel
            </button>
            <button type="submit" className="px-3.5 py-1.5 text-xs font-medium bg-[#143A2A] text-white rounded-md">
              Save & index
            </button>
          </div>
        </form>
      )}

      {error && <div className="p-3 text-xs bg-[#FDF3F2] border border-[#ECC8C5] text-[#8F2820] rounded-md">{error}</div>}
      {notice && <div className="p-3 text-xs bg-[#F3F7F5] border border-[#C6DBD0] text-[#143A2A] rounded-md">{notice}</div>}

      {/* Filter bar + collections */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-[#EDF2EF] rounded-md overflow-x-auto">
          {['all', 'agreement', 'legislation', 'evidence', 'correspondence', 'judgment'].map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setFilterCat(cat)}
              className={`px-2.5 py-1 text-xs font-medium rounded capitalize whitespace-nowrap transition-colors ${
                filterCat === cat ? 'bg-white text-[#143A2A] shadow-sm' : 'text-[#52635A]'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={newCollection}
            onChange={(e) => setNewCollection(e.target.value)}
            placeholder="New collection"
            className="h-8 px-2.5 text-xs bg-white border border-[#DFE6E1] rounded-md"
          />
          <button
            type="button"
            onClick={handleCreateCollection}
            className="h-8 px-2.5 text-xs font-medium border border-[#DFE6E1] bg-white hover:bg-[#F3F7F5] rounded-md whitespace-nowrap"
          >
            Add
          </button>
        </div>
      </div>

      {/* Sources table (clean unboxed metadata) */}
      <div className="border border-[#DFE6E1] rounded-md bg-white overflow-x-auto">
        <table className="w-full text-left text-xs border-collapse">
          <thead className="bg-[#FAFBF9] border-b border-[#DFE6E1] text-[#52635A]">
            <tr>
              <th className="px-3 py-2.5 w-8">Use</th>
              <th className="px-3 py-2.5 font-medium">Document</th>
              <th className="px-3 py-2.5 font-medium">Status</th>
              <th className="px-3 py-2.5 font-medium text-right">Pages</th>
              <th className="px-3 py-2.5 font-medium text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EEF2EF]">
            {filtered.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-[#52635A]">
                  No documents match this filter yet.
                </td>
              </tr>
            )}
            {filtered.map((src) => {
              const checked = props.selectedSourceIds.includes(src.id);
              return (
                <tr key={src.id} className="hover:bg-[#FAFBF9]">
                  <td className="px-3 py-3 align-top">
                    <input
                      type="checkbox"
                      aria-label={`Select ${src.title}`}
                      checked={checked}
                      onChange={() => props.onToggleSelect(src.id)}
                      className="accent-[#143A2A]"
                    />
                  </td>
                  <td className="px-3 py-3">
                    <div className="font-medium text-[#13221B] text-[13px]">{src.title}</div>
                    <div className="text-[11px] text-[#52635A] mt-0.5 flex flex-wrap items-center gap-1.5">
                      <span className="capitalize">{src.documentCategory.replace('_', ' ')}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">v{src.currentVersion}</span>
                      {src.isSigned === false && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-[#876B2C] font-medium">Unsigned draft</span>
                        </>
                      )}
                      {src.duplicateOfId && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-[#876B2C]">Possible duplicate</span>
                        </>
                      )}
                      {src.tags.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{src.tags.join(', ')}</span>
                        </>
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-3 align-top whitespace-nowrap">
                    {src.status === 'ocr_review' ? (
                      <span className="inline-flex items-center gap-1 text-[#876B2C] font-medium">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        Needs review
                      </span>
                    ) : src.status === 'ready' ? (
                      <span className="inline-flex items-center gap-1 text-[#143A2A] font-medium">
                        <FileCheck className="w-3.5 h-3.5" />
                        Ready
                      </span>
                    ) : src.status === 'failed' ? (
                      <span className="text-[#8F2820] font-medium">Failed</span>
                    ) : (
                      <span className="text-[#52635A] capitalize">{src.status}</span>
                    )}
                    <div className="mt-1">
                      <button
                        type="button"
                        onClick={() => handleToggleApproved(src)}
                        className="text-[11px] text-[#52635A] hover:text-[#143A2A] underline"
                      >
                        {src.approvedForAnswers ? 'Approved for answers' : 'Excluded from answers'}
                      </button>
                    </div>
                  </td>
                  <td className="px-3 py-3 align-top text-right font-mono tabular-nums text-[#52635A]">
                    {src.pageCount || '—'}
                  </td>
                  <td className="px-3 py-3 align-top text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        title="Preview source"
                        onClick={() => props.onInspectSource(src.id)}
                        className="p-1.5 text-[#52635A] hover:text-[#143A2A] hover:bg-[#F3F7F5] rounded"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        title="Reprocess"
                        onClick={() => handleReprocess(src)}
                        className="p-1.5 text-[#52635A] hover:text-[#143A2A] hover:bg-[#F3F7F5] rounded"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        title="Delete and purge"
                        onClick={() => handleDelete(src)}
                        className="p-1.5 text-[#52635A] hover:text-[#8F2820] hover:bg-[#FDF3F2] rounded"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Persistent ingestion job activity */}
      {props.jobs.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-xs font-semibold text-[#52635A]">Recent indexing jobs</h3>
          <div className="divide-y divide-[#EEF2EF] border border-[#DFE6E1] rounded-md bg-white">
            {props.jobs.slice(0, 6).map((j) => (
              <div key={j.id} className="px-3.5 py-2.5 flex items-center justify-between gap-4 text-xs">
                <div className="min-w-0">
                  <div className="font-medium text-[#13221B] truncate">{j.sourceTitle}</div>
                  {j.lastError && <div className="text-[#8F2820] text-[11px]">{j.lastError}</div>}
                </div>
                <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums text-[#52635A]">
                  <span className="capitalize">{j.stage}</span>
                  <span>{j.progressPct}%</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/* =========================================================================
   Cases Panel
   ========================================================================= */
export function CasesPanel(props: {
  cases: LegalCase[];
  activeCaseId: string;
  onSelectCase: (id: string) => void;
  onRefresh: () => void;
}) {
  const [title, setTitle] = useState('');
  const [matterNumber, setMatterNumber] = useState('');
  const [courtOrForum, setCourtOrForum] = useState('');
  const [summary, setSummary] = useState('');
  const [error, setError] = useState('');

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const res = await apiFetch<{ case: LegalCase }>('/api/cases', {
        method: 'POST',
        body: JSON.stringify({ title, matterNumber, courtOrForum, summary, jurisdiction: 'India' }),
      });
      setTitle('');
      setMatterNumber('');
      setCourtOrForum('');
      setSummary('');
      props.onRefresh();
      props.onSelectCase(res.case.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create case.');
    }
  };

  const handleLoadSample = async () => {
    const res = await apiFetch<{ case: LegalCase }>('/api/cases/load-sample', { method: 'POST' });
    props.onRefresh();
    props.onSelectCase(res.case.id);
  };

  const handleDelete = async (id: string) => {
    await apiFetch(`/api/cases/${id}`, { method: 'DELETE' });
    props.onRefresh();
  };

  return (
    <div className="p-6 max-w-4xl mx-auto space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="font-editorial text-2xl text-[#13221B] font-medium">Cases & matters</h2>
          <p className="text-sm text-[#52635A] mt-0.5">
            Each matter is strictly isolated. Documents, search history, citations, and exports never cross case boundaries.
          </p>
        </div>
        <button
          type="button"
          onClick={handleLoadSample}
          className="px-3.5 py-2 text-xs font-medium bg-[#FBF8EF] border border-[#DFCE9F] text-[#6B531D] hover:bg-[#F4EEDC] rounded-md whitespace-nowrap"
        >
          Load sample case
        </button>
      </div>

      <div className="divide-y divide-[#EEF2EF] border border-[#DFE6E1] rounded-md bg-white">
        {props.cases.map((c) => (
          <div key={c.id} className="p-4 flex items-start justify-between gap-4 hover:bg-[#FAFBF9]">
            <div className="space-y-1 min-w-0">
              <button
                type="button"
                onClick={() => props.onSelectCase(c.id)}
                className="text-left font-medium text-[14px] text-[#143A2A] hover:underline"
              >
                {c.title}
              </button>
              <div className="text-xs text-[#52635A] flex flex-wrap items-center gap-1.5">
                {c.matterNumber && <span className="font-mono">{c.matterNumber}</span>}
                {c.courtOrForum && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{c.courtOrForum}</span>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{c.sourceCount ?? 0} sources</span>
                {c.id === props.activeCaseId && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-medium text-[#143A2A]">Active matter</span>
                  </>
                )}
              </div>
              {c.summary && <p className="text-xs text-[#52635A] leading-relaxed max-w-2xl">{c.summary}</p>}
            </div>
            <button
              type="button"
              onClick={() => handleDelete(c.id)}
              title="Delete case"
              className="p-1.5 text-[#52635A] hover:text-[#8F2820] rounded"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        ))}
      </div>

      <form onSubmit={handleCreate} className="p-5 bg-white border border-[#DFE6E1] rounded-md space-y-3">
        <h3 className="text-sm font-semibold text-[#13221B]">Create new matter</h3>
        {error && <p className="text-xs text-[#8F2820]">{error}</p>}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <input
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Case title (e.g., Rao Builders v. Metro Infra)"
            className="h-10 px-3 text-sm border border-[#DFE6E1] rounded-md"
          />
          <input
            type="text"
            value={matterNumber}
            onChange={(e) => setMatterNumber(e.target.value)}
            placeholder="Matter / Case No. (optional)"
            className="h-10 px-3 text-sm border border-[#DFE6E1] rounded-md"
          />
        </div>
        <input
          type="text"
          value={courtOrForum}
          onChange={(e) => setCourtOrForum(e.target.value)}
          placeholder="Court or forum (e.g., Delhi High Court)"
          className="w-full h-10 px-3 text-sm border border-[#DFE6E1] rounded-md"
        />
        <textarea
          rows={2}
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
          placeholder="Short matter summary..."
          className="w-full p-3 text-sm border border-[#DFE6E1] rounded-md"
        />
        <button
          type="submit"
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-[#143A2A] text-white rounded-md hover:bg-[#1D4D38]"
        >
          <Plus className="w-3.5 h-3.5" />
          Create case
        </button>
      </form>
    </div>
  );
}

/* =========================================================================
   Website Sources Panel (SSRF-safe import + approval workflow)
   ========================================================================= */
export function WebSourcesPanel(props: {
  caseId: string;
  webSources: WebSourceItem[];
  onRefresh: () => void;
}) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await apiFetch(`/api/cases/${props.caseId}/web-sources/import`, {
        method: 'POST',
        body: JSON.stringify({ url }),
      });
      setUrl('');
      setNotice('Public page imported as a snapshot. Approve it below to include it in chat answers.');
      props.onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed.');
    } finally {
      setBusy(false);
    }
  };

  const setApproval = async (id: string, status: 'approved' | 'rejected') => {
    await apiFetch(`/api/cases/${props.caseId}/web-sources/${id}/approval`, {
      method: 'PATCH',
      body: JSON.stringify({ approvalStatus: status }),
    });
    props.onRefresh();
  };

  return (
    <div className="p-6 max-w-4xl mx-auto space-y-6">
      <div>
        <h2 className="font-editorial text-2xl text-[#13221B] font-medium">Website sources</h2>
        <p className="text-sm text-[#52635A] mt-0.5">
          Import permitted public legal web pages as versioned snapshots. Private network addresses and redirects are blocked.
        </p>
      </div>

      <form onSubmit={handleImport} className="flex flex-col sm:flex-row gap-2">
        <input
          type="url"
          required
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://www.indiacode.nic.in/..."
          className="flex-1 h-10 px-3 text-sm bg-white border border-[#DFE6E1] rounded-md"
        />
        <button
          type="submit"
          disabled={busy}
          className="inline-flex items-center justify-center gap-1.5 h-10 px-4 text-xs font-medium bg-[#143A2A] text-white rounded-md hover:bg-[#1D4D38] whitespace-nowrap"
        >
          <Globe className="w-3.5 h-3.5" />
          {busy ? 'Importing...' : 'Import public URL'}
        </button>
      </form>

      {error && <div className="p-3 text-xs bg-[#FDF3F2] border border-[#ECC8C5] text-[#8F2820] rounded-md">{error}</div>}
      {notice && <div className="p-3 text-xs bg-[#F3F7F5] border border-[#C6DBD0] text-[#143A2A] rounded-md">{notice}</div>}

      <div className="divide-y divide-[#EEF2EF] border border-[#DFE6E1] rounded-md bg-white">
        {props.webSources.length === 0 && (
          <div className="p-8 text-center text-xs text-[#52635A]">No website snapshots added yet.</div>
        )}
        {props.webSources.map((ws) => (
          <div key={ws.id} className="p-4 space-y-2">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="text-sm font-medium text-[#13221B]">{ws.title}</div>
                <a
                  href={ws.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-[#1D4D38] hover:underline break-all"
                >
                  {ws.url}
                </a>
                <div className="text-[11px] text-[#52635A] mt-1">
                  Status: <span className="capitalize font-medium">{ws.approvalStatus}</span>
                  <span className="mx-1.5">·</span>
                  {ws.snapshots.length} snapshot{ws.snapshots.length === 1 ? '' : 's'}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setApproval(ws.id, 'approved')}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs border border-[#C6DBD0] bg-[#F3F7F5] text-[#143A2A] rounded hover:bg-[#E7F0EB]"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Approve
                </button>
                <button
                  type="button"
                  onClick={() => setApproval(ws.id, 'rejected')}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs border border-[#ECC8C5] bg-[#FDF3F2] text-[#8F2820] rounded"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  Reject
                </button>
              </div>
            </div>
            {ws.snapshots[0] && (
              <p className="text-xs text-[#52635A] bg-[#FAFBF9] p-2.5 border border-[#EEF2EF] rounded">
                {ws.snapshots[0].diffSummary}
              </p>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/* =========================================================================
   Reports & Research Tools Panel (incl. Custom Templates & Exports)
   ========================================================================= */
export function ReportsPanel(props: {
  caseId: string;
  templates: CustomTemplate[];
  onRunTool: (preset: ToolPreset, promptText: string) => void;
  onRefreshTemplates: () => void;
}) {
  const [title, setTitle] = useState('');
  const [promptBody, setPromptBody] = useState('');

  const tools: Array<{ preset: ToolPreset; title: string; desc: string; prompt: string }> = [
    {
      preset: 'agreement_review',
      title: 'Agreement Review',
      desc: 'Parties, signature verification, pricing gaps, indemnity, termination, and arbitration seat.',
      prompt: 'Run a complete agreement review across the selected documents, flagging missing prices and unsigned drafts.',
    },
    {
      preset: 'legal_risks',
      title: 'Legal Risk Matrix',
      desc: 'Separate binding obligations from allegations, unsigned proposals, and contrary records.',
      prompt: 'Identify the main legal risks and contrary evidence in the selected matter without predicting case outcomes.',
    },
    {
      preset: 'student_explain',
      title: 'Student Explainer (India)',
      desc: 'Plain-English explanation with statutory hooks grounded in approved excerpts.',
      prompt: 'Explain the core legal dispute and applicable statutory provisions clearly for a law student in India.',
    },
    {
      preset: 'timeline',
      title: 'Chronological Timeline',
      desc: 'Strict table of verified dates, events, signature status, and citations.',
      prompt: 'Create a chronological timeline of every dated event and document strictly from the approved sources.',
    },
    {
      preset: 'opposing_arguments',
      title: 'Opposing Arguments',
      desc: 'Balanced Claimant vs. Respondent positions anchored to conflicting evidence.',
      prompt: 'Compare the strongest Claimant and Respondent arguments based on the selected sources and highlight contradictions.',
    },
    {
      preset: 'broad_summary',
      title: 'Broad Case Summary',
      desc: 'Batch synthesis across every selected source with explicit gap reporting.',
      prompt: 'Summarize all selected documents across every section and list missing records, blank prices, and uncertain scans.',
    },
  ];

  const handleSaveTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiFetch('/api/templates', {
      method: 'POST',
      body: JSON.stringify({ title, promptBody, category: 'custom' }),
    });
    setTitle('');
    setPromptBody('');
    props.onRefreshTemplates();
  };

  return (
    <div className="p-6 max-w-5xl mx-auto space-y-6">
      <div>
        <h2 className="font-editorial text-2xl text-[#13221B] font-medium">Reports & research tools</h2>
        <p className="text-sm text-[#52635A] mt-0.5">
          Launch structured legal workflows directly into chat, then export any verified answer to PDF or DOCX with references.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {tools.map((t) => (
          <div key={t.preset} className="p-4 bg-white border border-[#DFE6E1] rounded-md flex flex-col justify-between gap-4">
            <div className="space-y-1.5">
              <h3 className="text-sm font-semibold text-[#143A2A]">{t.title}</h3>
              <p className="text-xs text-[#52635A] leading-relaxed">{t.desc}</p>
            </div>
            <button
              type="button"
              onClick={() => props.onRunTool(t.preset, t.prompt)}
              className="w-full py-2 text-xs font-medium bg-[#F3F7F5] hover:bg-[#E7F0EB] text-[#143A2A] rounded-md transition-colors"
            >
              Run in chat
            </button>
          </div>
        ))}
      </div>

      <div className="space-y-3 pt-2">
        <h3 className="text-sm font-semibold text-[#13221B]">Custom templates</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {props.templates.map((tpl) => (
            <div key={tpl.id} className="p-4 bg-white border border-[#DFE6E1] rounded-md space-y-2">
              <div className="text-sm font-semibold text-[#13221B]">{tpl.title}</div>
              <p className="text-xs text-[#52635A] line-clamp-2">{tpl.description || tpl.promptBody}</p>
              <button
                type="button"
                onClick={() => props.onRunTool('custom_template', tpl.promptBody)}
                className="text-xs font-medium text-[#143A2A] hover:underline"
              >
                Use template
              </button>
            </div>
          ))}
        </div>

        <form onSubmit={handleSaveTemplate} className="p-4 bg-white border border-[#DFE6E1] rounded-md space-y-3">
          <div className="text-xs font-semibold text-[#13221B]">Save a new template</div>
          <input
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Template name (e.g., Commercial Lease Indemnity Audit)"
            className="w-full h-9 px-3 text-xs border border-[#DFE6E1] rounded-md"
          />
          <textarea
            rows={2}
            required
            value={promptBody}
            onChange={(e) => setPromptBody(e.target.value)}
            placeholder="Instructions to run on selected sources..."
            className="w-full p-2.5 text-xs border border-[#DFE6E1] rounded-md"
          />
          <button
            type="submit"
            className="px-3.5 py-1.5 text-xs font-medium bg-[#143A2A] text-white rounded-md hover:bg-[#1D4D38]"
          >
            Save template
          </button>
        </form>
      </div>
    </div>
  );
}

/* =========================================================================
   Saved Answers Panel
   ========================================================================= */
export function SavedAnswersPanel(props: {
  caseId: string;
  savedAnswers: SavedAnswer[];
  onRefresh: () => void;
}) {
  const handleDelete = async (id: string) => {
    await apiFetch(`/api/cases/${props.caseId}/saved-answers/${id}`, { method: 'DELETE' });
    props.onRefresh();
  };

  const handleExport = async (sa: SavedAnswer, format: 'pdf' | 'docx') => {
    await apiDownloadBlob(
      `/api/cases/${props.caseId}/export`,
      { format, title: sa.title, content: sa.content, citations: sa.citations },
      `${sa.title.replace(/[^a-zA-Z0-9_-]/g, '_')}.${format}`,
    );
  };

  return (
    <div className="p-6 max-w-4xl mx-auto space-y-5">
      <div>
        <h2 className="font-editorial text-2xl text-[#13221B] font-medium">Saved answers</h2>
        <p className="text-sm text-[#52635A] mt-0.5">
          Bookmarked findings with their verified references, ready to export as PDF or DOCX.
        </p>
      </div>

      {props.savedAnswers.length === 0 ? (
        <div className="p-10 text-center bg-white border border-[#DFE6E1] rounded-md text-[#52635A]">
          <Bookmark className="w-6 h-6 mx-auto mb-2 text-[#9FB0A6]" />
          <p className="text-sm font-medium text-[#13221B]">No saved answers yet</p>
          <p className="text-xs mt-1">Click Save on any verified research response in chat to keep it here.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {props.savedAnswers.map((sa) => (
            <div key={sa.id} className="p-4 bg-white border border-[#DFE6E1] rounded-md space-y-2.5">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h3 className="text-sm font-semibold text-[#13221B]">{sa.title}</h3>
                  <div className="text-[11px] text-[#52635A] font-mono tabular-nums mt-0.5">
                    {sa.citations.length} citations · {new Date(sa.createdAt).toLocaleDateString('en-IN')}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleExport(sa, 'pdf')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs border border-[#DFE6E1] rounded hover:bg-[#F3F7F5]"
                  >
                    <Download className="w-3 h-3" /> PDF
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExport(sa, 'docx')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs border border-[#DFE6E1] rounded hover:bg-[#F3F7F5]"
                  >
                    <Download className="w-3 h-3" /> DOCX
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(sa.id)}
                    className="p-1.5 text-[#52635A] hover:text-[#8F2820]"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              <p className="text-xs text-[#3E4F46] line-clamp-4 whitespace-pre-wrap">{sa.content}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* =========================================================================
   Settings Panel (Model Discovery, Connection Test, Language — NO API Key Input)
   ========================================================================= */
export function SettingsPanel(props: {
  status: SystemStatus | null;
  user: UserProfile;
  selectedModel: string;
  defaultLanguage: LanguageOption;
  defaultMode: RetrievalMode;
  onChangeModel: (m: string) => void;
  onChangeLanguage: (l: LanguageOption) => void;
  onChangeMode: (m: RetrievalMode) => void;
}) {
  const [models, setModels] = useState<ModelOption[]>([
    {
      id: 'gemini-helium',
      label: 'Gemini Helium',
      description: 'Default balanced model for Indian legal research, scans, and citations.',
      supportsVision: true,
      tier: 'standard',
    },
    {
      id: 'gemini-3.5-flash-lite',
      label: 'Gemini 3.5 Flash Lite',
      description: 'Fast model for summaries and high-volume checks.',
      supportsVision: true,
      tier: 'standard',
    },
  ]);
  const [discoverMsg, setDiscoverMsg] = useState('');
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const handleDiscover = async () => {
    setBusy(true);
    setDiscoverMsg('');
    try {
      const res = await apiFetch<{ models: ModelOption[]; connected: boolean; error?: string }>(
        '/api/settings/models',
      );
      setModels(res.models);
      setDiscoverMsg(res.connected ? `Discovered ${res.models.length} compatible models.` : res.error || 'Using standard model list.');
    } catch (err) {
      setDiscoverMsg(err instanceof Error ? err.message : 'Discovery failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async () => {
    setBusy(true);
    setTestResult(null);
    try {
      const res = await apiFetch<{ ok: boolean; message: string }>('/api/settings/test-connection', {
        method: 'POST',
        body: JSON.stringify({ model: props.selectedModel }),
      });
      setTestResult(res);
    } catch (err) {
      setTestResult({ ok: false, message: err instanceof Error ? err.message : 'Connection test failed.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="p-6 max-w-3xl mx-auto space-y-6">
      <div>
        <h2 className="font-editorial text-2xl text-[#13221B] font-medium">Settings</h2>
        <p className="text-sm text-[#52635A] mt-0.5">
          Manage model selection, connection checks, and default language. API credentials stay strictly server-side in environment variables.
        </p>
      </div>

      {/* Environment overview */}
      <div className="p-5 bg-white border border-[#DFE6E1] rounded-md space-y-3">
        <h3 className="text-sm font-semibold text-[#13221B]">Workspace configuration</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div className="p-3 bg-[#FAFBF9] border border-[#EEF2EF] rounded">
            <div className="text-[#52635A]">Gemini AI</div>
            <div className="font-medium text-[#13221B] mt-0.5">
              {props.status?.geminiConfigured ? 'Configured on server' : 'Unavailable (Local Search active)'}
            </div>
          </div>
          <div className="p-3 bg-[#FAFBF9] border border-[#EEF2EF] rounded">
            <div className="text-[#52635A]">Database & storage</div>
            <div className="font-medium text-[#13221B] mt-0.5">
              {props.status?.supabaseConfigured ? 'Supabase PostgreSQL + private buckets' : 'Local isolated workspace'}
            </div>
          </div>
        </div>
        <p className="text-[11px] text-[#52635A]">
          Signed in as <span className="font-medium text-[#13221B]">{props.user.email}</span> · Never paste secrets into chat or browser forms. Configure the four deployment variables on your server or Vercel project settings.
        </p>
      </div>

      {/* Model selection & discovery */}
      <div className="p-5 bg-white border border-[#DFE6E1] rounded-md space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[#13221B]">Gemini model & connection test</h3>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={handleDiscover}
              className="px-3 py-1.5 text-xs font-medium bg-white border border-[#DFE6E1] hover:bg-[#F3F7F5] rounded-md"
            >
              Discover models
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleTest}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#143A2A] text-white hover:bg-[#1D4D38] rounded-md"
            >
              <Wifi className="w-3.5 h-3.5" />
              Test connection
            </button>
          </div>
        </div>

        <div className="space-y-2">
          {models.map((m) => (
            <label
              key={m.id}
              className={`flex items-start gap-3 p-3 border rounded-md cursor-pointer transition-colors ${
                props.selectedModel === m.id
                  ? 'border-[#143A2A] bg-[#F3F7F5]'
                  : 'border-[#DFE6E1] hover:bg-[#FAFBF9]'
              }`}
            >
              <input
                type="radio"
                name="gemini-model"
                checked={props.selectedModel === m.id}
                onChange={() => props.onChangeModel(m.id)}
                className="mt-1 accent-[#143A2A]"
              />
              <div>
                <div className="text-xs font-semibold text-[#13221B]">
                  {m.label} <span className="font-mono font-normal text-[#52635A]">· {m.id}</span>
                </div>
                <p className="text-xs text-[#52635A] mt-0.5">{m.description}</p>
              </div>
            </label>
          ))}
        </div>

        {discoverMsg && <div className="text-xs text-[#52635A]">{discoverMsg}</div>}
        {testResult && (
          <div
            className={`p-3 text-xs rounded-md border ${
              testResult.ok
                ? 'bg-[#F3F7F5] border-[#C6DBD0] text-[#143A2A]'
                : 'bg-[#FBF8EF] border-[#E8DBB9] text-[#6B531D]'
            }`}
          >
            {testResult.message}
          </div>
        )}
      </div>

      {/* Answer defaults */}
      <div className="p-5 bg-white border border-[#DFE6E1] rounded-md grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-[#13221B]">Default answer language</label>
          <select
            value={props.defaultLanguage}
            onChange={(e) => props.onChangeLanguage(e.target.value as LanguageOption)}
            className="w-full h-10 px-3 text-xs bg-white border border-[#DFE6E1] rounded-md"
          >
            <option value="en">English</option>
            <option value="hi">Hindi (हिन्दी)</option>
            <option value="hinglish">Hinglish</option>
          </select>
        </div>
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-[#13221B]">Research engine</label>
          <select
            value={props.defaultMode}
            onChange={(e) => props.onChangeMode(e.target.value as RetrievalMode)}
            className="w-full h-10 px-3 text-xs bg-white border border-[#DFE6E1] rounded-md"
          >
            <option value="gemini">Gemini (with citation verification)</option>
            <option value="local_search">Local Search only (no AI calls)</option>
          </select>
        </div>
      </div>
    </div>
  );
}
