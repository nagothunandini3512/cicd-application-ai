import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { Layout } from '../../components/Layout';
import { SafeMarkdown } from '../../components/ai/SafeMarkdown';
import { aiService } from '../../services/aiService';
import { AIAnalysisRecord, AIContextOptions, BuildTrivyReportItem } from '../../types/ai';

export const AISecurityAnalysisPage: React.FC = () => {
  const [options, setOptions] = useState<AIContextOptions | null>(null);
  const [pipelineId, setPipelineId] = useState('');
  const [branch, setBranch] = useState('main');
  const [buildNumber, setBuildNumber] = useState<number>(1);

  const [trivyReports, setTrivyReports] = useState<BuildTrivyReportItem[]>([]);
  const [loadingReports, setLoadingReports] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [analysis, setAnalysis] = useState<AIAnalysisRecord | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    aiService
      .getContextOptions()
      .then((res) => {
        setOptions(res);
        if (res.pipelines.length > 0) {
          const p = res.pipelines[0];
          setPipelineId(p.id);
          setBranch(p.branches[0] || 'main');
          if (p.builds.length > 0) setBuildNumber(p.builds[0].build_number);
        }
      })
      .catch(() => {});
  }, []);

  const selectedPipeline = options?.pipelines.find((p) => p.id === pipelineId);

  const fetchTrivy = async (pId: string, bNum: number, br: string) => {
    if (!pId || !bNum) return;
    setLoadingReports(true);
    try {
      const res = await aiService.getBuildTrivyReports(pId, bNum, br);
      setTrivyReports(res.reports || []);
    } catch {
      setTrivyReports([]);
    } finally {
      setLoadingReports(false);
    }
  };

  useEffect(() => {
    if (pipelineId && buildNumber) {
      fetchTrivy(pipelineId, buildNumber, branch);
    }
  }, [pipelineId, buildNumber, branch]);

  const handleAnalyzeTrivy = async (cveId?: string) => {
    if (!pipelineId) return;
    setAnalyzing(true);
    setError(null);
    try {
      const res = await aiService.analyzeTrivy({
        pipeline_id: pipelineId,
        branch,
        build_number: buildNumber,
        cve_id: cveId,
      });
      setAnalysis(res.analysis);
    } catch (err: any) {
      setError(err?.message || 'Trivy security analysis failed.');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleAnalyzeSonar = async () => {
    if (!pipelineId) return;
    setAnalyzing(true);
    setError(null);
    try {
      const res = await aiService.analyzeSonarQube({
        pipeline_id: pipelineId,
        branch,
        build_number: buildNumber,
      });
      setAnalysis(res.analysis);
    } catch (err: any) {
      setError(err?.message || 'SonarQube security analysis failed.');
    } finally {
      setAnalyzing(false);
    }
  };

  return (
    <Layout
      breadcrumbs={[
        { label: 'AI Copilot', to: '/ai/chat' },
        { label: 'Security Analysis' },
      ]}
    >
      <div className="space-y-5">
        <div>
          <h1 className="text-lg font-bold text-white flex items-center gap-2">
            <ShieldAlert className="w-5 h-5 text-[#38C6F4]" />
            Security Analysis (Trivy & SonarQube)
          </h1>
          <p className="text-xs text-[#8C96AA] mt-0.5">
            Inspect archived Trivy JSON vulnerability/misconfiguration/redacted-secret reports and SonarQube findings with AI-assisted remediation.
          </p>
        </div>

        {/* Selector */}
        <div className="rounded-xl border border-[#1E2536] bg-[#10141E] p-4 grid grid-cols-1 md:grid-cols-4 gap-3 text-xs items-end">
          <div>
            <label className="block text-[11px] font-semibold text-[#8C96AA] mb-1">Pipeline</label>
            <select
              value={pipelineId}
              onChange={(e) => {
                const p = options?.pipelines.find((x) => x.id === e.target.value);
                setPipelineId(e.target.value);
                if (p) {
                  setBranch(p.branches[0] || 'main');
                  if (p.builds[0]) setBuildNumber(p.builds[0].build_number);
                }
              }}
              className="w-full px-3 py-2 rounded-md bg-[#151A26] border border-[#252D40] text-white"
            >
              <option value="">Select pipeline...</option>
              {(options?.pipelines || []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#8C96AA] mb-1">Branch</label>
            <input
              type="text"
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              className="w-full px-3 py-2 rounded-md bg-[#151A26] border border-[#252D40] text-white font-mono"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#8C96AA] mb-1">Build Number</label>
            <select
              value={buildNumber}
              onChange={(e) => setBuildNumber(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-md bg-[#151A26] border border-[#252D40] text-white"
            >
              {(selectedPipeline?.builds || []).length === 0 ? (
                <option value={1}>#1</option>
              ) : (
                (selectedPipeline?.builds || []).map((b) => (
                  <option key={b.id} value={b.build_number}>
                    #{b.build_number} ({b.branch})
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={analyzing || !pipelineId}
              onClick={() => handleAnalyzeTrivy()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#0278D5] hover:bg-[#008CEB] disabled:opacity-50 text-white font-semibold cursor-pointer"
            >
              {analyzing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
              <span>Analyze Trivy</span>
            </button>
            <button
              type="button"
              disabled={analyzing || !pipelineId}
              onClick={handleAnalyzeSonar}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-[#00ADE4]/40 bg-[#00ADE4]/15 hover:bg-[#00ADE4]/25 disabled:opacity-50 text-[#38C6F4] font-semibold cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Analyze SonarQube</span>
            </button>
          </div>
        </div>

        {error && (
          <div className="p-3 rounded-lg border border-rose-500/40 bg-rose-500/10 text-xs text-rose-200 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Trivy Findings Table */}
        <div className="rounded-xl border border-[#1E2536] bg-[#10141E] overflow-hidden">
          <div className="px-4 py-3 border-b border-[#1E2536] flex items-center justify-between text-xs font-bold text-white">
            <span>Trivy JSON Scan Reports ({trivyReports.length})</span>
            {loadingReports && <Loader2 className="w-3.5 h-3.5 animate-spin text-[#00ADE4]" />}
          </div>

          {trivyReports.length === 0 ? (
            <div className="p-6 text-center text-xs text-[#7B859C]">
              No archived Trivy JSON report found for this build yet. Run a build with Trivy FS or Trivy Image scanning enabled.
            </div>
          ) : (
            <div className="divide-y divide-[#1D2436]">
              {trivyReports.map((rep) => (
                <div key={rep.id} className="p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div>
                      <span className="font-bold text-white uppercase">{rep.scan_type}</span> ·{' '}
                      <span className="font-mono text-[#38C6F4]">{rep.target}</span>
                    </div>
                    <div className="flex items-center gap-3 font-mono text-[11px]">
                      <span className="text-rose-400">CRIT: {rep.summary.critical || 0}</span>
                      <span className="text-amber-300">HIGH: {rep.summary.high || 0}</span>
                      <span className="text-sky-300">MED: {rep.summary.medium || 0}</span>
                      <span className="text-[#8C96AA]">LOW: {rep.summary.low || 0}</span>
                    </div>
                  </div>

                  {rep.vulnerabilities.length > 0 && (
                    <div className="overflow-x-auto rounded-lg border border-[#1E2536]">
                      <table className="w-full text-left text-xs border-collapse">
                        <thead className="bg-[#141926] text-[#8C96AA]">
                          <tr>
                            <th className="px-3 py-2">CVE</th>
                            <th className="px-3 py-2">Severity</th>
                            <th className="px-3 py-2">Package</th>
                            <th className="px-3 py-2">Installed</th>
                            <th className="px-3 py-2">Fixed</th>
                            <th className="px-3 py-2 text-right">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#1C2233]">
                          {rep.vulnerabilities.slice(0, 25).map((v, vIdx) => {
                            const cve = v.cve_id || v.VulnerabilityID || 'UNKNOWN';
                            const sev = v.severity || v.Severity || 'UNKNOWN';
                            return (
                              <tr key={`${cve}-${vIdx}`}>
                                <td className="px-3 py-2 font-mono text-white">{cve}</td>
                                <td className="px-3 py-2">
                                  <span
                                    className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                                      sev === 'CRITICAL'
                                        ? 'bg-rose-500/20 text-rose-300'
                                        : sev === 'HIGH'
                                        ? 'bg-amber-500/20 text-amber-300'
                                        : 'bg-sky-500/20 text-sky-300'
                                    }`}
                                  >
                                    {sev}
                                  </span>
                                </td>
                                <td className="px-3 py-2 font-mono text-[#C8D0E0]">
                                  {v.package || v.PkgName}
                                </td>
                                <td className="px-3 py-2 font-mono text-[#8C96AA]">
                                  {v.installed_version || v.InstalledVersion}
                                </td>
                                <td className="px-3 py-2 font-mono text-emerald-300">
                                  {v.fixed_version || v.FixedVersion || 'No fix published'}
                                </td>
                                <td className="px-3 py-2 text-right">
                                  <button
                                    type="button"
                                    disabled={analyzing}
                                    onClick={() => handleAnalyzeTrivy(cve)}
                                    className="px-2.5 py-1 rounded bg-[#161F31] hover:bg-[#1E2A42] border border-[#2B3957] text-[11px] text-[#38C6F4] cursor-pointer"
                                  >
                                    Explain and Fix with AI
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* AI Output */}
        {analysis && (
          <div className="rounded-xl border border-[#222B3F] bg-[#10141E] p-5 space-y-3">
            <div className="flex items-center justify-between border-b border-[#1E2536] pb-2">
              <span className="text-sm font-bold text-white">
                AI Security Remediation ({analysis.analysis_type.toUpperCase()})
              </span>
              <span className="text-[11px] font-mono text-[#8C96AA]">
                {analysis.model_name} · {analysis.total_tokens} tok ({analysis.usage_source})
              </span>
            </div>
            <SafeMarkdown content={analysis.result?.markdown || analysis.summary} />
          </div>
        )}
      </div>
    </Layout>
  );
};
