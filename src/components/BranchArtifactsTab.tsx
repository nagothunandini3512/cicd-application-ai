import React, { useMemo, useState } from 'react';
import { Check, Copy, ExternalLink, Package, Sparkles } from 'lucide-react';
import { ArtifactItem, BranchPublishedArtifact, PipelineExecution } from '../types/cicd';
import { AIAnalysisRecord } from '../types/ai';
import { aiService } from '../services/aiService';
import { EmbeddedAIAnalysisPanel } from './ai/EmbeddedAIAnalysisPanel';
import { formatRelativeTime } from '../utils/formatters';

export interface NexusArtifactItem {
  id: string;
  artifact_name: string;
  group_id: string;
  artifact_id: string;
  version: string;
  resolved_version?: string;
  packaging: string;
  repository: string;
  pipeline_id: string;
  pipeline_name: string;
  branch: string;
  build_number: number;
  file_size_bytes: number;
  checksums?: { sha256?: string; sha1?: string };
  primary_asset_id: string;
  download_url?: string;
  nexus_ui_url?: string;
  published_at: string;
}

interface BranchArtifactsTabProps {
  branchName: string;
  pipelineId: string;
  executions: PipelineExecution[];
  globalArtifacts: ArtifactItem[];
  onNavigateToExecution: (execId: string) => void;
}

