import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Lock } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export const LoginPage: React.FC = () => {
  const { login } = useAuth();
  const navigate = useNavigate();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await login(username.trim(), password);
      if (res.redirect_to === '/workspace') {
        navigate('/pipelines', { replace: true });
      } else {
        navigate(res.redirect_to || '/subscribe', { replace: true });
      }
    } catch (err: any) {
      setError(err?.detail || err?.message || 'Unable to sign in. Verify your credentials and backend connectivity.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0D12] flex flex-col justify-center items-center px-4 py-12">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center space-y-2">
          <Link to="/" className="inline-flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#0278D5] flex items-center justify-center text-white font-bold text-sm">
              DF
            </div>
            <span className="text-lg font-bold text-white tracking-tight">DevForge</span>
          </Link>
          <h1 className="text-2xl font-bold text-white tracking-tight">Sign in to your workspace</h1>
          <p className="text-xs text-[#8C96AA]">
            Access your CI/CD pipelines, GitOps deployments, or subscription setup.
          </p>
        </div>

        <form
          onSubmit={handleSubmit}
          className="rounded-xl border border-[#23293A] bg-[#121620] p-6 space-y-4 shadow-xl"
        >
          {error && (
            <div className="px-3.5 py-2.5 rounded-md bg-rose-950/50 border border-rose-800/60 text-xs text-rose-200">
              {error}
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-[#C8D0E0] mb-1.5">
              Username or Email
            </label>
            <input
              type="text"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="jane.doe or jane@company.com"
              className="w-full px-3 py-2 rounded-md bg-[#0B0D12] border border-[#283044] focus:border-[#00ADE4] focus:outline-none text-xs text-white"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[#C8D0E0] mb-1.5">
              Password
            </label>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••••••"
              className="w-full px-3 py-2 rounded-md bg-[#0B0D12] border border-[#283044] focus:border-[#00ADE4] focus:outline-none text-xs text-white"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-md bg-[#0278D5] hover:bg-[#008CEB] disabled:opacity-60 text-xs font-semibold text-white transition-colors cursor-pointer"
          >
            <Lock className="w-3.5 h-3.5" />
            <span>{submitting ? 'Authenticating...' : 'Sign In'}</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>

          <div className="pt-2 border-t border-[#1E2332] text-center text-xs text-[#8C96AA]">
            Need a dedicated CI/CD workspace?{' '}
            <Link to="/register" className="text-[#38C6F4] hover:underline font-medium">
              Create an account
            </Link>
          </div>
        </form>
      </div>
    </div>
  );
};
