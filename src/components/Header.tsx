import React from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Bell, LogOut, Plus, Shield, Sparkles } from 'lucide-react';
import { Breadcrumb, BreadcrumbSegment } from './Breadcrumb';
import { useApp } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { useAI } from '../context/AIContext';

interface HeaderProps {
  breadcrumbs: BreadcrumbSegment[];
  actions?: React.ReactNode;
}

function getUserInitials(name?: string | null): string {
  if (!name) return 'U';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export const Header: React.FC<HeaderProps> = ({ breadcrumbs, actions }) => {
  const { activeProject, setCreateWizardOpen, toasts } = useApp();
  const { user, logout, hasActiveSubscription } = useAuth();
  const { health, drawerOpen, toggleDrawer } = useAI();
  const location = useLocation();
  const navigate = useNavigate();
  const isCD = location.pathname.startsWith('/cd');
  const isAI = location.pathname.startsWith('/ai');

  const displayName = user?.full_name || user?.username || 'Tenant User';
  const initials = getUserInitials(displayName);

  const handleLogout = async () => {
    await logout();
    navigate('/', { replace: true });
  };

  return (
    <header className="h-14 shrink-0 border-b border-[#1F2432] bg-[#10131B] px-6 flex items-center justify-between gap-4">
      <div className="min-w-0 flex-1 flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <Breadcrumb items={breadcrumbs} />
        </div>
      </div>

      <div className="flex items-center gap-3 shrink-0">
        {actions ? (
          actions
        ) : !isCD && !isAI ? (
          <button
            type="button"
            onClick={() => setCreateWizardOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0278D5] hover:bg-[#008CEB] text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Create Pipeline</span>
          </button>
        ) : null}

        {hasActiveSubscription && !isAI && (
          <button
            type="button"
            onClick={toggleDrawer}
            title={health?.detail || 'Toggle AI Copilot Drawer'}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              drawerOpen
                ? 'border-[#00ADE4] bg-[#00ADE4]/15 text-[#38C6F4]'
                : 'border-[#273147] bg-[#151A26] hover:border-[#00ADE4]/50 text-[#E6E9F0]'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                health?.available ? 'bg-emerald-400' : 'bg-amber-400'
              }`}
            />
            <Sparkles className="w-3.5 h-3.5 text-[#38C6F4]" />
            <span>AI Copilot</span>
          </button>
        )}

        {user?.role === 'admin' && (
          <Link
            to="/admin"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[#2A3248] bg-[#161C29] hover:bg-[#1E2638] text-xs font-medium text-[#38C6F4] whitespace-nowrap shrink-0"
          >
            <Shield className="w-3.5 h-3.5" />
            <span className="hidden lg:inline">Admin</span>
          </Link>
        )}

        <div className="h-5 w-px bg-[#232938]" />

        <div className="hidden md:flex items-center gap-1.5 text-xs text-[#8C96AA] whitespace-nowrap shrink-0">
          <span>{user?.organization || activeProject.orgName}</span>
          <span className="text-[#4B5468]">/</span>
          <span className="text-[#D5DAE6] font-medium">{activeProject.name}</span>
        </div>

        <div
          className="relative p-1.5 rounded-md text-[#8C96AA] hover:text-white hover:bg-[#191E2A] transition-colors shrink-0"
          title="Notifications"
        >
          <Bell className="w-4 h-4" />
          {toasts.length > 0 && (
            <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-[#00ADE4]" />
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="w-7 h-7 rounded-full bg-[#1E2638] border border-[#2F3A54] flex items-center justify-center text-[11px] font-semibold text-[#38C6F4]">
            {initials}
          </div>
          <span className="hidden sm:inline text-xs font-medium text-[#C8D0E0] whitespace-nowrap">
            {displayName}
          </span>
          <button
            type="button"
            onClick={handleLogout}
            title="Sign Out"
            className="p-1.5 rounded-md text-[#8C96AA] hover:text-rose-300 hover:bg-[#191E2A] transition-colors cursor-pointer shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </header>
  );
};
