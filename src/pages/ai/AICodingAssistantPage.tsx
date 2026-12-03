import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Code2,
  FileCode2,
  FolderGit2,
  GitBranch,
  GitPullRequest,
  Loader2,
  RefreshCw,
  Send,
  Sparkles,
} from 'lucide-react';
import { Layout } from '../../components/Layout';
import { SafeMarkdown } from '../../components/ai/SafeMarkdown';
import { DiffPatchViewer } from '../../components/ai/DiffPatchViewer';
import { aiService } from '../../services/aiService';
import { useApp } from '../../context/AppContext';
import { AICodePatchProposal, AIContextOptions } from '../../types/ai';

const QUICK_TASKS: Array<{ label: string; taskType: string; prompt: string }> = [
  {
    label: 'Explain Selected Files',
    taskType: 'explain_code',
    prompt: 'Explain the architecture, entrypoints, dependencies, and runtime behavior of the selected files.',
  },
  {
    label: 'Find Bugs & Edge Cases',
    taskType: 'debug_code',
    prompt: 'Inspect the selected files for potential bugs, race conditions, null/error handling flaws, and edge cases.',
  },
  {
    label: 'Generate Production Dockerfile',
    taskType: 'dockerfile',
    prompt: 'Generate a multi-stage, non-root, cache-optimized Dockerfile tailored to this repository.',
  },
  {
    label: 'Upgrade Java 11 → Java 21',
    taskType: 'code_patch',
    prompt: 'Upgrade this Java/Maven or Gradle project safely from Java 11 to Java 21 with minimal compatible changes.',
  },
  {
    label: 'Add Missing Unit Tests',
    taskType: 'unit_tests',
    prompt: 'Generate focused unit tests covering core business logic and error paths for the selected files.',
  },
  {
    label: 'Fix pom.xml / package.json',
    taskType: 'fix_build_config',
    prompt: 'Inspect the build manifest and identify dependency, plugin, or publishing configuration issues.',
  },
  {
    label: 'Generate K8s / Helm Manifests',
    taskType: 'kubernetes',
    prompt: 'Generate production Kubernetes Deployment, Service, HPA, and Ingress YAML with probes and resource limits.',
  },
  {
    label: 'Generate Terraform / Ansible',
    taskType: 'terraform',
    prompt: 'Generate modular Terraform HCL (variables, main, outputs) or Ansible playbook tailored to this service.',
  },
];

