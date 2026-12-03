import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Loader2,
  LogOut,
  RotateCcw,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest, streamSseEvents } from '../services/apiClient';

interface ProvisioningStep {
  key: string;
  label: string;
  status: 'Pending' | 'Running' | 'Completed' | 'Failed' | string;
  started_at?: string | null;
  completed_at?: string | null;
  message?: string | null;
}

interface ProvisioningTaskData {
  id: string;
  subscription_id: string;
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | string;
  current_step: string;
  steps: ProvisioningStep[];
  sanitized_logs: string;
  sanitized_error?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
}

export const ProvisioningProgressPage: React.FC = () => {
  const { taskId } = useParams<{ taskId: string }>();
  const navigate = useNavigate();
  const { user, logout, refreshSession } = useAuth();

  const [task, setTask] = useState<ProvisioningTaskData | null>(null);
  const [error, setError] = useState('');
  const [logsExpanded, setLogsExpanded] = useState(true);
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    if (!taskId) return;
    let active = true;

    apiRequest<ProvisioningTaskData>(`/api/provisioning/${taskId}`)
      .then((snap) => {
        if (active) setTask(snap);
      })
      .catch((err: any) => {
        if (active) setError(err?.detail || err?.message || 'Unable to load provisioning status.');
      });

    const stopSse = streamSseEvents(
      `/api/provisioning/${taskId}/events`,
      (ev) => {
        if (!active) return;
        if (ev?.type === 'snapshot' && ev?.task) {
          setTask(ev.task);
          if (ev.task.status === 'COMPLETED') {
            refreshSession();
          }
        }
      },
      (sseErr) => {
        if (active) setError(sseErr.message);
      }
    );

    return () => {
      active = false;
      stopSse();
    };
  }, [taskId, refreshSession]);

  const handleRetry = async () => {
    if (!taskId) return;
    setRetrying(true);
    setError('');
    try {
      const next = await apiRequest<ProvisioningTaskData>(`/api/provisioning/${taskId}/retry`, {
        method: 'POST',
      });
      setTask(next);
      navigate(`/provisioning/${next.id}`, { replace: true });
    } catch (err: any) {
      setError(err?.detail || err?.message || 'Retry failed.');
    } finally {
      setRetrying(false);
    }
  };

  const handleOpenWorkspace = async () => {
    await refreshSession();
    navigate('/pipelines', { replace: true });
  };

  const completedCount = (task?.steps || []).filter((s) => s.status === 'Completed').length;
  const totalCount = (task?.steps || []).length || 12;

  return (
    <div className="min-h-screen bg-[#0B0D12] text-[#E6ECF5] flex flex-col">
      <header className="h-14 border-b border-[#1E2332] bg-[#10131B] px-6 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-md bg-[#0278D5] flex items-center justify-center text-white font-bold text-xs">
            DF
          </div>
          <span className="text-sm font-bold text-white">DevForge Provisioning</span>
        </div>
        <div className="flex items-center gap-4 text-xs">
          <span className="text-[#9BA5BA]">{user?.username}</span>
          <button
            type="button"
            onClick={logout}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#283044] bg-[#141925] hover:bg-[#1C2334] text-[#D5DAE6] cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-4xl w-full mx-auto px-6 py-10 space-y-6">
        <div className="rounded-xl border border-[#23293A] bg-[#121620] p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <p className="text-xs uppercase tracking-wider font-semibold text-[#38C6F4]">
                Dedicated Workspace Provisioning
              </p>
              <h1 className="text-xl font-bold text-white mt-1">
                {task?.status === 'COMPLETED'
                  ? 'Your CI/CD Environment Is Ready'
                  : task?.status === 'FAILED'
                  ? 'Provisioning Encountered an Error'
                  : 'Provisioning Dedicated CI/CD Toolchain...'}
              </h1>
              <p className="text-xs text-[#8C96AA] mt-0.5 font-mono">
                Task {taskId} · Step {completedCount}/{totalCount} completed
              </p>
            </div>

            <div className="flex items-center gap-3">
              {task?.status === 'FAILED' && (
                <button
                  type="button"
                  onClick={handleRetry}
                  disabled={retrying}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-amber-600 hover:bg-amber-500 text-xs font-semibold text-white cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{retrying ? 'Retrying...' : 'Retry Provisioning'}</span>
                </button>
              )}
              {task?.status === 'COMPLETED' && (
                <button
                  type="button"
                  onClick={handleOpenWorkspace}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer"
                >
                  <span>Open Workspace</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {(error || task?.sanitized_error) && (
            <div className="p-3.5 rounded-md bg-rose-950/50 border border-rose-800/60 text-xs text-rose-200 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <div className="whitespace-pre-wrap">{task?.sanitized_error || error}</div>
            </div>
          )}

          {/* Progress Bar */}
          <div className="h-2 rounded-full bg-[#1C2232] overflow-hidden">
            <div
              className={`h-full transition-all duration-300 ${
                task?.status === 'FAILED'
                  ? 'bg-rose-500'
                  : task?.status === 'COMPLETED'
                  ? 'bg-emerald-500'
                  : 'bg-[#00ADE4]'
              }`}
              style={{ width: `${Math.round((completedCount / totalCount) * 100)}%` }}
            />
          </div>

          {/* Step Checklist */}
          <div className="divide-y divide-[#1C2232] border border-[#1E2434] rounded-lg overflow-hidden bg-[#0D1018]">
            {(task?.steps || []).map((st) => (
              <div key={st.key} className="px-4 py-3 flex items-center justify-between gap-4 text-xs">
                <div className="flex items-center gap-3 min-w-0">
                  {st.status === 'Completed' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  ) : st.status === 'Running' ? (
                    <Loader2 className="w-4 h-4 text-[#38C6F4] animate-spin shrink-0" />
                  ) : st.status === 'Failed' ? (
                    <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                  ) : (
                    <Clock className="w-4 h-4 text-[#4B556B] shrink-0" />
                  )}
                  <div className="min-w-0">
                    <div className="font-medium text-white truncate">{st.label}</div>
                    {st.message && (
                      <div className="text-[11px] text-[#8C96AA] truncate">{st.message}</div>
                    )}
                  </div>
                </div>
                <span
                  className={`font-mono text-[11px] shrink-0 ${
                    st.status === 'Completed'
                      ? 'text-emerald-400'
                      : st.status === 'Running'
                      ? 'text-[#38C6F4]'
                      : st.status === 'Failed'
                      ? 'text-rose-400'
                      : 'text-[#6B768C]'
                  }`}
                >
                  {st.status}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Expandable Sanitized Ansible Logs */}
        <div className="rounded-xl border border-[#23293A] bg-[#121620] overflow-hidden">
          <button
            type="button"
            onClick={() => setLogsExpanded((v) => !v)}
            className="w-full px-5 py-3.5 border-b border-[#1E2434] flex items-center justify-between text-xs font-semibold text-white hover:bg-[#171C28] cursor-pointer"
          >
            <span>Sanitized Ansible Provisioning Logs</span>
            {logsExpanded ? (
              <ChevronDown className="w-4 h-4 text-[#8C96AA]" />
            ) : (
              <ChevronRight className="w-4 h-4 text-[#8C96AA]" />
            )}
          </button>
          {logsExpanded && (
            <pre className="p-4 bg-[#090B10] text-[11px] font-mono text-[#B7C0D4] overflow-x-auto max-h-80 leading-relaxed whitespace-pre-wrap">
              {task?.sanitized_logs || 'Waiting for Ansible output...'}
            </pre>
          )}
        </div>
      </main>
    </div>
  );
};