export const BranchArtifactsTab: React.FC<BranchArtifactsTabProps> = ({
  branchName,
  pipelineId,
  executions,
  globalArtifacts,
  onNavigateToExecution,
}) => {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiAnalysis, setAiAnalysis] = useState<AIAnalysisRecord | null>(null);
  const [lastTarget, setLastTarget] = useState<BranchPublishedArtifact | null>(null);

  const scopedArtifacts = useMemo<BranchPublishedArtifact[]>(() => {
    const map = new Map<string, BranchPublishedArtifact>();

    for (const exec of executions) {
      if (exec.pipelineId !== pipelineId || exec.branch !== branchName) continue;
      for (const art of exec.publishedArtifacts || []) {
        map.set(art.id, art);
      }
    }

    for (const item of globalArtifacts) {
      if (item.pipelineId && item.pipelineId !== pipelineId) continue;
      if (item.branch && item.branch !== branchName) continue;
      if (!item.pipelineId && !item.branch) continue;
      const key = `${item.name}:${item.version}:${item.executionId}`;
      const exists = Array.from(map.values()).some(
        (existing) => `${existing.name}:${existing.version}:${existing.executionId}` === key
      );
      if (!exists) {
        map.set(item.id, {
          id: item.id,
          name: item.name,
          version: item.version,
          type: item.artifactType || item.registryType,
          repository: item.repository || item.registryType,
          buildNumber: item.buildNumber || 0,
          executionId: item.executionId,
          branch: item.branch || branchName,
          size: item.size,
          digest: item.digest,
          pullCommand: item.pullCommand,
          createdAt: item.createdAt,
        });
      }
    }

    return Array.from(map.values()).sort((a, b) => b.buildNumber - a.buildNumber);
  }, [executions, globalArtifacts, pipelineId, branchName]);

  const handleCopy = (id: string, cmd?: string) => {
    if (!cmd) return;
    navigator.clipboard.writeText(cmd);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const runArtifactAI = async (art?: BranchPublishedArtifact | null, question?: string) => {
    setAiLoading(true);
    setAiError(null);
    if (art) setLastTarget(art);
    try {
      const target = art ?? lastTarget ?? scopedArtifacts[0] ?? null;
      const isContainer =
        target &&
        /docker|harbor|oci|container|image/i.test(`${target.type} ${target.repository}`);
      const res = isContainer
        ? await aiService.analyzeHarbor({
            pipeline_id: pipelineId,
            branch: branchName,
            build_number: target?.buildNumber || undefined,
            repository_path: target?.repository || target?.name,
            image_tag: target?.version,
            question,
          })
        : await aiService.analyzeNexus({
            pipeline_id: pipelineId,
            branch: branchName,
            build_number: target?.buildNumber || undefined,
            repository_name: target?.repository,
            artifact_id: target?.name,
            question,
          });
      setAiAnalysis(res.analysis);
    } catch (err: any) {
      setAiError(err?.detail || err?.message || 'Failed to analyze artifact publishing.');
    } finally {
      setAiLoading(false);
    }
  };

  if (scopedArtifacts.length === 0) {
    return (
      <div className="flex-1 overflow-y-auto p-6 space-y-4">
        <div className="max-w-3xl mx-auto rounded-xl border border-[#232836] bg-[#121620] p-10 text-center space-y-3">
          <div className="w-11 h-11 rounded-lg bg-[#161D2C] border border-[#263147] flex items-center justify-center mx-auto">
            <Package className="w-5 h-5 text-[#38C6F4]" />
          </div>
          <h3 className="text-sm font-semibold text-white">
            No Artifacts Published Yet for Branch "{branchName}"
          </h3>
          <p className="text-xs text-[#8C96AA] max-w-md mx-auto leading-relaxed">
            This branch workspace displays only artifacts published from builds on{' '}
            <span className="font-mono text-[#38C6F4]">{branchName}</span>. Run a build containing
            a Docker Push, Maven Deploy, Gradle Publish, or package upload step to populate this
            table.
          </p>
          <div className="pt-2">
            <button
              type="button"
              onClick={() =>
                void runArtifactAI(
                  null,
                  `Check why no Nexus artifacts or Harbor images have been published yet for branch "${branchName}".`
                )
              }
              disabled={aiLoading}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-[#00ADE4]/40 bg-[#00ADE4]/15 hover:bg-[#00ADE4]/25 text-xs font-semibold text-[#38C6F4] cursor-pointer disabled:opacity-50"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Troubleshoot Publishing with AI</span>
            </button>
          </div>
        </div>
        <div className="max-w-4xl mx-auto">
          <EmbeddedAIAnalysisPanel
            title={`Artifact Publishing Analysis — ${branchName}`}
            loading={aiLoading}
            error={aiError}
            analysis={aiAnalysis}
            contextRefs={{
              pipeline_id: pipelineId,
              branch: branchName,
              include_nexus: true,
              include_harbor: true,
              include_jenkins_logs: true,
            }}
            onFollowUp={(q) => void runArtifactAI(null, q)}
            onClose={() => {
              setAiAnalysis(null);
              setAiError(null);
            }}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="max-w-6xl mx-auto space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-white">
              Published Artifacts — {branchName}
            </h3>
            <p className="text-xs text-[#7B859C] mt-0.5">
              {scopedArtifacts.length} artifact{scopedArtifacts.length === 1 ? '' : 's'} produced by
              builds on branch <span className="font-mono text-[#C8D0E0]">{branchName}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={() => void runArtifactAI(scopedArtifacts[0])}
            disabled={aiLoading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#00ADE4]/40 bg-[#00ADE4]/15 hover:bg-[#00ADE4]/25 text-xs font-semibold text-[#38C6F4] cursor-pointer disabled:opacity-50"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Analyze Artifacts with AI</span>
          </button>
        </div>

        <EmbeddedAIAnalysisPanel
          title={`Artifact & Registry AI Diagnostics — ${branchName}`}
          loading={aiLoading}
          error={aiError}
          analysis={aiAnalysis}
          contextRefs={{
            pipeline_id: pipelineId,
            branch: branchName,
            include_nexus: true,
            include_harbor: true,
            include_trivy: true,
          }}
          onFollowUp={(q) => void runArtifactAI(lastTarget, q)}
          onClose={() => {
            setAiAnalysis(null);
            setAiError(null);
          }}
        />

        <div className="rounded-xl border border-[#232836] bg-[#121620] overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#1E2332] bg-[#151A26] text-[11px] uppercase tracking-wider text-[#7B859C]">
                <th className="px-4 py-3 font-semibold">Artifact</th>
                <th className="px-4 py-3 font-semibold">Version / Tag</th>
                <th className="px-4 py-3 font-semibold">Type</th>
                <th className="px-4 py-3 font-semibold">Repository</th>
                <th className="px-4 py-3 font-semibold">Build</th>
                <th className="px-4 py-3 font-semibold">Size</th>
                <th className="px-4 py-3 font-semibold">Published</th>
                <th className="px-4 py-3 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1A202D] text-xs">
              {scopedArtifacts.map((art) => (
                <tr key={art.id} className="hover:bg-[#161B28] transition-colors">
                  <td className="px-4 py-3">
                    <div className="font-medium text-white">{art.name}</div>
                    {art.digest && (
                      <div className="text-[11px] font-mono text-[#6B768C] mt-0.5 truncate max-w-[220px]">
                        {art.digest}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-[#38C6F4] whitespace-nowrap">
                    {art.version}
                  </td>
                  <td className="px-4 py-3 text-[#C8D0E0] whitespace-nowrap">{art.type}</td>
                  <td className="px-4 py-3 font-mono text-[#9BA5BA] whitespace-nowrap">
                    {art.repository}
                  </td>
                  <td className="px-4 py-3 font-mono text-[#C8D0E0] tabular-nums whitespace-nowrap">
                    {art.buildNumber > 0 ? `#${art.buildNumber}` : '—'}
                  </td>
                  <td className="px-4 py-3 font-mono text-[#9BA5BA] tabular-nums whitespace-nowrap">
                    {art.size || '—'}
                  </td>
                  <td className="px-4 py-3 text-[#8C96AA] whitespace-nowrap">
                    {formatRelativeTime(art.createdAt)}
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void runArtifactAI(art)}
                        disabled={aiLoading}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#00ADE4]/40 bg-[#00ADE4]/10 hover:bg-[#00ADE4]/20 text-[11px] text-[#38C6F4] cursor-pointer disabled:opacity-50"
                      >
                        <Sparkles className="w-3 h-3" />
                        <span>Ask AI</span>
                      </button>
                      {art.pullCommand && (
                        <button
                          type="button"
                          onClick={() => handleCopy(art.id, art.pullCommand)}
                          title={art.pullCommand}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#283044] bg-[#161B26] hover:bg-[#1E2535] text-[11px] text-[#D5DAE6] cursor-pointer"
                        >
                          {copiedId === art.id ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-400" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              <span>Copy Pull</span>
                            </>
                          )}
                        </button>
                      )}
                      {art.executionId && (
                        <button
                          type="button"
                          onClick={() => onNavigateToExecution(art.executionId)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#283044] bg-[#161B26] hover:bg-[#1E2535] text-[11px] text-[#38C6F4] cursor-pointer"
                        >
                          <span>Build</span>
                          <ExternalLink className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
