import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Edit3,
  FileUp,
  FolderGit2,
  Layers,
  Loader2,
  MessageSquarePlus,
  Paperclip,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { useAI } from '../../context/AIContext';
import { aiService } from '../../services/aiService';
import { AIAttachment, AIContextRefs, AIMessageItem, AISourceUsed } from '../../types/ai';
import { ContextSelectorModal } from './ContextSelectorModal';
import { SafeMarkdown } from './SafeMarkdown';

interface AIChatWorkspaceProps {
  compact?: boolean;
  initialMode?: string;
}

const WELCOME_ACTIONS: Array<{
  title: string;
  desc: string;
  prompt: string;
  mode: string;
  route?: string;
  openContext?: boolean;
}> = [
  {
    title: 'Generate application code',
    desc: 'Create production Java, Python, Node.js, or Go modules',
    prompt: 'Generate a clean, production-ready ',
    mode: 'coding',
  },
  {
    title: 'Debug my code',
    desc: 'Paste an error or attach repository files for root-cause analysis',
    prompt: 'Debug the following issue and propose minimal corrected code:\n',
    mode: 'coding',
    openContext: true,
  },
  {
    title: 'Explain existing code',
    desc: 'Understand classes, dependencies, and build configs in your repo',
    prompt: 'Explain the architecture, entrypoints, and dependencies of the attached repository files.',
    mode: 'coding',
    openContext: true,
  },
  {
    title: 'Create a Jenkins pipeline',
    desc: 'Generate a visual CI/CD pipeline and Jenkinsfiles with natural language',
    prompt: '',
    mode: 'pipeline',
    route: '/ai/pipeline-builder',
  },
  {
    title: 'Troubleshoot a failed build',
    desc: 'Inspect Jenkins build logs, failing stage, and exact command error',
    prompt: 'Analyze the attached Jenkins build failure, summarize confirmed root causes, and provide concrete fixes.',
    mode: 'build_troubleshoot',
    openContext: true,
  },
  {
    title: 'Generate a Dockerfile',
    desc: 'Multi-stage, non-root, security-hardened container build',
    prompt: 'Generate a multi-stage, non-root production Dockerfile tailored to this repository.',
    mode: 'devops',
  },
  {
    title: 'Generate Kubernetes manifests',
    desc: 'Deployment, Service, Ingress, ConfigMap, and health probes',
    prompt: 'Generate production Kubernetes Deployment, Service, HPA, and Ingress YAML manifests with readiness/liveness probes.',
    mode: 'devops',
  },
  {
    title: 'Generate Terraform code',
    desc: 'Modular, remote-state-ready cloud infrastructure templates',
    prompt: 'Generate modular Terraform HCL code with variables, outputs, and remote state best practices for ',
    mode: 'devops',
  },
  {
    title: 'Analyze SonarQube issues',
    desc: 'Remediate bugs, code smells, coverage gaps, and security hotspots',
    prompt: 'Analyze SonarQube quality gate failures and issues for the selected pipeline and provide remediation snippets.',
    mode: 'security',
    openContext: true,
  },
  {
    title: 'Fix security vulnerabilities',
    desc: 'Review Trivy FS/Image CVEs and upgrade vulnerable dependencies',
    prompt: 'Analyze the Trivy vulnerability findings, highlight confirmed critical/high CVEs, and provide minimal remediation steps.',
    mode: 'security',
    openContext: true,
  },
  {
    title: 'Troubleshoot Nexus publishing',
    desc: 'Resolve pom.xml/settings.xml 401/403/405/checksum/version errors',
    prompt: 'Troubleshoot Nexus Repository artifact publishing failure and provide corrected build/settings configuration.',
    mode: 'build_troubleshoot',
    openContext: true,
  },
  {
    title: 'Troubleshoot ArgoCD deployments',
    desc: 'Diagnose OutOfSync, Degraded pods, ImagePullBackOff, and Sync hooks',
    prompt: 'Analyze the selected ArgoCD application sync/health status and diagnose deployment issues.',
    mode: 'devops',
    openContext: true,
  },
];

