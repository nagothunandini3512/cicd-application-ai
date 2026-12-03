import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Check, LogOut, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../services/apiClient';

interface SubscribeResponse {
  subscription_id: string;
  provisioning_task_id: string;
  status: string;
  namespace: string;
}

export const SubscribePage: React.FC = () => {
  const { user, subscription, logout, refreshSession } = useAuth();
  const navigate = useNavigate();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    refreshSession();
  }, [refreshSession]);

  const idempotencyKey = useMemo(() => {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `sub-${crypto.randomUUID()}`;
    }
    return `sub-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }, []);

  const handleSubscribe = async () => {
    setError('');
    setSubmitting(true);
    try {
      const res = await apiRequest<SubscribeResponse>('/api/subscriptions', {
        method: 'POST',
        body: JSON.stringify({
          plan: 'dedicated-cicd-saas',
          idempotency_key: idempotencyKey,
        }),
      });
      await refreshSession();
      if (res.status === 'ACTIVE') {
        navigate('/pipelines', { replace: true });
      } else if (res.provisioning_task_id) {
        navigate(`/provisioning/${res.provisioning_task_id}`, { replace: true });
      }
    } catch (err: any) {
      if (err?.status === 409) {
        const me = await refreshSession();
        const existing = me?.subscription;
        if (existing?.status === 'ACTIVE') {
          navigate('/pipelines', { replace: true });
          return;
        }
        if (existing?.latest_task_id && existing.status !== 'FAILED') {
          navigate(`/provisioning/${existing.latest_task_id}`, { replace: true });
          return;
        }
      }
      setError(
        err?.detail ||
          err?.message ||
          'Failed to trigger infrastructure provisioning. Ensure the backend API and Celery workers are running.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0D12] text-[#E6ECF5] flex flex-col">
      <header className="h-14 border-b border-[#1E2332] bg-[#10131B] px-6 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-md bg-[#0278D5] flex items-center justify-center text-white font-bold text-xs">
            DF
          </div>
          <span className="text-sm font-bold text-white">DevForge</span>
        </div>
        <div className="flex items-center gap-4 text-xs">
          <span className="text-[#9BA5BA]">
            Signed in as <strong className="text-white">{user?.full_name || user?.username}</strong> ({user?.organization})
          </span>
          <button
            type="button"
            onClick={logout}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#283044] bg-[#141925] hover:bg-[#1C2334] text-[#D5DAE6] cursor-pointer whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-2xl rounded-xl border border-[#242B3E] bg-[#121620] p-8 space-y-6 shadow-2xl">
          <div className="space-y-2">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#38C6F4]">
              Step 2 of 3 · Activate Subscription
            </div>
            <h1 className="text-2xl font-bold text-white tracking-tight">
              Dedicated CI/CD &amp; GitOps Workspace Plan
            </h1>
            <p className="text-xs text-[#8C96AA] leading-relaxed">
              Activating your subscription triggers automated Ansible infrastructure provisioning on the provider infrastructure for <span className="text-white font-medium">{user?.organization}</span>. Zero server IPs or tool credentials are needed from you.
            </p>
          </div>

          {subscription?.status === 'ACTIVE' && (
            <div className="p-4 rounded-lg border border-emerald-700/50 bg-emerald-950/30 flex items-center justify-between gap-4">
              <div className="text-xs text-emerald-200">
                Workspace <span className="font-mono">{subscription.id}</span> is already <strong>ACTIVE</strong>.
              </div>
              <button
                type="button"
                onClick={() => navigate('/pipelines', { replace: true })}
                className="px-3.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer whitespace-nowrap"
              >
                Open Workspace
              </button>
            </div>
          )}

          {subscription?.latest_task_id && subscription.status !== 'ACTIVE' && (
            <div className="p-4 rounded-lg border border-amber-700/50 bg-amber-950/30 flex items-center justify-between gap-4">
              <div className="text-xs text-amber-200">
                Existing subscription <span className="font-mono">{subscription.id}</span> is currently{' '}
                <strong>{subscription.status}</strong>.
              </div>
              <button
                type="button"
                onClick={() => navigate(`/provisioning/${subscription.latest_task_id}`)}
                className="px-3.5 py-1.5 rounded bg-amber-600 hover:bg-amber-500 text-xs font-semibold text-white cursor-pointer whitespace-nowrap"
              >
                View Provisioning
              </button>
            </div>
          )}

          {error && (
            <div className="px-4 py-3 rounded-md bg-rose-950/50 border border-rose-800/60 text-xs text-rose-200">
              {error}
            </div>
          )}

          <div className="rounded-lg border border-[#212839] bg-[#0D1018] p-5 space-y-3">
            <div className="text-xs font-semibold text-white">Included Dedicated Services</div>
            <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs text-[#C8D0E0]">
              {[
                'Dedicated Jenkins Controller & Plugins',
                'Dedicated Argo CD GitOps Instance',
                'Isolated Kubernetes Namespace / Host',
                'SonarQube Code Quality & Security Gates',
                'Nexus Artifact Repository Integration',
                'Automated GitHub Webhooks & PR Onboarding',
              ].map((item) => (
                <li key={item} className="flex items-center gap-2">
                  <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-2 border-t border-[#1E2332]">
            <div className="flex items-center gap-2 text-xs text-[#8C96AA]">
              <ShieldCheck className="w-4 h-4 text-[#38C6F4] shrink-0" />
              <span>Real Ansible playbook provisioning &amp; live connectivity checks</span>
            </div>
            <button
              type="button"
              disabled={submitting}
              onClick={handleSubscribe}
              className="inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-md bg-[#0278D5] hover:bg-[#008CEB] disabled:opacity-60 text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <span>{submitting ? 'Provisioning Requesting...' : 'Subscribe & Provision Workspace'}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </main>
    </div>
  );
};