export const AICodingAssistantPage: React.FC = () => {
  const { addToast } = useApp();
  const [options, setOptions] = useState<AIContextOptions | null>(null);
  const [selectedRepoUrl, setSelectedRepoUrl] = useState('');
  const [githubConnId, setGithubConnId] = useState<string | null>(null);
  const [branch, setBranch] = useState('main');
  const [commitSha, setCommitSha] = useState('');

  const [treeLoading, setTreeLoading] = useState(false);
  const [files, setFiles] = useState<string[]>([]);
  const [commits, setCommits] = useState<Array<{ sha: string; short_sha: string; message: string }>>([]);
  const [selectedFiles, setSelectedFiles] = useState<string[]>([]);
  const [inspectedFile, setInspectedFile] = useState<{ path: string; content: string } | null>(null);

  const [instruction, setInstruction] = useState('');
  const [running, setRunning] = useState(false);
  const [proposing, setProposing] = useState(false);
  const [answer, setAnswer] = useState<string | null>(null);
  const [proposal, setProposal] = useState<AICodePatchProposal | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    aiService
      .getContextOptions()
      .then((res) => {
        setOptions(res);
        if (res.repositories.length > 0) {
          const first = res.repositories[0];
          const url = first.html_url || first.clone_url || '';
          setSelectedRepoUrl(url);
          setGithubConnId(first.github_connection_id || null);
          setBranch(first.default_branch || 'main');
        }
      })
      .catch(() => {});
  }, []);

  const loadRepoTreeAndCommits = async (repoUrl: string, refBranch: string, connId: string | null) => {
    if (!repoUrl) return;
    setTreeLoading(true);
    setError(null);
    try {
      const [treeRes, commitRes] = await Promise.all([
        aiService.getGitTree({
          repository_url: repoUrl,
          ref: refBranch || 'main',
          github_connection_id: connId,
        }),
        aiService.getGitCommits({
          repository_url: repoUrl,
          branch: refBranch || 'main',
          github_connection_id: connId,
        }),
      ]);
      setFiles((treeRes.tree || []).filter((t) => t.type === 'blob').map((t) => t.path));
      setCommits(commitRes.commits || []);
    } catch (err: any) {
      setFiles([]);
      setError(err?.message || 'Unable to load repository tree.');
    } finally {
      setTreeLoading(false);
    }
  };

  useEffect(() => {
    if (selectedRepoUrl) {
      loadRepoTreeAndCommits(selectedRepoUrl, branch, githubConnId);
    }
  }, [selectedRepoUrl, branch, githubConnId]);

  const toggleFileSelection = async (fp: string) => {
    const exists = selectedFiles.includes(fp);
    const next = exists ? selectedFiles.filter((x) => x !== fp) : [...selectedFiles, fp].slice(0, 6);
    setSelectedFiles(next);
    if (!exists && selectedRepoUrl) {
      try {
        const res = await aiService.getGitFile({
          repository_url: selectedRepoUrl,
          file_path: fp,
          ref: commitSha || branch || 'main',
          github_connection_id: githubConnId,
        });
        setInspectedFile({ path: res.path, content: res.content });
      } catch {
        // ignore preview fetch error
      }
    }
  };

  const handleAskAssistant = async (overridePrompt?: string, taskType = 'general_coding') => {
    const q = (overridePrompt ?? instruction).trim();
    if (!q) return;
    setRunning(true);
    setError(null);
    try {
      const res = await aiService.generateCode({
        prompt: q,
        task_type: taskType,
        context_refs: {
          repository_url: selectedRepoUrl || undefined,
          github_connection_id: githubConnId,
          branch: branch || 'main',
          commit_id: commitSha || undefined,
          selected_files: selectedFiles,
          include_git: Boolean(selectedRepoUrl),
        },
      });
      setAnswer(res.content);
    } catch (err: any) {
      setError(err?.message || 'Code assistant request failed.');
    } finally {
      setRunning(false);
    }
  };

  const handleProposePatch = async () => {
    if (!selectedRepoUrl) {
      setError('Select a GitHub repository first.');
      return;
    }
    if (selectedFiles.length === 0) {
      setError('Select at least one repository file in the left explorer before proposing a patch.');
      return;
    }
    if (!instruction.trim()) {
      setError('Describe the code change or fix you want to propose.');
      return;
    }
    setProposing(true);
    setError(null);
    setProposal(null);
    try {
      const res = await aiService.proposeCodePatch({
        repository_url: selectedRepoUrl,
        branch: branch || 'main',
        commit_id: commitSha || undefined,
        github_connection_id: githubConnId,
        selected_files: selectedFiles,
        instruction: instruction.trim(),
      });
      setProposal(res);
    } catch (err: any) {
      setError(err?.message || 'Unable to generate code patch.');
    } finally {
      setProposing(false);
    }
  };

  return (
    <Layout
      breadcrumbs={[{ label: 'AI Copilot', to: '/ai/chat' }, { label: 'Coding Assistant' }]}
    >
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-bold text-white flex items-center gap-2">
              <Code2 className="w-5 h-5 text-[#38C6F4]" />
              Repository-Aware Coding Assistant
            </h1>
            <p className="text-xs text-[#8C96AA] mt-0.5">
              Inspect connected GitHub files & commits, generate IaC/app code, and propose reviewed Pull Request patches.
            </p>
          </div>
        </div>

        {/* Repository & Branch Toolbar */}
        <div className="rounded-xl border border-[#1E2536] bg-[#10141E] p-4 grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
          <div className="md:col-span-2">
            <label className="block text-[11px] font-semibold text-[#8C96AA] mb-1">
              Connected Repository
            </label>
            <select
              value={selectedRepoUrl}
              onChange={(e) => {
                const url = e.target.value;
                const match = options?.repositories.find((r) => (r.html_url || r.clone_url) === url);
                setSelectedRepoUrl(url);
                setGithubConnId(match?.github_connection_id || null);
                setBranch(match?.default_branch || 'main');
                setSelectedFiles([]);
                setCommitSha('');
              }}
              className="w-full px-3 py-2 rounded-md bg-[#151A26] border border-[#252D40] text-white"
            >
              <option value="">Select repository...</option>
              {(options?.repositories || []).map((r) => {
                const url = r.html_url || r.clone_url || '';
                return (
                  <option key={url || r.full_name} value={url}>
                    {r.full_name}
                  </option>
                );
              })}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#8C96AA] mb-1">Branch</label>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                className="w-full px-3 py-2 rounded-md bg-[#151A26] border border-[#252D40] text-white font-mono"
              />
              <button
                type="button"
                onClick={() => loadRepoTreeAndCommits(selectedRepoUrl, branch, githubConnId)}
                className="px-2.5 rounded-md border border-[#252D40] bg-[#161D2B] text-[#8C96AA] hover:text-white cursor-pointer"
                title="Refresh files"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${treeLoading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#8C96AA] mb-1">
              Commit Pin (Optional)
            </label>
            <select
              value={commitSha}
              onChange={(e) => setCommitSha(e.target.value)}
              className="w-full px-3 py-2 rounded-md bg-[#151A26] border border-[#252D40] text-white font-mono"
            >
              <option value="">Branch HEAD</option>
              {commits.map((c) => (
                <option key={c.sha} value={c.sha}>
                  {c.short_sha} · {c.message.slice(0, 26)}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Main Split Workspace */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left: File Explorer */}
          <div className="lg:col-span-4 rounded-xl border border-[#1E2536] bg-[#10141E] flex flex-col max-h-[640px]">
            <div className="px-4 py-3 border-b border-[#1E2536] flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-bold text-white">
                <FolderGit2 className="w-4 h-4 text-[#38C6F4]" />
                <span>Repository Files ({selectedFiles.length}/6)</span>
              </div>
              {selectedFiles.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedFiles([])}
                  className="text-[11px] text-[#8C96AA] hover:text-white cursor-pointer"
                >
                  Clear
                </button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-0.5 text-xs">
              {treeLoading ? (
                <div className="py-10 flex items-center justify-center gap-2 text-[#8C96AA]">
                  <Loader2 className="w-4 h-4 animate-spin text-[#00ADE4]" />
                  <span>Loading file tree...</span>
                </div>
              ) : files.length === 0 ? (
                <div className="py-10 px-4 text-center text-[#7B859C]">
                  Connect a GitHub account and select a repository to browse source files.
                </div>
              ) : (
                files.map((fp) => {
                  const checked = selectedFiles.includes(fp);
                  return (
                    <button
                      key={fp}
                      type="button"
                      onClick={() => toggleFileSelection(fp)}
                      className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-left font-mono text-[11px] cursor-pointer transition-colors ${
                        checked
                          ? 'bg-[#00ADE4]/15 text-[#38C6F4] border border-[#00ADE4]/40'
                          : 'text-[#B4BED2] hover:bg-[#171D2C] border border-transparent'
                      }`}
                    >
                      <Check className={`w-3.5 h-3.5 shrink-0 ${checked ? 'opacity-100' : 'opacity-0'}`} />
                      <span className="truncate">{fp}</span>
                    </button>
                  );
                })
              )}
            </div>

            {inspectedFile && (
              <div className="border-t border-[#1E2536] p-3 bg-[#0C1018]">
                <div className="text-[11px] font-mono font-semibold text-[#38C6F4] truncate mb-1.5">
                  Preview: {inspectedFile.path}
                </div>
                <pre className="max-h-36 overflow-auto text-[10.5px] font-mono text-[#9BA5BA] whitespace-pre">
                  {inspectedFile.content.slice(0, 2000)}
                </pre>
              </div>
            )}
          </div>

          {/* Right: Prompt, Quick Actions, Output & Diff Viewer */}
          <div className="lg:col-span-8 space-y-4">
            {/* Quick Task Chips */}
            <div className="rounded-xl border border-[#1E2536] bg-[#10141E] p-3">
              <div className="text-[11px] font-semibold text-[#8C96AA] mb-2">
                Quick DevOps & Code Actions
              </div>
              <div className="flex flex-wrap gap-1.5">
                {QUICK_TASKS.map((qt) => (
                  <button
                    key={qt.label}
                    type="button"
                    onClick={() => {
                      setInstruction(qt.prompt);
                      handleAskAssistant(qt.prompt, qt.taskType);
                    }}
                    className="px-2.5 py-1 rounded-md border border-[#252D40] bg-[#151B28] hover:border-[#00ADE4]/50 hover:text-white text-[11px] text-[#C8D0E0] cursor-pointer"
                  >
                    {qt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Instruction Box */}
            <div className="rounded-xl border border-[#1E2536] bg-[#10141E] p-4 space-y-3">
              <textarea
                rows={4}
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                placeholder="Ask Qwen to explain code, upgrade Java 11→21, generate Dockerfile/K8s/Terraform, or describe a concrete code patch to review and open as a Pull Request..."
                className="w-full rounded-lg border border-[#252D40] bg-[#0B0E15] p-3 text-xs text-white placeholder-[#6E7A94] focus:outline-none focus:border-[#00ADE4]"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11px] text-[#8C96AA] flex items-center gap-1.5">
                  <GitBranch className="w-3.5 h-3.5 text-[#38C6F4]" />
                  <span>
                    {selectedFiles.length > 0
                      ? `${selectedFiles.length} file(s) attached`
                      : 'Tip: Select files on the left to attach exact source lines'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={running || proposing || !instruction.trim()}
                    onClick={() => handleAskAssistant()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0278D5] hover:bg-[#008CEB] disabled:opacity-40 text-white text-xs font-semibold cursor-pointer"
                  >
                    {running ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Send className="w-3.5 h-3.5" />
                    )}
                    <span>Generate / Explain</span>
                  </button>
                  <button
                    type="button"
                    disabled={proposing || running || !selectedRepoUrl || selectedFiles.length === 0 || !instruction.trim()}
                    onClick={handleProposePatch}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-40 text-emerald-200 text-xs font-semibold cursor-pointer"
                  >
                    {proposing ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <GitPullRequest className="w-3.5 h-3.5" />
                    )}
                    <span>Propose Patch & PR</span>
                  </button>
                </div>
              </div>
            </div>

            {error && (
              <div className="p-3 rounded-lg border border-rose-500/40 bg-rose-500/10 text-xs text-rose-200 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {/* Diff Patch Viewer */}
            {proposal && (
              <DiffPatchViewer
                proposal={proposal}
                githubConnectionId={githubConnId}
                onDiscard={() => setProposal(null)}
                onPullRequestCreated={(res) => {
                  addToast({
                    type: 'success',
                    title: 'Pull Request Created',
                    description: `${res.pr_branch} -> ${res.base_branch}`,
                  });
                }}
              />
            )}

            {/* AI Markdown Answer */}
            {answer && (
              <div className="rounded-xl border border-[#1E2536] bg-[#10141E] p-5 space-y-3">
                <div className="flex items-center gap-2 text-xs font-bold text-white border-b border-[#1E2536] pb-2">
                  <Sparkles className="w-4 h-4 text-[#38C6F4]" />
                  <span>AI Assistant Response</span>
                </div>
                <SafeMarkdown content={answer} />
              </div>
            )}
          </div>
        </div>
      </div>
    </Layout>
  );
};
