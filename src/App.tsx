import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Scale,
  PanelLeft,
  PanelRight,
  Plus,
  Search,
  BookOpen,
  Briefcase,
  Globe,
  FileBarChart,
  Bookmark,
  Settings,
  LogOut,
  Send,
  Copy,
  RotateCcw,
  Trash2,
  Edit2,
  Download,
  Check,
  AlertTriangle,
  MessageSquare,
} from 'lucide-react';
import { apiDownloadBlob, apiFetch, getStoredToken, setStoredToken } from './lib/api.ts';
import { AuthScreen } from './components/AuthScreen.tsx';
import { MarkdownWithCitations } from './components/MarkdownWithCitations.tsx';
import { SourceViewer } from './components/SourceViewer.tsx';
import {
  CasesPanel,
  KnowledgeBasePanel,
  ReportsPanel,
  SavedAnswersPanel,
  SettingsPanel,
  WebSourcesPanel,
} from './components/WorkspacePanels.tsx';
import type {
  ChatMessage,
  CitationItem,
  CollectionItem,
  ConversationSummary,
  CustomTemplate,
  IngestionJob,
  LanguageOption,
  LegalCase,
  LegalSource,
  RetrievalMode,
  SavedAnswer,
  SystemStatus,
  ToolPreset,
  UserProfile,
  WebSourceItem,
} from './types/caseleaf.ts';

type WorkspaceView =
  | 'chat'
  | 'knowledge'
  | 'cases'
  | 'web'
  | 'reports'
  | 'saved'
  | 'settings';

