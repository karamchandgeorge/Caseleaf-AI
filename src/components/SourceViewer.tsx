import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  AlertTriangle,
  Check,
  Edit3,
  Clock,
  FileText,
} from 'lucide-react';
import { apiFetch, getStoredToken } from '../lib/api.ts';
import type { CitationItem, DocumentPage, LegalSource } from '../types/caseleaf.ts';

interface SourceViewerProps {
  caseId: string;
  sourceId: string | null;
  activeCitation: CitationItem | null;
  onClose: () => void;
  onSourceUpdated?: () => void;
}

function formatSec(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function SourceViewer({
  caseId,
  sourceId,
  activeCitation,
  onClose,
  onSourceUpdated,
}: SourceViewerProps) {
  const [source, setSource] = useState<LegalSource | null>(null);
  const [pages, setPages] = useState<DocumentPage[]>([]);
  const [currentPage, setCurrentPage] = useState(1);
  const [tab, setTab] = useState<'preview' | 'cleaned' | 'raw'>('preview');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [pdfNotice, setPdfNotice] = useState('');
  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState('');
  const [saving, setSaving] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pdfDocRef = useRef<{
    numPages: number;
    getPage: (n: number) => Promise<{
      getViewport: (o: { scale: number }) => { width: number; height: number };
      render: (o: { canvasContext: CanvasRenderingContext2D; viewport: { width: number; height: number } }) => { promise: Promise<void> };
    }>;
  } | null>(null);

  useEffect(() => {
    if (!caseId || !sourceId) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    setPdfNotice('');
    setEditing(false);
    pdfDocRef.current = null;

    void (async () => {
      try {
        const data = await apiFetch<{ source: LegalSource; pages: DocumentPage[] }>(
          `/api/cases/${caseId}/sources/${sourceId}/detail`,
        );
        if (cancelled) return;
        setSource(data.source);
        setPages(data.pages);
        const initialPage = activeCitation?.sourceId === sourceId ? activeCitation.pageNumber : 1;
        setCurrentPage(Math.min(Math.max(1, initialPage), Math.max(1, data.pages.length)));
        setTab(data.source.hasPdfBinary ? 'preview' : 'cleaned');
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Unable to load source.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [caseId, sourceId, activeCitation?.id]);

  // Render real PDF page via pdfjs-dist when preview tab is active
  useEffect(() => {
    if (!source?.hasPdfBinary || tab !== 'preview' || !canvasRef.current) return;
    let cancelled = false;

    void (async () => {
      try {
        if (!pdfDocRef.current) {
          const token = getStoredToken();
          const resp = await fetch(`/api/cases/${caseId}/sources/${source.id}/file`, {
            headers: token ? { Authorization: `Bearer ${token}` } : {},
          });
          if (!resp.ok) {
            setPdfNotice('PDF preview file unavailable — showing verified text below.');
            setTab('cleaned');
            return;
          }
          const arrayBuffer = await resp.arrayBuffer();
          const pdfjs = await import('pdfjs-dist');
          // Use bundled worker URL compatible with Vite 8
          pdfjs.GlobalWorkerOptions.workerSrc = new URL(
            'pdfjs-dist/build/pdf.worker.min.mjs',
            import.meta.url,
          ).toString();
          const loaded = await pdfjs.getDocument({ data: new Uint8Array(arrayBuffer) }).promise;
          if (cancelled) return;
          pdfDocRef.current = loaded as unknown as typeof pdfDocRef.current;
        }

        const doc = pdfDocRef.current;
        const canvas = canvasRef.current;
        if (!doc || !canvas || cancelled) return;

        const safePage = Math.min(Math.max(1, currentPage), doc.numPages);
        const page = await doc.getPage(safePage);
        if (cancelled) return;

        const baseViewport = page.getViewport({ scale: 1.0 });
        const targetWidth = Math.max(300, Math.min(440, canvas.parentElement?.clientWidth || 380) - 20);
        const scale = targetWidth / baseViewport.width;
        const viewport = page.getViewport({ scale });
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await page.render({ canvasContext: ctx, viewport }).promise;
      } catch {
        if (!cancelled) {
          setPdfNotice('Canvas renderer fell back to structured text view for this file.');
          setTab('cleaned');
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [caseId, source?.id, source?.hasPdfBinary, currentPage, tab]);

  const pageObj = pages.find((p) => p.pageNumber === currentPage) || pages[0];
  const citationMatchesPage =
    activeCitation &&
    source &&
    activeCitation.sourceId === source.id &&
    activeCitation.pageNumber === currentPage;

  const handleSaveCorrection = async () => {
    if (!source || !pageObj || !draftText.trim()) return;
    setSaving(true);
    try {
      const res = await apiFetch<{ source: LegalSource; page: DocumentPage }>(
        `/api/cases/${caseId}/sources/${source.id}/pages/${pageObj.pageNumber}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ cleanedText: draftText }),
        },
      );
      setSource(res.source);
      setPages((prev) => prev.map((p) => (p.pageNumber === res.page.pageNumber ? res.page : p)));
      setEditing(false);
      onSourceUpdated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save correction.');
    } finally {
      setSaving(false);
    }
  };

  const renderHighlightedText = (text: string) => {
    const quote = citationMatchesPage ? activeCitation?.exactQuote?.trim() : '';
    if (!quote || quote.length < 8) {
      return <pre className="whitespace-pre-wrap font-sans text-[13px] leading-relaxed text-[#1E2E26]">{text}</pre>;
    }
    const idx = text.toLowerCase().indexOf(quote.toLowerCase().slice(0, Math.min(48, quote.length)));
    if (idx < 0) {
      return (
        <div className="space-y-3">
          <div className="p-2.5 text-xs bg-[#FBF8EF] border border-[#E8DBB9] text-[#6B531D] rounded-md">
            Exact character match was not found on this cleaned view — verify wording directly against the original page.
          </div>
          <pre className="whitespace-pre-wrap font-sans text-[13px] leading-relaxed text-[#1E2E26]">{text}</pre>
        </div>
      );
    }
    const matchEnd = Math.min(text.length, idx + quote.length);
    return (
      <pre className="whitespace-pre-wrap font-sans text-[13px] leading-relaxed text-[#1E2E26]">
        {text.slice(0, idx)}
        <mark className="bg-[#F4EEDC] text-[#13221B] px-0.5 rounded border-b border-[#B59449]">
          {text.slice(idx, matchEnd)}
        </mark>
        {text.slice(matchEnd)}
      </pre>
    );
  };

  return (
    <aside
      aria-label="Source Viewer"
      className="w-full lg:w-[400px] xl:w-[440px] shrink-0 h-full bg-white border-l border-[#DFE6E1] flex flex-col"
    >
      {/* Header */}
      <div className="px-4 py-3 border-b border-[#DFE6E1] flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[11px] font-medium text-[#52635A] flex items-center gap-1.5">
            <span>Source viewer</span>
            {source && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">v{source.currentVersion}</span>
              </>
            )}
          </div>
          <h3 className="text-sm font-semibold text-[#13221B] truncate mt-0.5">
            {source?.title || (loading ? 'Loading source...' : 'Select a source or citation')}
          </h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close source viewer"
          className="p-1.5 text-[#52635A] hover:text-[#13221B] hover:bg-[#F3F7F5] rounded-md transition-colors"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {!sourceId && (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-[#52635A]">
          <FileText className="w-7 h-7 mb-3 text-[#9FB0A6]" />
          <p className="text-sm font-medium text-[#13221B]">No source open</p>
          <p className="text-xs mt-1 leading-relaxed max-w-[240px]">
            Click any numbered citation like [1] in an answer or choose a document from the Knowledge Base to inspect the original page.
          </p>
        </div>
      )}

      {error && (
        <div className="m-4 p-3 text-xs bg-[#FDF3F2] border border-[#ECC8C5] text-[#8F2820] rounded-md">
          {error}
        </div>
      )}

      {source && !loading && (
        <>
          {/* Active citation callout strip */}
          {citationMatchesPage && activeCitation && (
            <div className="px-4 py-2.5 bg-[#FBF8EF] border-b border-[#E8DBB9] space-y-1">
              <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[#6B531D]">
                <span className="font-mono">
                  Citation [{activeCitation.citationIndex}] · {activeCitation.claimCategory}
                </span>
                <span>{activeCitation.precisionLevel.replace('_', ' ')}</span>
              </div>
              <p className="text-xs text-[#3C331A] leading-snug line-clamp-3">
                "{activeCitation.exactQuote}"
              </p>
              {activeCitation.highlightNote && (
                <p className="text-[11px] text-[#7D6630]">{activeCitation.highlightNote}</p>
              )}
            </div>
          )}

          {/* View tabs & pagination */}
          <div className="px-4 py-2 border-b border-[#EEF2EF] flex items-center justify-between gap-2">
            <div className="flex items-center gap-1 p-0.5 bg-[#F3F7F5] rounded-md">
              {source.hasPdfBinary && (
                <button
                  type="button"
                  onClick={() => setTab('preview')}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                    tab === 'preview' ? 'bg-white text-[#143A2A] shadow-sm' : 'text-[#52635A]'
                  }`}
                >
                  PDF Page
                </button>
              )}
              <button
                type="button"
                onClick={() => setTab('cleaned')}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                  tab === 'cleaned' ? 'bg-white text-[#143A2A] shadow-sm' : 'text-[#52635A]'
                }`}
              >
                Cleaned
              </button>
              <button
                type="button"
                onClick={() => setTab('raw')}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                  tab === 'raw' ? 'bg-white text-[#143A2A] shadow-sm' : 'text-[#52635A]'
                }`}
              >
                Raw OCR
              </button>
            </div>

            <div className="flex items-center gap-1 text-xs font-mono tabular-nums text-[#52635A]">
              <button
                type="button"
                aria-label="Previous page"
                disabled={currentPage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                className="p-1 hover:bg-[#F3F7F5] rounded disabled:opacity-35"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span>
                {currentPage}/{Math.max(1, pages.length)}
              </span>
              <button
                type="button"
                aria-label="Next page"
                disabled={currentPage >= pages.length}
                onClick={() => setCurrentPage((p) => Math.min(pages.length, p + 1))}
                className="p-1 hover:bg-[#F3F7F5] rounded disabled:opacity-35"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Main viewer scroll area */}
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {/* Web snapshot external link */}
            {source.sourceUrl && (
              <a
                href={source.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-between gap-2 px-3 py-2 text-xs text-[#143A2A] bg-[#F3F7F5] hover:bg-[#E7F0EB] border border-[#DFE6E1] rounded-md transition-colors"
              >
                <span className="truncate">Snapshot: {source.sourceUrl}</span>
                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
              </a>
            )}

            {/* Signature & OCR warning strip */}
            {(source.isSigned === false || (pageObj && pageObj.uncertainFlags.length > 0)) && (
              <div className="p-3 bg-[#FBF8EF] border border-[#E8DBB9] rounded-md space-y-1.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[#6B531D]">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>Review caution</span>
                </div>
                {source.isSigned === false && (
                  <p className="text-xs text-[#4F3F1A]">
                    This document appears unsigned or draft. Do not treat proposals as executed obligations.
                  </p>
                )}
                {pageObj?.uncertainFlags.map((flag, i) => (
                  <p key={i} className="text-xs text-[#4F3F1A]">
                    <span className="font-mono">{flag.text}</span> — {flag.note}
                  </p>
                ))}
              </div>
            )}

            {pdfNotice && (
              <div className="p-2.5 text-xs bg-[#F3F7F5] border border-[#DFE6E1] text-[#52635A] rounded-md">
                {pdfNotice}
              </div>
            )}

            {/* Real PDF.js canvas + region highlight */}
            {tab === 'preview' && source.hasPdfBinary && (
              <div className="relative border border-[#DFE6E1] rounded-md bg-[#FAFBF9] p-2 flex justify-center overflow-hidden">
                <div className="relative inline-block">
                  <canvas ref={canvasRef} className="block max-w-full h-auto rounded-sm shadow-sm" />
                  {citationMatchesPage && activeCitation?.bbox && (
                    <div
                      aria-label="Highlighted supporting region"
                      style={{
                        left: `${activeCitation.bbox.x * 100}%`,
                        top: `${activeCitation.bbox.y * 100}%`,
                        width: `${activeCitation.bbox.w * 100}%`,
                        height: `${activeCitation.bbox.h * 100}%`,
                      }}
                      className="absolute bg-[#B59449]/22 border border-[#B59449] rounded-sm pointer-events-none"
                    />
                  )}
                </div>
              </div>
            )}

            {/* Audio/video timestamped segments */}
            {tab === 'cleaned' && pageObj?.segments && pageObj.segments.length > 0 && (
              <div className="space-y-2.5">
                {pageObj.segments.map((seg, idx) => {
                  const isActive =
                    citationMatchesPage &&
                    activeCitation?.timestampStartSec !== undefined &&
                    activeCitation.timestampStartSec === seg.startSec;
                  return (
                    <div
                      key={idx}
                      className={`p-3 rounded-md border text-xs leading-relaxed ${
                        isActive
                          ? 'bg-[#FBF8EF] border-[#B59449]'
                          : 'bg-[#FAFBF9] border-[#DFE6E1]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1 font-medium text-[#143A2A]">
                        <span>{seg.speaker}</span>
                        <span className="font-mono tabular-nums flex items-center gap-1 text-[#6B531D]">
                          <Clock className="w-3 h-3" />
                          {formatSec(seg.startSec)}
                        </span>
                      </div>
                      <p className="text-[#1E2E26]">{seg.text}</p>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Cleaned or Raw text view + Manual Correction */}
            {tab === 'cleaned' && pageObj && (!pageObj.segments || pageObj.segments.length === 0) && (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2 text-xs text-[#52635A]">
                  <span>
                    Extraction: {pageObj.extractionMethod.replace('_', ' ')} · Quality{' '}
                    <span className="font-mono tabular-nums">{Math.round(pageObj.qualityScore * 100)}%</span>
                  </span>
                  {!editing ? (
                    <button
                      type="button"
                      onClick={() => {
                        setDraftText(pageObj.cleanedText);
                        setEditing(true);
                      }}
                      className="inline-flex items-center gap-1 text-[#143A2A] hover:underline font-medium"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      Correct text
                    </button>
                  ) : null}
                </div>

                {editing ? (
                  <div className="space-y-2">
                    <textarea
                      value={draftText}
                      onChange={(e) => setDraftText(e.target.value)}
                      rows={12}
                      className="w-full p-3 text-[13px] font-sans border border-[#B59449] rounded-md bg-white text-[#13221B]"
                    />
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditing(false)}
                        className="px-3 py-1.5 text-xs text-[#52635A] hover:bg-[#F3F7F5] rounded-md"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={handleSaveCorrection}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-[#143A2A] text-white rounded-md hover:bg-[#1D4D38]"
                      >
                        <Check className="w-3.5 h-3.5" />
                        {saving ? 'Saving...' : 'Save & re-index'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="p-3.5 bg-[#FAFBF9] border border-[#DFE6E1] rounded-md">
                    {renderHighlightedText(pageObj.cleanedText || pageObj.rawText)}
                  </div>
                )}

                {pageObj.suppressedNoise.length > 0 && (
                  <details className="text-xs text-[#52635A]">
                    <summary className="cursor-pointer hover:text-[#13221B]">
                      {pageObj.suppressedNoise.length} scan noise lines suppressed from answers
                    </summary>
                    <ul className="mt-2 pl-4 list-disc space-y-1 font-mono text-[11px]">
                      {pageObj.suppressedNoise.map((n, idx) => (
                        <li key={idx}>{n}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            )}

            {tab === 'raw' && pageObj && (
              <div className="p-3.5 bg-[#FAFBF9] border border-[#DFE6E1] rounded-md">
                <pre className="whitespace-pre-wrap font-mono text-[11.5px] leading-relaxed text-[#3E4F46]">
                  {pageObj.rawText || '(No raw text extracted for this page.)'}
                </pre>
              </div>
            )}
          </div>
        </>
      )}
    </aside>
  );
}