export const AIChatWorkspace: React.FC<AIChatWorkspaceProps> = ({
  compact = false,
  initialMode = 'general',
}) => {
  const navigate = useNavigate();
  const {
    health,
    refreshHealth,
    pageContext,
    setPageContext,
    drawerSeed,
    consumeDrawerSeed,
    activeConversationId,
    setActiveConversationId,
    conversations,
    refreshConversations,
  } = useAI();

  const [messages, setMessages] = useState<AIMessageItem[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');

  const [prompt, setPrompt] = useState('');
  const [mode, setMode] = useState(initialMode);
  const [attachments, setAttachments] = useState<AIAttachment[]>([]);
  const [contextModalOpen, setContextModalOpen] = useState(false);

  const [streaming, setStreaming] = useState(false);
  const [streamStatus, setStreamStatus] = useState<string | null>(null);
  const [streamProgress, setStreamProgress] = useState<string[]>([]);
  const [streamDraft, setStreamDraft] = useState('');
  const [streamSources, setStreamSources] = useState<AISourceUsed[]>([]);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [expandedSources, setExpandedSources] = useState<Record<string, boolean>>({});
  const [sidebarOpen, setSidebarOpen] = useState(!compact);

  const activeCancelRef = useRef<(() => void) | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    scrollRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, streamDraft, streamStatus]);

  // Load conversation messages when activeConversationId changes
  useEffect(() => {
    if (!activeConversationId) {
      setMessages([]);
      return;
    }
    let cancelled = false;
    setLoadingMessages(true);
    aiService
      .getConversation(activeConversationId)
      .then((res) => {
        if (!cancelled) {
          setMessages(res.conversation.messages || []);
          if (res.conversation.context_refs && Object.keys(res.conversation.context_refs).length > 0) {
            setPageContext(res.conversation.context_refs);
          }
        }
      })
      .catch(() => {
        if (!cancelled) setMessages([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingMessages(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeConversationId, setPageContext]);

  // Consume quick prompt / autoSend passed via openCopilotDrawer
  useEffect(() => {
    if (!drawerSeed) return;
    if (drawerSeed.mode) setMode(drawerSeed.mode);
    if (drawerSeed.prompt) {
      setPrompt(drawerSeed.prompt);
      if (drawerSeed.autoSend) {
        const text = drawerSeed.prompt;
        consumeDrawerSeed();
        window.setTimeout(() => {
          handleSend(text);
        }, 40);
        return;
      }
    }
    consumeDrawerSeed();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawerSeed]);

  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter((c) => c.title.toLowerCase().includes(q));
  }, [conversations, searchQuery]);

  const contextChips = useMemo(() => {
    const chips: Array<{ key: keyof AIContextRefs | 'selected_file'; label: string; value?: string }> = [];
    if (pageContext.repository_url) {
      const shortRepo = pageContext.repository_url.split('/').slice(-2).join('/');
      chips.push({ key: 'repository_url', label: shortRepo });
    }
    if (pageContext.branch) {
      chips.push({ key: 'branch', label: `branch:${pageContext.branch}` });
    }
    if (pageContext.pipeline_name || pageContext.pipeline_id) {
      chips.push({
        key: 'pipeline_id',
        label: `pipeline:${pageContext.pipeline_name || pageContext.pipeline_id}`,
      });
    }
    if (pageContext.build_number) {
      chips.push({ key: 'build_number', label: `build:#${pageContext.build_number}` });
    }
    if (pageContext.stage_name) {
      chips.push({ key: 'stage_name', label: `stage:${pageContext.stage_name}` });
    }
    if (pageContext.argocd_application_name || pageContext.argocd_application_id) {
      chips.push({
        key: 'argocd_application_id',
        label: `argo:${pageContext.argocd_application_name || pageContext.argocd_application_id}`,
      });
    }
    for (const fp of pageContext.selected_files || []) {
      chips.push({ key: 'selected_file', label: fp, value: fp });
    }
    return chips;
  }, [pageContext]);

  const removeContextChip = (key: keyof AIContextRefs | 'selected_file', value?: string) => {
    if (key === 'selected_file' && value) {
      setPageContext({
        ...pageContext,
        selected_files: (pageContext.selected_files || []).filter((f) => f !== value),
      });
      return;
    }
    const next: AIContextRefs = { ...pageContext };
    delete (next as any)[key];
    if (key === 'pipeline_id') {
      delete next.pipeline_name;
      delete next.build_number;
      delete next.stage_name;
    }
    if (key === 'argocd_application_id') {
      delete next.argocd_application_name;
    }
    setPageContext(next);
  };

  const handleFileUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setErrorBanner(null);
    for (const file of Array.from(files)) {
      try {
        const uploaded = await aiService.uploadFile(file);
        setAttachments((prev) => [...prev, uploaded]);
      } catch (err: any) {
        setErrorBanner(err?.message || `Failed uploading ${file.name}`);
      }
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleSend = (overridePrompt?: string, regenerateMsgId?: string) => {
    const text = (overridePrompt ?? prompt).trim();
    if (!text && !regenerateMsgId) return;
    if (streaming) return;

    setErrorBanner(null);
    setStreaming(true);
    setStreamStatus('Resolving Platform Context');
    setStreamProgress([]);
    setStreamDraft('');
    setStreamSources([]);

    const optimisticUserMsg: AIMessageItem | null = !regenerateMsgId
      ? {
          id: `tmp_${Date.now()}`,
          conversation_id: activeConversationId || 'pending',
          role: 'user',
          content: text,
          context_refs: pageContext,
          sources_used: [],
          attachments: attachments.map((a) => ({ filename: a.filename, size: a.size })),
          prompt_tokens: 0,
          completion_tokens: 0,
          total_tokens: 0,
          usage_source: 'estimated',
          latency_ms: 0,
          status: 'completed',
          created_at: new Date().toISOString(),
        }
      : null;

    if (optimisticUserMsg) {
      setMessages((prev) => [...prev, optimisticUserMsg]);
    }
    if (!overridePrompt) setPrompt('');

    const currentAttachments = attachments;
    setAttachments([]);
    const editTarget = editingMessageId || undefined;
    setEditingMessageId(null);

    let resolvedConvId = activeConversationId;
    let accumulated = '';

    const handle = aiService.streamChat(
      {
        prompt: text || 'Regenerate response',
        conversation_id: activeConversationId,
        mode,
        context_refs: pageContext,
        attachments: currentAttachments,
        regenerate_from_message_id: regenerateMsgId,
        edit_message_id: editTarget,
      },
      (evt) => {
        if (evt.type === 'meta') {
          resolvedConvId = evt.conversation.id;
          if (!activeConversationId) {
            setActiveConversationId(evt.conversation.id);
          }
        } else if (evt.type === 'status') {
          setStreamStatus(evt.status);
        } else if (evt.type === 'progress') {
          setStreamProgress((prev) => [...prev.slice(-4), evt.message]);
        } else if (evt.type === 'sources') {
          setStreamSources(evt.sources_used || []);
        } else if (evt.type === 'delta') {
          accumulated += evt.content || '';
          setStreamDraft(accumulated);
        } else if (evt.type === 'done' || evt.type === 'cancelled') {
          setStreaming(false);
          setStreamStatus(evt.type === 'cancelled' ? 'Request Cancelled' : null);
          setStreamDraft('');
          activeCancelRef.current = null;

          const assistantMsg: AIMessageItem = {
            id: evt.message_id || `asst_${Date.now()}`,
            conversation_id: evt.conversation_id || resolvedConvId || '',
            role: 'assistant',
            content: evt.content || accumulated,
            context_refs: pageContext,
            sources_used: evt.type === 'done' ? evt.sources_used || streamSources : streamSources,
            attachments: [],
            model_name: evt.type === 'done' ? evt.model : health?.active_model || undefined,
            prompt_tokens: evt.type === 'done' ? evt.prompt_tokens : 0,
            completion_tokens: evt.type === 'done' ? evt.completion_tokens : 0,
            total_tokens: evt.type === 'done' ? evt.total_tokens : 0,
            usage_source: evt.type === 'done' ? evt.usage_source : 'estimated',
            latency_ms: evt.type === 'done' ? evt.latency_ms : 0,
            status: evt.type === 'cancelled' ? 'cancelled' : 'completed',
            created_at: new Date().toISOString(),
          };

          setMessages((prev) => [...prev, assistantMsg]);
          refreshConversations();
          if (evt.type === 'done') {
            window.setTimeout(() => setStreamStatus(null), 1500);
          }
        } else if (evt.type === 'error') {
          setStreaming(false);
          setStreamStatus(evt.status || 'AI Temporarily Unavailable');
          setStreamDraft('');
          activeCancelRef.current = null;
          setErrorBanner(evt.detail || 'AI inference failed.');
        }
      },
      (err) => {
        setStreaming(false);
        setStreamStatus('AI Temporarily Unavailable');
        setStreamDraft('');
        activeCancelRef.current = null;
        setErrorBanner(err.message || 'Streaming connection interrupted.');
      }
    );

    activeCancelRef.current = handle.cancel;
  };

  const handleStop = () => {
    activeCancelRef.current?.();
    activeCancelRef.current = null;
    setStreaming(false);
    setStreamStatus('Request Cancelled');
  };

  const handleNewChat = () => {
    setActiveConversationId(null);
    setMessages([]);
    setErrorBanner(null);
    setStreamDraft('');
    setStreamStatus(null);
  };

  const handleRenameSubmit = async (convId: string) => {
    if (!renameText.trim()) {
      setRenamingId(null);
      return;
    }
    try {
      await aiService.updateConversation(convId, { title: renameText.trim() });
      await refreshConversations();
    } finally {
      setRenamingId(null);
    }
  };

  const handleDeleteConversation = async (convId: string) => {
    await aiService.deleteConversation(convId);
    if (activeConversationId === convId) {
      handleNewChat();
    }
    await refreshConversations();
  };

  return (
    <div className="flex h-full min-h-0 bg-[#0B0D12] text-[#E6E9F0]">
      {/* Conversations Sidebar */}
      {sidebarOpen && (
        <aside
          className={`${
            compact ? 'w-56' : 'w-64'
          } shrink-0 border-r border-[#1F2432] bg-[#0E1118] flex flex-col min-h-0`}
        >
          <div className="p-3 border-b border-[#1F2432] space-y-2">
            <button
              type="button"
              onClick={handleNewChat}
              className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-[#0278D5] hover:bg-[#008CEB] text-white text-xs font-semibold cursor-pointer transition-colors"
            >
              <MessageSquarePlus className="w-3.5 h-3.5" />
              <span>New Chat</span>
            </button>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#6E7A94] absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search conversations..."
                className="w-full pl-8 pr-2.5 py-1.5 rounded-md bg-[#141925] border border-[#232A3C] text-xs text-white placeholder-[#6E7A94] focus:outline-none focus:border-[#00ADE4]"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            {filteredConversations.length === 0 ? (
              <div className="px-2 py-6 text-center text-[11px] text-[#6E7A94]">
                No conversations yet. Start chatting below.
              </div>
            ) : (
              filteredConversations.map((c) => {
                const isActive = c.id === activeConversationId;
                return (
                  <div
                    key={c.id}
                    className={`group rounded-md px-2.5 py-2 text-xs transition-colors ${
                      isActive
                        ? 'bg-[#00ADE4]/12 border border-[#00ADE4]/30 text-white'
                        : 'hover:bg-[#161B28] border border-transparent text-[#B0BACF]'
                    }`}
                  >
                    {renamingId === c.id ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          handleRenameSubmit(c.id);
                        }}
                        className="flex items-center gap-1"
                      >
                        <input
                          autoFocus
                          value={renameText}
                          onChange={(e) => setRenameText(e.target.value)}
                          onBlur={() => handleRenameSubmit(c.id)}
                          className="w-full px-1.5 py-0.5 rounded bg-[#0B0E15] border border-[#00ADE4] text-xs text-white"
                        />
                      </form>
                    ) : (
                      <div className="flex items-start justify-between gap-1.5">
                        <button
                          type="button"
                          onClick={() => setActiveConversationId(c.id)}
                          className="flex-1 text-left min-w-0 cursor-pointer"
                        >
                          <div className="font-medium truncate">{c.title}</div>
                          <div className="text-[10px] text-[#6E7A94] mt-0.5">
                            {new Date(c.updated_at).toLocaleDateString()}
                          </div>
                        </button>
                        <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setRenamingId(c.id);
                              setRenameText(c.title);
                            }}
                            title="Rename"
                            className="p-1 rounded hover:bg-[#232B3E] text-[#8C96AA] hover:text-white cursor-pointer"
                          >
                            <Edit3 className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteConversation(c.id)}
                            title="Delete"
                            className="p-1 rounded hover:bg-rose-500/20 text-[#8C96AA] hover:text-rose-300 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </aside>
      )}

      {/* Main Chat Pane */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        {/* Compact Sub-bar */}
        <div className="px-4 py-2 border-b border-[#1C2130] bg-[#0E1118] flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              className="px-2 py-1 rounded border border-[#242C3F] bg-[#141925] text-[#B0BACF] hover:text-white text-[11px] cursor-pointer"
            >
              {sidebarOpen ? 'Hide History' : 'Show History'}
            </button>

            <select
              value={mode}
              onChange={(e) => setMode(e.target.value)}
              className="px-2 py-1 rounded border border-[#242C3F] bg-[#141925] text-[#D8DFEC] text-[11px]"
            >
              <option value="general">General DevOps Copilot</option>
              <option value="coding">Coding Assistant</option>
              <option value="build_troubleshoot">Build Troubleshooting</option>
              <option value="security">Security Analysis (Sonar / Trivy)</option>
              <option value="devops">Infrastructure / K8s / ArgoCD</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium border ${
                health?.available
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
              }`}
              title={health?.detail || ''}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  health?.available ? 'bg-emerald-400' : 'bg-amber-400'
                }`}
              />
              <span>{health?.available ? `AI Ready (${health.active_model})` : health?.status || 'Checking AI...'}</span>
            </span>
            <button
              type="button"
              onClick={() => refreshHealth(true)}
              title="Refresh vLLM health status"
              className="p-1 rounded hover:bg-[#1B2232] text-[#8C96AA] hover:text-white cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Message Stream or Welcome Screen */}
        <div className="flex-1 overflow-y-auto px-4 py-5 space-y-5">
          {loadingMessages ? (
            <div className="flex items-center justify-center py-16 gap-2 text-xs text-[#8C96AA]">
              <Loader2 className="w-4 h-4 animate-spin text-[#00ADE4]" />
              <span>Loading conversation...</span>
            </div>
          ) : messages.length === 0 && !streaming ? (
            <div className="max-w-4xl mx-auto py-4 space-y-6">
              <div className="text-center space-y-2">
                <div className="w-10 h-10 rounded-xl bg-[#00ADE4]/15 border border-[#00ADE4]/30 flex items-center justify-center mx-auto">
                  <Sparkles className="w-5 h-5 text-[#38C6F4]" />
                </div>
                <h1 className={`${compact ? 'text-base' : 'text-xl'} font-bold text-white`}>
                  How can I help you build today?
                </h1>
                <p className="text-xs text-[#8C96AA] max-w-xl mx-auto">
                  Context-aware DevOps & Coding Copilot connected directly to your self-hosted{' '}
                  <span className="font-mono text-[#C8D0E0]">
                    {health?.active_model || health?.configured_model || 'Qwen2.5-Coder-7B-Instruct'}
                  </span>{' '}
                  model, GitHub repositories, Jenkins logs, SonarQube, Trivy, Nexus, Harbor, and ArgoCD.
                </p>
              </div>

              <div
                className={`grid gap-2.5 ${
                  compact ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
                }`}
              >
                {WELCOME_ACTIONS.map((item) => (
                  <button
                    key={item.title}
                    type="button"
                    onClick={() => {
                      if (item.route) {
                        navigate(item.route);
                        return;
                      }
                      setMode(item.mode);
                      setPrompt(item.prompt);
                      if (item.openContext) {
                        setContextModalOpen(true);
                      }
                    }}
                    className="p-3 rounded-lg border border-[#1E2536] bg-[#111520] hover:border-[#00ADE4]/50 hover:bg-[#151B2A] text-left transition-colors cursor-pointer group"
                  >
                    <div className="text-xs font-semibold text-white group-hover:text-[#38C6F4] flex items-center justify-between">
                      <span>{item.title}</span>
                      <ChevronRight className="w-3.5 h-3.5 text-[#6E7A94] group-hover:text-[#38C6F4]" />
                    </div>
                    <p className="text-[11px] text-[#8C96AA] mt-1 leading-snug">{item.desc}</p>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="max-w-4xl mx-auto space-y-5">
              {messages.map((msg) => {
                const isUser = msg.role === 'user';
                const sourcesOpen = Boolean(expandedSources[msg.id]);
                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`max-w-[92%] rounded-xl px-4 py-3 ${
                        isUser
                          ? 'bg-[#0278D5]/20 border border-[#0278D5]/40 text-white'
                          : 'bg-[#111520] border border-[#20273A] text-[#E6E9F0] w-full'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-3 mb-1.5 text-[10px] text-[#8C96AA]">
                        <span className="font-semibold uppercase tracking-wider">
                          {isUser ? 'You' : msg.model_name || 'AI Copilot'}
                        </span>
                        <span>{new Date(msg.created_at).toLocaleTimeString()}</span>
                      </div>

                      {isUser ? (
                        <div className="whitespace-pre-wrap text-[13px]">{msg.content}</div>
                      ) : (
                        <SafeMarkdown content={msg.content} />
                      )}

                      {msg.attachments && msg.attachments.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {msg.attachments.map((att, idx) => (
                            <span
                              key={idx}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#182032] border border-[#28334C] text-[11px] font-mono text-[#9DDDF7]"
                            >
                              <Paperclip className="w-3 h-3" />
                              {att.filename}
                            </span>
                          ))}
                        </div>
                      )}

                      {/* Assistant Footer: Copy, Regenerate, Tokens, Collapsible Sources */}
                      {!isUser && (
                        <div className="mt-3 pt-2 border-t border-[#1D2436] flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#8C96AA]">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard.writeText(msg.content);
                                setCopiedMsgId(msg.id);
                                window.setTimeout(() => setCopiedMsgId(null), 1600);
                              }}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded hover:bg-[#1B2234] hover:text-white cursor-pointer"
                            >
                              {copiedMsgId === msg.id ? (
                                <Check className="w-3 h-3 text-emerald-400" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                              <span>{copiedMsgId === msg.id ? 'Copied' : 'Copy Response'}</span>
                            </button>

                            <button
                              type="button"
                              disabled={streaming}
                              onClick={() => handleSend('Regenerate response', msg.id)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded hover:bg-[#1B2234] hover:text-white disabled:opacity-50 cursor-pointer"
                            >
                              <RefreshCw className="w-3 h-3" />
                              <span>Regenerate</span>
                            </button>

                            {msg.sources_used && msg.sources_used.length > 0 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedSources((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))
                                }
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded hover:bg-[#1B2234] text-[#38C6F4] cursor-pointer"
                              >
                                {sourcesOpen ? (
                                  <ChevronDown className="w-3 h-3" />
                                ) : (
                                  <ChevronRight className="w-3 h-3" />
                                )}
                                <span>Sources Used ({msg.sources_used.length})</span>
                              </button>
                            )}
                          </div>

                          {msg.total_tokens > 0 && (
                            <span className="font-mono text-[10px]">
                              {msg.total_tokens} tok ({msg.usage_source}) · {msg.latency_ms}ms
                            </span>
                          )}
                        </div>
                      )}

                      {isUser && (
                        <div className="mt-2 flex justify-end">
                          <button
                            type="button"
                            disabled={streaming}
                            onClick={() => {
                              setEditingMessageId(msg.id);
                              setPrompt(msg.content);
                            }}
                            className="inline-flex items-center gap-1 text-[10px] text-[#8C96AA] hover:text-white cursor-pointer"
                          >
                            <Edit3 className="w-3 h-3" />
                            <span>Edit Prompt</span>
                          </button>
                        </div>
                      )}

                      {!isUser && sourcesOpen && msg.sources_used && (
                        <div className="mt-2 p-2.5 rounded-lg bg-[#0B0E15] border border-[#1E2536] space-y-1 text-[11px]">
                          {msg.sources_used.map((src, sIdx) => (
                            <div key={sIdx} className="flex items-center justify-between gap-2">
                              <span
                                className={
                                  src.available ? 'text-emerald-300' : 'text-amber-300'
                                }
                              >
                                {src.available ? '✓' : '⚠'} {src.label}
                              </span>
                              {src.detail && (
                                <span className="text-[#7B859C] truncate max-w-[220px]">
                                  {src.detail}
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}

              {/* Active Streaming Bubble */}
              {streaming && (
                <div className="rounded-xl px-4 py-3 bg-[#111520] border border-[#00ADE4]/40 space-y-2">
                  <div className="flex items-center justify-between text-[11px]">
                    <div className="flex items-center gap-2 text-[#38C6F4] font-semibold">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>{streamStatus || 'Generating Response'}</span>
                    </div>
                    {streamProgress.length > 0 && (
                      <span className="text-[#8C96AA] truncate">
                        {streamProgress[streamProgress.length - 1]}
                      </span>
                    )}
                  </div>
                  {streamDraft && <SafeMarkdown content={streamDraft} />}
                </div>
              )}

              <div ref={scrollRef} />
            </div>
          )}
        </div>

        {/* Status / Error Banner */}
        {errorBanner && (
          <div className="mx-4 mb-2 px-3 py-2 rounded-lg border border-rose-500/40 bg-rose-500/10 flex items-center justify-between gap-2 text-xs text-rose-200">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{errorBanner}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              className="p-1 text-rose-300 hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Composer */}
        <div className="p-3 border-t border-[#1C2130] bg-[#0E1118] space-y-2">
          {/* Context Chips + Attachment Chips */}
          {(contextChips.length > 0 || attachments.length > 0 || editingMessageId) && (
            <div className="flex flex-wrap items-center gap-1.5">
              {editingMessageId && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-[11px] text-amber-200">
                  Editing previous prompt
                  <button
                    type="button"
                    onClick={() => {
                      setEditingMessageId(null);
                      setPrompt('');
                    }}
                    className="hover:text-white cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              )}
              {contextChips.map((chip, idx) => (
                <span
                  key={`${chip.key}-${idx}`}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#161D2E] border border-[#293550] text-[11px] text-[#9DDDF7] font-mono"
                >
                  <span>{chip.label}</span>
                  <button
                    type="button"
                    onClick={() => removeContextChip(chip.key, chip.value)}
                    className="text-[#7B859C] hover:text-white cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
              {attachments.map((att, idx) => (
                <span
                  key={`${att.filename}-${idx}`}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-[11px] text-emerald-200 font-mono"
                >
                  <Paperclip className="w-3 h-3" />
                  <span>{att.filename}</span>
                  <button
                    type="button"
                    onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                    className="hover:text-white cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="rounded-xl border border-[#252D40] bg-[#131824] p-2 focus-within:border-[#00ADE4] transition-colors">
            <textarea
              rows={compact ? 2 : 3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              placeholder="Ask AI Copilot about your code, Jenkins build logs, SonarQube, Trivy CVEs, Nexus, Harbor, ArgoCD, or pipelines..."
              className="w-full bg-transparent text-xs text-white placeholder-[#6E7A94] resize-none focus:outline-none px-1.5 py-1"
            />
            <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-[#1D2435]">
              <div className="flex items-center gap-1.5">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => handleFileUpload(e.target.files)}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#252D40] bg-[#171E2E] hover:bg-[#1F283D] text-[11px] text-[#C8D0E0] cursor-pointer"
                >
                  <FileUp className="w-3.5 h-3.5 text-[#38C6F4]" />
                  <span>Upload File</span>
                </button>
                <button
                  type="button"
                  onClick={() => setContextModalOpen(true)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#252D40] bg-[#171E2E] hover:bg-[#1F283D] text-[11px] text-[#C8D0E0] cursor-pointer"
                >
                  <Layers className="w-3.5 h-3.5 text-[#38C6F4]" />
                  <span>Add Context</span>
                </button>
              </div>

              <div className="flex items-center gap-2">
                {streaming ? (
                  <button
                    type="button"
                    onClick={handleStop}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer"
                  >
                    <Square className="w-3 h-3 fill-current" />
                    <span>Stop</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!prompt.trim()}
                    onClick={() => handleSend()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0278D5] hover:bg-[#008CEB] disabled:opacity-40 text-white text-xs font-semibold cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>Send</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      <ContextSelectorModal
        open={contextModalOpen}
        initialContext={pageContext}
        onClose={() => setContextModalOpen(false)}
        onApply={(next) => setPageContext(next)}
      />
    </div>
  );
};