export default function App() {
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [booting, setBooting] = useState(true);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [viewerOpen, setViewerOpen] = useState(true);
  const [view, setView] = useState<WorkspaceView>('chat');

  const [cases, setCases] = useState<LegalCase[]>([]);
  const [activeCaseId, setActiveCaseId] = useState('');
  const [sources, setSources] = useState<LegalSource[]>([]);
  const [collections, setCollections] = useState<CollectionItem[]>([]);
  const [jobs, setJobs] = useState<IngestionJob[]>([]);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [selectedSourceIds, setSelectedSourceIds] = useState<string[]>([]);
  const [webSources, setWebSources] = useState<WebSourceItem[]>([]);
  const [savedAnswers, setSavedAnswers] = useState<SavedAnswer[]>([]);
  const [templates, setTemplates] = useState<CustomTemplate[]>([]);

  const [historySearch, setHistorySearch] = useState('');
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeConvId, setActiveConvId] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [followUps, setFollowUps] = useState<string[]>([]);

  const [question, setQuestion] = useState('');
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [toolPreset, setToolPreset] = useState<ToolPreset>('chat');
  const [language, setLanguage] = useState<LanguageOption>('en');
  const [mode, setMode] = useState<RetrievalMode>('gemini');
  const [selectedModel, setSelectedModel] = useState('gemini-helium');
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState('');
  const [copiedId, setCopiedId] = useState('');
  const [toast, setToast] = useState('');

  const [viewerSourceId, setViewerSourceId] = useState<string | null>(null);
  const [activeCitation, setActiveCitation] = useState<CitationItem | null>(null);

  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(''), 2800);
  };

  // Boot status & session check
  useEffect(() => {
    void (async () => {
      try {
        const st = await apiFetch<SystemStatus>('/api/status');
        setStatus(st);
        if (st.activeModel) setSelectedModel(st.activeModel);
        if (getStoredToken()) {
          const me = await apiFetch<{ user: UserProfile }>('/api/auth/me');
          setUser(me.user);
          setLanguage(me.user.preferredLanguage || 'en');
          setSelectedModel(me.user.preferredModel || st.activeModel);
        }
      } catch {
        setStoredToken('');
      } finally {
        setBooting(false);
      }
    })();
  }, []);

  const loadCases = useCallback(async () => {
    if (!user) return;
    const res = await apiFetch<{ cases: LegalCase[] }>('/api/cases');
    setCases(res.cases);
    setActiveCaseId((prev) => {
      if (prev && res.cases.some((c) => c.id === prev)) return prev;
      return res.cases[0]?.id || '';
    });
  }, [user]);

  const loadTemplates = useCallback(async () => {
    if (!user) return;
    const res = await apiFetch<{ templates: CustomTemplate[] }>('/api/templates');
    setTemplates(res.templates);
  }, [user]);

  useEffect(() => {
    if (user) {
      void loadCases();
      void loadTemplates();
    }
  }, [user, loadCases, loadTemplates]);

  const loadCaseData = useCallback(
    async (caseId: string, searchQ = '') => {
      if (!caseId) return;
      const [srcRes, convRes, webRes, savedRes] = await Promise.all([
        apiFetch<{
          sources: LegalSource[];
          collections: CollectionItem[];
          jobs: IngestionJob[];
          suggestions: string[];
        }>(`/api/cases/${caseId}/sources`),
        apiFetch<{ conversations: ConversationSummary[] }>(
          `/api/cases/${caseId}/conversations${searchQ ? `?q=${encodeURIComponent(searchQ)}` : ''}`,
        ),
        apiFetch<{ webSources: WebSourceItem[] }>(`/api/cases/${caseId}/web-sources`),
        apiFetch<{ savedAnswers: SavedAnswer[] }>(`/api/cases/${caseId}/saved-answers`),
      ]);
      setSources(srcRes.sources);
      setCollections(srcRes.collections);
      setJobs(srcRes.jobs);
      setSuggestions(srcRes.suggestions);
      setSelectedSourceIds((prev) => {
        const valid = prev.filter((id) => srcRes.sources.some((s) => s.id === id && s.approvedForAnswers));
        if (valid.length > 0) return valid;
        return srcRes.sources.filter((s) => s.approvedForAnswers).map((s) => s.id);
      });
      setConversations(convRes.conversations);
      setWebSources(webRes.webSources);
      setSavedAnswers(savedRes.savedAnswers);

      // Default open viewer to first PDF source for immediate inspection
      setViewerSourceId((prev) => {
        if (prev && srcRes.sources.some((s) => s.id === prev)) return prev;
        return srcRes.sources[0]?.id || null;
      });

      if (convRes.conversations.length > 0) {
        setActiveConvId((prev) =>
          prev && convRes.conversations.some((c) => c.id === prev) ? prev : convRes.conversations[0].id,
        );
      } else {
        setActiveConvId('');
        setMessages([]);
      }
    },
    [],
  );

  useEffect(() => {
    if (activeCaseId) {
      void loadCaseData(activeCaseId, historySearch);
    }
  }, [activeCaseId, historySearch, loadCaseData]);

  // Poll indexing jobs while any source is queued/processing
  useEffect(() => {
    if (!activeCaseId) return;
    const hasActiveJob = jobs.some((j) =>
      ['queued', 'extracting', 'vision_ocr', 'chunking', 'embedding'].includes(j.stage),
    );
    if (!hasActiveJob) return;
    const timer = window.setInterval(() => {
      void loadCaseData(activeCaseId, historySearch);
    }, 2200);
    return () => window.clearInterval(timer);
  }, [activeCaseId, jobs, historySearch, loadCaseData]);

  // Load messages when active conversation changes
  useEffect(() => {
    if (!activeCaseId || !activeConvId) {
      setMessages([]);
      return;
    }
    void (async () => {
      try {
        const res = await apiFetch<{ conversation: ConversationSummary; messages: ChatMessage[] }>(
          `/api/cases/${activeCaseId}/conversations/${activeConvId}`,
        );
        setMessages(res.messages);
      } catch {
        setMessages([]);
      }
    })();
  }, [activeCaseId, activeConvId]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, sending]);

  const handleNewResearch = async () => {
    if (!activeCaseId) return;
    const res = await apiFetch<{ conversation: ConversationSummary; messages: ChatMessage[] }>(
      `/api/cases/${activeCaseId}/conversations`,
      {
        method: 'POST',
        body: JSON.stringify({
          title: 'New Research',
          selectedSourceIds,
          language,
          mode,
        }),
      },
    );
    setConversations((prev) => [res.conversation, ...prev]);
    setActiveConvId(res.conversation.id);
    setMessages([]);
    setFollowUps([]);
    setView('chat');
  };

  const sendQuestion = async (
    overrideText?: string,
    overridePreset?: ToolPreset,
    editId?: string,
  ) => {
    const text = (overrideText ?? question).trim();
    if (!text || !activeCaseId || sending) return;
    setChatError('');
    setSending(true);
    setView('chat');

    try {
      let convId = activeConvId;
      if (!convId) {
        const created = await apiFetch<{ conversation: ConversationSummary }>(
          `/api/cases/${activeCaseId}/conversations`,
          {
            method: 'POST',
            body: JSON.stringify({
              title: text.slice(0, 64),
              selectedSourceIds,
              language,
              mode,
            }),
          },
        );
        convId = created.conversation.id;
        setActiveConvId(convId);
        setConversations((prev) => [created.conversation, ...prev]);
      }

      const res = await apiFetch<{
        conversation: ConversationSummary;
        userMessage: ChatMessage;
        assistantMessage: ChatMessage;
        suggestedFollowUps: string[];
      }>(`/api/cases/${activeCaseId}/chat`, {
        method: 'POST',
        body: JSON.stringify({
          conversationId: convId,
          question: text,
          selectedSourceIds,
          language,
          mode,
          toolPreset: overridePreset || toolPreset,
          model: selectedModel,
          editMessageId: editId || editingMsgId || undefined,
        }),
      });

      setMessages((prev) => {
        const base =
          editId || editingMsgId
            ? prev.slice(
                0,
                Math.max(
                  0,
                  prev.findIndex((m) => m.id === (editId || editingMsgId)),
                ),
              )
            : prev;
        return [...base, res.userMessage, res.assistantMessage];
      });
      setConversations((prev) =>
        prev.map((c) => (c.id === res.conversation.id ? res.conversation : c)),
      );
      setFollowUps(res.suggestedFollowUps || []);
      setQuestion('');
      setEditingMsgId(null);

      // Open first verified citation automatically if viewer is visible
      if (viewerOpen && res.assistantMessage.citations.length > 0) {
        const first = res.assistantMessage.citations[0];
        setActiveCitation(first);
        setViewerSourceId(first.sourceId);
      }
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Unable to send question.');
    } finally {
      setSending(false);
    }
  };

  const handleSaveAnswer = async (msg: ChatMessage) => {
    if (!activeCaseId) return;
    await apiFetch(`/api/cases/${activeCaseId}/saved-answers`, {
      method: 'POST',
      body: JSON.stringify({
        title: msg.content.slice(0, 62).replace(/[#*]/g, '').trim() || 'Saved Research Answer',
        content: msg.content,
        messageId: msg.id,
        citations: msg.citations,
      }),
    });
    showToast('Saved to Saved Answers.');
    void loadCaseData(activeCaseId, historySearch);
  };

  const handleDeleteMessage = async (msgId: string) => {
    if (!activeCaseId || !activeConvId) return;
    const res = await apiFetch<{ messages: ChatMessage[] }>(
      `/api/cases/${activeCaseId}/conversations/${activeConvId}/messages/${msgId}`,
      { method: 'DELETE' },
    );
    setMessages(res.messages);
  };

  const handleDeleteConversation = async (convId: string) => {
    if (!activeCaseId) return;
    await apiFetch(`/api/cases/${activeCaseId}/conversations/${convId}`, { method: 'DELETE' });
    const next = conversations.filter((c) => c.id !== convId);
    setConversations(next);
    if (activeConvId === convId) {
      setActiveConvId(next[0]?.id || '');
    }
  };

  const handleExportMsg = async (msg: ChatMessage, format: 'pdf' | 'docx') => {
    if (!activeCaseId) return;
    const title = activeCase?.title ? `${activeCase.title} — Brief` : 'Caseleaf Research Brief';
    await apiDownloadBlob(
      `/api/cases/${activeCaseId}/export`,
      {
        format,
        title,
        content: msg.content,
        citations: msg.citations,
        gaps: msg.gaps,
      },
      `caseleaf_report.${format}`,
    );
    showToast(`Exported ${format.toUpperCase()} report with references.`);
  };

  const handleLogout = async () => {
    await apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => null);
    setStoredToken('');
    setUser(null);
    setCases([]);
    setActiveCaseId('');
    setMessages([]);
  };

  const handleToggleSource = (id: string) => {
    setSelectedSourceIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handleSelectCitation = (c: CitationItem) => {
    setActiveCitation(c);
    setViewerSourceId(c.sourceId);
    setViewerOpen(true);
  };

  if (booting) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#FAFBF9] text-[#52635A] text-sm">
        Loading Caseleaf AI...
      </div>
    );
  }

  if (!user) {
    return <AuthScreen status={status} onAuthenticated={(u) => setUser(u)} />;
  }

  const activeCase = cases.find((c) => c.id === activeCaseId);
  const selectedCount = selectedSourceIds.length;

  return (
    <div className="h-screen w-full flex overflow-hidden bg-[#FAFBF9] text-[#13221B]">
      {/* Left Collapsible Sidebar */}
      {sidebarOpen && (
        <aside className="w-[260px] shrink-0 h-full bg-[#143A2A] text-[#FAFBF9] flex flex-col border-r border-[#0F2C20]">
          {/* Wordmark */}
          <div className="px-4 h-14 flex items-center justify-between border-b border-white/10">
            <div className="flex items-center gap-2">
              <Scale className="w-4 h-4 text-[#E8DBB9]" aria-hidden="true" />
              <span className="font-editorial text-[17px] tracking-tight text-white whitespace-nowrap">
                Caseleaf AI
              </span>
            </div>
            <button
              type="button"
              onClick={() => setSidebarOpen(false)}
              aria-label="Collapse sidebar"
              className="p-1.5 text-[#BFD0C6] hover:text-white rounded"
            >
              <PanelLeft className="w-4 h-4" />
            </button>
          </div>

          {/* Primary action */}
          <div className="p-3">
            <button
              type="button"
              onClick={() => void handleNewResearch()}
              className="w-full h-9 px-3 bg-[#E8DBB9] hover:bg-[#DFCE9F] text-[#143A2A] text-xs font-semibold rounded-md flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              New research
            </button>
          </div>

          {/* Workspace navigation */}
          <nav className="px-2 space-y-0.5 text-[13px]">
            {[
              { id: 'chat' as const, label: 'Research chat', icon: MessageSquare },
              { id: 'knowledge' as const, label: 'Knowledge base', icon: BookOpen },
              { id: 'cases' as const, label: 'Cases', icon: Briefcase },
              { id: 'web' as const, label: 'Website sources', icon: Globe },
              { id: 'reports' as const, label: 'Reports & tools', icon: FileBarChart },
              { id: 'saved' as const, label: 'Saved answers', icon: Bookmark },
              { id: 'settings' as const, label: 'Settings', icon: Settings },
            ].map((item) => {
              const Icon = item.icon;
              const active = view === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setView(item.id)}
                  className={`w-full px-3 py-2 rounded-md flex items-center gap-2.5 text-left transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-white/14 text-white font-medium'
                      : 'text-[#C8D8CE] hover:bg-white/8 hover:text-white'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Searchable conversation history */}
          <div className="mt-4 px-3 pt-3 border-t border-white/10 flex-1 flex flex-col min-h-0">
            <div className="relative mb-2">
              <Search className="w-3.5 h-3.5 text-[#9BB2A6] absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder="Search history..."
                className="w-full h-8 pl-8 pr-2.5 text-xs bg-white/10 border border-white/15 rounded-md text-white placeholder:text-[#A4BAAE] focus:bg-white/15"
              />
            </div>

            <div className="flex-1 overflow-y-auto space-y-0.5 pr-1">
              {conversations.length === 0 && (
                <div className="px-2 py-3 text-[11px] text-[#9BB2A6]">No threads yet in this matter.</div>
              )}
              {conversations.map((c) => (
                <div
                  key={c.id}
                  className={`group flex items-center justify-between gap-1 px-2 py-1.5 rounded text-xs cursor-pointer transition-colors ${
                    activeConvId === c.id && view === 'chat'
                      ? 'bg-white/14 text-white'
                      : 'text-[#C2D2C9] hover:bg-white/8'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setActiveConvId(c.id);
                      setView('chat');
                    }}
                    className="flex-1 text-left truncate"
                  >
                    {c.title}
                  </button>
                  <button
                    type="button"
                    aria-label="Delete thread"
                    onClick={() => void handleDeleteConversation(c.id)}
                    className="opacity-0 group-hover:opacity-100 p-0.5 text-[#9BB2A6] hover:text-[#F5C2BC]"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Account footer */}
          <div className="p-3 border-t border-white/10 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-medium text-white truncate">{user.fullName}</div>
              <div className="text-[11px] text-[#A8BEB2] truncate">{user.roleLabel}</div>
            </div>
            <button
              type="button"
              onClick={() => void handleLogout()}
              title="Sign out"
              className="p-1.5 text-[#BFD0C6] hover:text-white rounded"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </aside>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 h-full">
        {/* Top bar */}
        <header className="h-14 px-4 bg-white border-b border-[#DFE6E1] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            {!sidebarOpen && (
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                aria-label="Open sidebar"
                className="p-1.5 text-[#52635A] hover:bg-[#F3F7F5] rounded-md"
              >
                <PanelLeft className="w-4 h-4" />
              </button>
            )}

            {/* Case Switcher */}
            <select
              aria-label="Active legal case"
              value={activeCaseId}
              onChange={(e) => setActiveCaseId(e.target.value)}
              className="h-9 max-w-[340px] px-2.5 text-sm font-medium bg-[#FAFBF9] border border-[#DFE6E1] rounded-md text-[#13221B] truncate"
            >
              {cases.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>

            <span className="hidden md:inline text-xs text-[#52635A] whitespace-nowrap font-mono tabular-nums">
              {selectedCount}/{sources.length} sources selected
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {!status?.geminiConfigured && (
              <button
                type="button"
                onClick={() => setView('settings')}
                className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-[#876B2C] bg-[#FBF8EF] border border-[#E8DBB9] rounded-md whitespace-nowrap"
              >
                <AlertTriangle className="w-3 h-3" />
                Gemini unavailable · Local Search
              </button>
            )}
            <button
              type="button"
              onClick={() => setViewerOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium bg-white border border-[#DFE6E1] hover:bg-[#F3F7F5] text-[#143A2A] rounded-md whitespace-nowrap"
            >
              <PanelRight className="w-4 h-4" />
              <span>{viewerOpen ? 'Hide viewer' : 'Source viewer'}</span>
            </button>
          </div>
        </header>

        {/* Workspace body + Right Source Viewer */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          <main className="flex-1 overflow-y-auto flex flex-col min-w-0">
            {view === 'chat' && (
              <div className="flex-1 flex flex-col h-full min-h-0">
                {/* Messages list */}
                <div className="flex-1 overflow-y-auto px-5 py-6">
                  <div className="max-w-3xl mx-auto space-y-6">
                    {messages.length === 0 && (
                      <div className="py-10 space-y-6">
                        <div className="space-y-2">
                          <h1 className="font-editorial text-3xl text-[#13221B] font-medium">
                            {activeCase?.title || 'Select or create a legal matter'}
                          </h1>
                          <p className="text-sm text-[#52635A] max-w-2xl leading-relaxed">
                            {activeCase?.summary ||
                              'Ask a question in English, Hindi, or Hinglish. Answers cite exact supporting quotes from your approved sources and flag contradictions or missing prices.'}
                          </p>
                        </div>

                        {suggestions.length > 0 && (
                          <div className="space-y-2">
                            <div className="text-xs font-medium text-[#52635A]">Suggested questions for selected documents</div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                              {suggestions.map((q, idx) => (
                                <button
                                  key={idx}
                                  type="button"
                                  onClick={() => void sendQuestion(q)}
                                  className="p-3.5 text-left text-[13px] leading-snug bg-white hover:bg-[#F3F7F5] border border-[#DFE6E1] rounded-md text-[#13221B] transition-colors"
                                >
                                  {q}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {messages.map((msg) => (
                      <div
                        key={msg.id}
                        className={msg.role === 'user' ? 'flex justify-end' : 'space-y-2.5'}
                      >
                        {msg.role === 'user' ? (
                          <div className="max-w-[82%] space-y-1">
                            <div className="px-4 py-3 bg-[#143A2A] text-white text-[14px] leading-relaxed rounded-md">
                              {msg.content}
                            </div>
                            <div className="flex items-center justify-end gap-2 text-[11px] text-[#52635A]">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingMsgId(msg.id);
                                  setQuestion(msg.content);
                                }}
                                className="inline-flex items-center gap-1 hover:text-[#143A2A]"
                              >
                                <Edit2 className="w-3 h-3" /> Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteMessage(msg.id)}
                                className="inline-flex items-center gap-1 hover:text-[#8F2820]"
                              >
                                <Trash2 className="w-3 h-3" /> Delete
                              </button>
                            </div>
                          </div>
                        ) : (
                          <article className="bg-white border border-[#DFE6E1] rounded-md p-5 space-y-3">
                            <div className="flex items-center justify-between gap-2 text-[11px] text-[#52635A] font-mono">
                              <span>
                                Caseleaf AI · {msg.modelUsed} · {msg.citations.length} verified citation
                                {msg.citations.length === 1 ? '' : 's'}
                              </span>
                            </div>

                            <MarkdownWithCitations
                              content={msg.content}
                              citations={msg.citations}
                              onSelectCitation={handleSelectCitation}
                            />

                            {/* Contrary evidence callouts */}
                            {msg.contraryNotes.length > 0 && (
                              <div className="p-3 bg-[#FBF8EF] border border-[#E8DBB9] rounded-md space-y-1">
                                <div className="text-[11px] font-semibold text-[#6B531D]">
                                  Contrary evidence & draft cautions
                                </div>
                                {msg.contraryNotes.map((n, i) => (
                                  <p key={i} className="text-xs text-[#4A3A18]">
                                    • {n}
                                  </p>
                                ))}
                              </div>
                            )}

                            {/* Evidence gaps */}
                            {msg.gaps.length > 0 && (
                              <div className="p-3 bg-[#FAFBF9] border border-[#DFE6E1] rounded-md space-y-1">
                                <div className="text-[11px] font-semibold text-[#52635A]">
                                  Evidence gaps & uncertainties
                                </div>
                                {msg.gaps.map((g, i) => (
                                  <p key={i} className="text-xs text-[#52635A]">
                                    • {g}
                                  </p>
                                ))}
                              </div>
                            )}

                            {/* Verified citations index strip */}
                            {msg.citations.length > 0 && (
                              <div className="pt-2 border-t border-[#EEF2EF] flex flex-wrap gap-2">
                                {msg.citations.map((c) => (
                                  <button
                                    key={c.id}
                                    type="button"
                                    onClick={() => handleSelectCitation(c)}
                                    className="text-left px-2.5 py-1.5 text-[11px] bg-[#FAFBF9] hover:bg-[#F4EEDC] border border-[#DFE6E1] hover:border-[#DFCE9F] rounded transition-colors max-w-[260px] truncate"
                                  >
                                    <span className="font-mono font-semibold text-[#6B531D] mr-1">
                                      [{c.citationIndex}]
                                    </span>
                                    <span className="text-[#13221B]">{c.sourceTitle}</span>
                                    <span className="text-[#52635A] ml-1 font-mono tabular-nums">
                                      p.{c.pageNumber}
                                    </span>
                                  </button>
                                ))}
                              </div>
                            )}

                            {/* Message action bar */}
                            <div className="pt-2 border-t border-[#EEF2EF] flex flex-wrap items-center gap-3 text-[11px] text-[#52635A]">
                              <button
                                type="button"
                                onClick={() => {
                                  void navigator.clipboard.writeText(msg.content);
                                  setCopiedId(msg.id);
                                  window.setTimeout(() => setCopiedId(''), 1500);
                                }}
                                className="inline-flex items-center gap-1 hover:text-[#143A2A]"
                              >
                                {copiedId === msg.id ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                                {copiedId === msg.id ? 'Copied' : 'Copy'}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleSaveAnswer(msg)}
                                className="inline-flex items-center gap-1 hover:text-[#143A2A]"
                              >
                                <Bookmark className="w-3.5 h-3.5" /> Save
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  const prevUser = messages
                                    .slice(0, messages.findIndex((m) => m.id === msg.id))
                                    .reverse()
                                    .find((m) => m.role === 'user');
                                  if (prevUser) void sendQuestion(prevUser.content, msg.toolPreset, prevUser.id);
                                }}
                                className="inline-flex items-center gap-1 hover:text-[#143A2A]"
                              >
                                <RotateCcw className="w-3.5 h-3.5" /> Retry
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleExportMsg(msg, 'pdf')}
                                className="inline-flex items-center gap-1 hover:text-[#143A2A]"
                              >
                                <Download className="w-3.5 h-3.5" /> PDF
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleExportMsg(msg, 'docx')}
                                className="inline-flex items-center gap-1 hover:text-[#143A2A]"
                              >
                                <Download className="w-3.5 h-3.5" /> DOCX
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteMessage(msg.id)}
                                className="inline-flex items-center gap-1 hover:text-[#8F2820] ml-auto"
                              >
                                <Trash2 className="w-3.5 h-3.5" /> Delete
                              </button>
                            </div>
                          </article>
                        )}
                      </div>
                    ))}

                    {sending && (
                      <div className="p-4 bg-white border border-[#DFE6E1] rounded-md text-xs text-[#52635A]">
                        Searching approved sources, checking contrary passages, and verifying quotes...
                      </div>
                    )}

                    {chatError && (
                      <div className="p-3 text-xs bg-[#FDF3F2] border border-[#ECC8C5] text-[#8F2820] rounded-md">
                        {chatError}
                      </div>
                    )}

                    {followUps.length > 0 && !sending && (
                      <div className="flex flex-wrap gap-2">
                        {followUps.map((f, i) => (
                          <button
                            key={i}
                            type="button"
                            onClick={() => void sendQuestion(f)}
                            className="px-3 py-1.5 text-xs bg-white hover:bg-[#F3F7F5] border border-[#DFE6E1] rounded-md text-[#143A2A]"
                          >
                            {f}
                          </button>
                        ))}
                      </div>
                    )}

                    <div ref={scrollEndRef} />
                  </div>
                </div>

                {/* Bottom Composer */}
                <div className="px-5 py-3 bg-white border-t border-[#DFE6E1] shrink-0">
                  <div className="max-w-3xl mx-auto space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2">
                        <select
                          aria-label="Research workflow"
                          value={toolPreset}
                          onChange={(e) => setToolPreset(e.target.value as ToolPreset)}
                          className="h-8 px-2 text-xs bg-[#FAFBF9] border border-[#DFE6E1] rounded-md text-[#13221B]"
                        >
                          <option value="chat">General Q&A</option>
                          <option value="agreement_review">Agreement Review</option>
                          <option value="legal_risks">Legal Risks</option>
                          <option value="student_explain">Student Explanation</option>
                          <option value="timeline">Chronological Timeline</option>
                          <option value="opposing_arguments">Opposing Arguments</option>
                          <option value="broad_summary">Broad Summary</option>
                        </select>

                        <select
                          aria-label="Answer language"
                          value={language}
                          onChange={(e) => setLanguage(e.target.value as LanguageOption)}
                          className="h-8 px-2 text-xs bg-[#FAFBF9] border border-[#DFE6E1] rounded-md text-[#13221B]"
                        >
                          <option value="en">English</option>
                          <option value="hi">Hindi (हिन्दी)</option>
                          <option value="hinglish">Hinglish</option>
                        </select>

                        <select
                          aria-label="Retrieval mode"
                          value={mode}
                          onChange={(e) => setMode(e.target.value as RetrievalMode)}
                          className="h-8 px-2 text-xs bg-[#FAFBF9] border border-[#DFE6E1] rounded-md text-[#13221B]"
                        >
                          <option value="gemini">Gemini</option>
                          <option value="local_search">Local Search</option>
                        </select>
                      </div>

                      {editingMsgId && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingMsgId(null);
                            setQuestion('');
                          }}
                          className="text-xs text-[#876B2C] hover:underline"
                        >
                          Cancel edit
                        </button>
                      )}
                    </div>

                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void sendQuestion();
                      }}
                      className="flex items-end gap-2"
                    >
                      <textarea
                        rows={2}
                        value={question}
                        onChange={(e) => setQuestion(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            void sendQuestion();
                          }
                        }}
                        placeholder="Ask about clauses, missing prices, unsigned drafts, or statutory provisions..."
                        className="flex-1 p-3 text-sm bg-[#FAFBF9] border border-[#DFE6E1] focus:border-[#143A2A] rounded-md resize-none text-[#13221B]"
                      />
                      <button
                        type="submit"
                        disabled={sending || !question.trim()}
                        className="h-11 px-4 bg-[#143A2A] hover:bg-[#1D4D38] disabled:opacity-50 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>Ask</span>
                      </button>
                    </form>
                  </div>
                </div>
              </div>
            )}

            {view === 'knowledge' && activeCaseId && (
              <KnowledgeBasePanel
                caseId={activeCaseId}
                sources={sources}
                collections={collections}
                jobs={jobs}
                selectedSourceIds={selectedSourceIds}
                onToggleSelect={handleToggleSource}
                onRefresh={() => void loadCaseData(activeCaseId, historySearch)}
                onInspectSource={(id) => {
                  setActiveCitation(null);
                  setViewerSourceId(id);
                  setViewerOpen(true);
                }}
              />
            )}

            {view === 'cases' && (
              <CasesPanel
                cases={cases}
                activeCaseId={activeCaseId}
                onSelectCase={(id) => {
                  setActiveCaseId(id);
                  setView('chat');
                }}
                onRefresh={() => void loadCases()}
              />
            )}

            {view === 'web' && activeCaseId && (
              <WebSourcesPanel
                caseId={activeCaseId}
                webSources={webSources}
                onRefresh={() => void loadCaseData(activeCaseId, historySearch)}
              />
            )}

            {view === 'reports' && activeCaseId && (
              <ReportsPanel
                caseId={activeCaseId}
                templates={templates}
                onRefreshTemplates={() => void loadTemplates()}
                onRunTool={(preset, promptText) => {
                  setToolPreset(preset);
                  void sendQuestion(promptText, preset);
                }}
              />
            )}

            {view === 'saved' && activeCaseId && (
              <SavedAnswersPanel
                caseId={activeCaseId}
                savedAnswers={savedAnswers}
                onRefresh={() => void loadCaseData(activeCaseId, historySearch)}
              />
            )}

            {view === 'settings' && (
              <SettingsPanel
                status={status}
                user={user}
                selectedModel={selectedModel}
                defaultLanguage={language}
                defaultMode={mode}
                onChangeModel={(m) => {
                  setSelectedModel(m);
                  void apiFetch('/api/settings/preferences', {
                    method: 'PATCH',
                    body: JSON.stringify({ preferredModel: m }),
                  }).catch(() => null);
                }}
                onChangeLanguage={(l) => {
                  setLanguage(l);
                  void apiFetch('/api/settings/preferences', {
                    method: 'PATCH',
                    body: JSON.stringify({ preferredLanguage: l }),
                  }).catch(() => null);
                }}
                onChangeMode={(m) => setMode(m)}
              />
            )}
          </main>

          {/* Right-hand Source Viewer */}
          {viewerOpen && activeCaseId && (
            <div className="hidden md:flex h-full">
              <SourceViewer
                caseId={activeCaseId}
                sourceId={viewerSourceId}
                activeCitation={activeCitation}
                onClose={() => setViewerOpen(false)}
                onSourceUpdated={() => void loadCaseData(activeCaseId, historySearch)}
              />
            </div>
          )}
        </div>
      </div>

      {/* Transient non-blocking confirmation toast */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-5 right-5 z-50 px-4 py-2.5 bg-[#143A2A] text-white text-xs font-medium rounded-md shadow-md"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
