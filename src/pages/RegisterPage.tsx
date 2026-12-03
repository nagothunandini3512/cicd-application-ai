import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, UserPlus } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export const RegisterPage: React.FC = () => {
  const { register } = useAuth();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState('');
  const [organization, setOrganization] = useState('');
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (password !== confirmPassword) {
      setError('Password and Confirm Password do not match.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await register({
        full_name: fullName.trim(),
        organization: organization.trim(),
        email: email.trim(),
        username: username.trim(),
        password,
        confirm_password: confirmPassword,
      });
      navigate(res.redirect_to || '/subscribe', { replace: true });
    } catch (err: any) {
      setError(err?.detail || err?.message || 'Registration failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0D12] flex flex-col justify-center items-center px-4 py-12">
      <div className="w-full max-w-lg space-y-6">
        <div className="text-center space-y-2">
          <Link to="/" className="inline-flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#0278D5] flex items-center justify-center text-white font-bold text-sm">
              DF
            </div>
            <span className="text-lg font-bold text-white tracking-tight">DevForge</span>
          </Link>
          <h1 className="text-2xl font-bold text-white tracking-tight">Create your customer account</h1>
          <p className="text-xs text-[#8C96AA]">
            Register first, then activate your subscription to provision your dedicated CI/CD toolchain.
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

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#C8D0E0] mb-1.5">Full Name</label>
              <input
                type="text"
                required
                minLength={2}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Jordan Taylor"
                className="w-full px-3 py-2 rounded-md bg-[#0B0D12] border border-[#283044] focus:border-[#00ADE4] focus:outline-none text-xs text-white"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#C8D0E0] mb-1.5">Organization / Company</label>
              <input
                type="text"
                required
                minLength={2}
                value={organization}
                onChange={(e) => setOrganization(e.target.value)}
                placeholder="Acme Cloud Systems"
                className="w-full px-3 py-2 rounded-md bg-[#0B0D12] border border-[#283044] focus:border-[#00ADE4] focus:outline-none text-xs text-white"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#C8D0E0] mb-1.5">Work Email</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="jordan@acmecloud.io"
                className="w-full px-3 py-2 rounded-md bg-[#0B0D12] border border-[#283044] focus:border-[#00ADE4] focus:outline-none text-xs text-white"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#C8D0E0] mb-1.5">Username</label>
              <input
                type="text"
                required
                minLength={3}
                pattern="^[a-zA-Z0-9_.-]+$"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="jtaylor"
                className="w-full px-3 py-2 rounded-md bg-[#0B0D12] border border-[#283044] focus:border-[#00ADE4] focus:outline-none text-xs font-mono text-white"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#C8D0E0] mb-1.5">Password (min 8 chars)</label>
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••••••"
                className="w-full px-3 py-2 rounded-md bg-[#0B0D12] border border-[#283044] focus:border-[#00ADE4] focus:outline-none text-xs text-white"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#C8D0E0] mb-1.5">Confirm Password</label>
              <input
                type="password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="••••••••••••"
                className="w-full px-3 py-2 rounded-md bg-[#0B0D12] border border-[#283044] focus:border-[#00ADE4] focus:outline-none text-xs text-white"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-md bg-[#0278D5] hover:bg-[#008CEB] disabled:opacity-60 text-xs font-semibold text-white transition-colors cursor-pointer"
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>{submitting ? 'Creating Account...' : 'Create Account & Continue'}</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>

          <div className="pt-2 border-t border-[#1E2332] text-center text-xs text-[#8C96AA]">
            Already registered?{' '}
            <Link to="/login" className="text-[#38C6F4] hover:underline font-medium">
              Sign in here
            </Link>
          </div>
        </form>
      </div>
    </div>
  );
};
