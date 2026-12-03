import React, { useCallback, useEffect, useState } from 'react';
import { Box, Copy, Download, ExternalLink, RefreshCw, Search, ShieldCheck, Sparkles } from 'lucide-react';
import { Layout } from '../components/Layout';
import { DataTable, DataTableColumn } from '../components/DataTable';
import { EmbeddedAIAnalysisPanel } from '../components/ai/EmbeddedAIAnalysisPanel';
import { useApp } from '../context/AppContext';
import { apiDownload, apiRequest } from '../services/apiClient';
import { aiService } from '../services/aiService';
import { AIAnalysisRecord } from '../types/ai';
import { NexusArtifactItem } from '../components/BranchArtifactsTab';
import { formatRelativeTime } from '../utils/formatters';

interface SubscriptionArtifactsResponse {
  nexus: {
    provisioned: boolean;
    service_url: string;
    ui_url: string;
  };
  artifacts: NexusArtifactItem[];
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 10 || idx === 0 ? val.toFixed(idx === 0 ? 0 : 1) : val.toFixed(2)} ${units[idx]}`;
}

export const ArtifactsPage: React.FC = () => {
  const { activeProject, addToast } = useApp();
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [artifacts, setArtifacts] = useState<NexusArtifactItem[]>([]);
  const [nexusUiUrl, setNexusUiUrl] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiAnalysis, setAiAnalysis] = useState<AIAnalysisRecord | null>(null);
  const [targetArtifact, setTargetArtifact] = useState<NexusArtifactItem | null>(null);

  const loadArtifacts = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<SubscriptionArtifactsResponse>('/api/artifacts');
      setArtifacts(res.artifacts || []);
      setNexusUiUrl(res.nexus?.ui_url || res.nexus?.service_url || '');
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to Load Nexus Artifacts',
        description: err instanceof Error ? err.message : 'Unable to fetch published artifacts.',
      });
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    void loadArtifacts();
  }, [loadArtifacts]);

  const runNexusAI = async (art?: NexusArtifactItem | null, question?: string) => {
    setAiLoading(true);
    setAiError(null);
    const chosen = art ?? targetArtifact ?? artifacts[0] ?? null;
    if (chosen) setTargetArtifact(chosen);
    try {
      const res = await aiService.analyzeNexus({
        pipeline_id: chosen?.pipeline_id,
        branch: chosen?.branch,
        build_number: chosen?.build_number,
        repository_name: chosen?.repository,
        artifact_id: chosen?.artifact_id || chosen?.artifact_name,
        question,
      });
      setAiAnalysis(res.analysis);
    } catch (err: any) {
      setAiError(err?.detail || err?.message || 'Unable to analyze Nexus artifacts with AI.');
    } finally {
      setAiLoading(false);
    }
  };

  const filtered = artifacts.filter((a) => {
    const q = search.trim().toLowerCase();
    return (
      !q ||
      a.artifact_name.toLowerCase().includes(q) ||
      a.group_id.toLowerCase().includes(q) ||
      a.artifact_id.toLowerCase().includes(q) ||
      a.version.toLowerCase().includes(q) ||
      (a.resolved_version || '').toLowerCase().includes(q) ||
      a.pipeline_name.toLowerCase().includes(q) ||
      a.repository.toLowerCase().includes(q)
    );
  });

  const handleDownload = async (art: NexusArtifactItem) => {
    try {
      await apiDownload(
        `/api/artifacts/nexus/download?asset_id=${encodeURIComponent(
          art.primary_asset_id
        )}&pipeline_id=${encodeURIComponent(art.pipeline_id)}`,
        art.artifact_name
      );
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Download Failed',
        description: err instanceof Error ? err.message : 'Artifact is unavailable in Nexus.',
      });
    }
  };

  const columns: DataTableColumn<NexusArtifactItem>[] = [
    {
      key: 'name',
      header: 'Artifact Coordinates',
      render: (a) => (
        <div>
          <div className="font-semibold text-white flex items-center gap-1.5 font-mono">
            <Box className="w-3.5 h-3.5 text-[#38C6F4]" />
            {a.artifact_name}
          </div>
          <div className="text-[11px] font-mono text-[#7B859C] mt-0.5">
            {a.group_id ? `${a.group_id}:${a.artifact_id}` : a.artifact_id}
          </div>
        </div>
      ),
    },
    {
      key: 'version',
      header: 'Version & Repo',
      render: (a) => (
        <div className="space-y-0.5">
          <div className="font-mono text-xs text-[#38C6F4]">{a.resolved_version || a.version}</div>
          <div className="text-[11px] font-mono text-[#8C96AA]">{a.repository}</div>
        </div>
      ),
    },
    {
      key: 'pipeline',
      header: 'Pipeline / Build',
      render: (a) => (
        <div>
          <div className="text-xs text-[#D5DAE6]">{a.pipeline_name}</div>
          <div className="text-[11px] font-mono text-[#7B859C]">
            {a.branch} · #{a.build_number}
          </div>
        </div>
      ),
    },
    {
      key: 'size',
      header: 'Type & Size',
      render: (a) => (
        <div className="font-mono text-xs text-[#D5DAE6]">
          {a.packaging} · {formatBytes(a.file_size_bytes)}
        </div>
      ),
    },
    {
      key: 'checksum',
      header: 'Checksum',
      render: (a) => (
        <span className="font-mono text-[11px] text-emerald-400 flex items-center gap-1">
          <ShieldCheck className="w-3 h-3" />
          {(a.checksums?.sha256 || a.checksums?.sha1 || '—').slice(0, 16)}
        </span>
      ),
    },
    {
      key: 'created',
      header: 'Published',
      render: (a) => (
        <span className="text-xs text-[#8C96AA]">{formatRelativeTime(a.published_at)}</span>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (a) => (
        <div className="inline-flex items-center gap-1.5">
          <button
            type="button"
            disabled={aiLoading}
            onClick={() => void runNexusAI(a)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#00ADE4]/10 hover:bg-[#00ADE4]/20 text-[11px] text-[#38C6F4] border border-[#00ADE4]/40 cursor-pointer disabled:opacity-40"
          >
            <Sparkles className="w-3 h-3" />
            Troubleshoot
          </button>
          <button
            type="button"
            disabled={!a.primary_asset_id}
            onClick={() => void handleDownload(a)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#181D2B] hover:bg-[#22293C] text-[11px] text-[#38C6F4] border border-[#252B3B] cursor-pointer disabled:opacity-40"
          >
            <Download className="w-3 h-3" />
            Download
          </button>
          <button
            type="button"
            onClick={() => {
              if (a.download_url) {
                navigator.clipboard.writeText(a.download_url);
                addToast({ type: 'success', title: 'Artifact URL Copied' });
              }
            }}
            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#181D2B] hover:bg-[#22293C] text-[11px] text-[#D5DAE6] border border-[#252B3B] cursor-pointer"
          >
            <Copy className="w-3 h-3" />
            URL
          </button>
          {a.nexus_ui_url && (
            <a
              href={a.nexus_ui_url}
              target="_blank"
              rel="noopener noreferrer"
              className="p-1 rounded bg-[#181D2B] hover:bg-[#22293C] text-[#D5DAE6] border border-[#252B3B]"
              title="Open in Nexus"
            >
              <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>
      ),
    },
  ];

  return (
    <Layout
      breadcrumbs={[
        { label: activeProject?.name || 'Project' },
        { label: 'Artifacts & Nexus Registry' },
      ]}
      headerActions={
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={aiLoading}
            onClick={() => void runNexusAI(artifacts[0] || null)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#00ADE4]/15 hover:bg-[#00ADE4]/25 border border-[#00ADE4]/40 text-xs font-semibold text-[#38C6F4] cursor-pointer disabled:opacity-50"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Analyze Nexus with AI</span>
          </button>
          <button
            type="button"
            onClick={() => void loadArtifacts()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#181D2B] hover:bg-[#22293C] border border-[#252B3B] text-xs text-[#D5DAE6] cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {nexusUiUrl && (
            <a
              href={nexusUiUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#00ADE4]/15 hover:bg-[#00ADE4]/25 border border-[#00ADE4]/40 text-xs font-semibold text-[#38C6F4]"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Open in Nexus
            </a>
          )}
        </div>
      }
    >
      <div className="space-y-4">
        <EmbeddedAIAnalysisPanel
          title={
            targetArtifact
              ? `Nexus Artifact Analysis — ${targetArtifact.artifact_name}`
              : 'Nexus Registry AI Troubleshooting'
          }
          loading={aiLoading}
          error={aiError}
          analysis={aiAnalysis}
          contextRefs={{
            pipeline_id: targetArtifact?.pipeline_id,
            branch: targetArtifact?.branch,
            build_number: targetArtifact?.build_number,
            include_nexus: true,
          }}
          onFollowUp={(q) => void runNexusAI(targetArtifact, q)}
          onClose={() => {
            setAiAnalysis(null);
            setAiError(null);
          }}
        />

        <div className="relative w-80">
          <Search className="w-3.5 h-3.5 text-[#6B768C] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter Nexus artifacts, versions, repos..."
            className="w-full pl-8 pr-3 py-1.5 rounded-md bg-[#121620] border border-[#252B3B] focus:border-[#00ADE4] focus:outline-none text-xs text-white"
          />
        </div>

        <DataTable<NexusArtifactItem>
          columns={columns}
          data={filtered}
          rowKey={(a) => a.id}
          emptyTitle={loading ? 'Loading Nexus artifacts...' : 'No published Nexus artifacts'}
          emptyDescription="Run a pipeline with a Nexus publishing stage to capture build-specific artifacts here."
        />
      </div>
    </Layout>
  );
};
