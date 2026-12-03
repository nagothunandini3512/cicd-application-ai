import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { aiService } from '../services/aiService';
import { AIContextRefs, AIConversationItem, AIHealthStatus } from '../types/ai';
import { useAuth } from './AuthContext';

interface AIContextValue {
  health: AIHealthStatus | null;
  healthLoading: boolean;
  refreshHealth: (force?: boolean) => Promise<void>;

  drawerOpen: boolean;
  setDrawerOpen: (open: boolean) => void;
  toggleDrawer: () => void;
  openCopilotDrawer: (opts?: {
    context?: AIContextRefs;
    prompt?: string;
    mode?: string;
    autoSend?: boolean;
  }) => void;
  closeCopilotDrawer: () => void;

  pageContext: AIContextRefs;
  setPageContext: (ctx: AIContextRefs) => void;
  mergePageContext: (patch: Partial<AIContextRefs>) => void;
  clearPageContext: () => void;

  drawerSeed: { prompt?: string; mode?: string; autoSend?: boolean; nonce: number } | null;
  consumeDrawerSeed: () => void;

  activeConversationId: string | null;
  setActiveConversationId: (id: string | null) => void;
  conversations: AIConversationItem[];
  conversationsLoading: boolean;
  refreshConversations: (search?: string) => Promise<void>;
}

const AIContext = createContext<AIContextValue | null>(null);

export const AIProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated, hasActiveSubscription } = useAuth();
  const [health, setHealth] = useState<AIHealthStatus | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [pageContext, setPageContextState] = useState<AIContextRefs>({});
  const [drawerSeed, setDrawerSeed] = useState<{
    prompt?: string;
    mode?: string;
    autoSend?: boolean;
    nonce: number;
  } | null>(null);

  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [conversations, setConversations] = useState<AIConversationItem[]>([]);
  const [conversationsLoading, setConversationsLoading] = useState(false);

  const refreshHealth = useCallback(
    async (force = false) => {
      if (!isAuthenticated) {
        setHealth(null);
        return;
      }
      setHealthLoading(true);
      try {
        const res = await aiService.getHealth(force);
        setHealth(res);
      } catch (err: any) {
        setHealth({
          enabled: true,
          available: false,
          status: 'AI Temporarily Unavailable',
          configured_model: 'Qwen2.5-Coder-7B-Instruct',
          active_model: null,
          served_models: [],
          latency_ms: 0,
          queue_depth: 0,
          max_concurrent_requests: 1,
          detail: err?.message || 'Unable to verify vLLM health.',
        });
      } finally {
        setHealthLoading(false);
      }
    },
    [isAuthenticated]
  );

  const refreshConversations = useCallback(
    async (search = '') => {
      if (!hasActiveSubscription) {
        setConversations([]);
        return;
      }
      setConversationsLoading(true);
      try {
        const res = await aiService.listConversations(search);
        setConversations(res.conversations || []);
      } catch {
        // leave existing list intact
      } finally {
        setConversationsLoading(false);
      }
    },
    [hasActiveSubscription]
  );

  useEffect(() => {
    if (!isAuthenticated) {
      setHealth(null);
      setConversations([]);
      setDrawerOpen(false);
      return;
    }
    refreshHealth(false);
    if (hasActiveSubscription) {
      refreshConversations();
    }
  }, [hasActiveSubscription, isAuthenticated, refreshConversations, refreshHealth]);

  const setPageContext = useCallback((ctx: AIContextRefs) => {
    setPageContextState(ctx);
  }, []);

  const mergePageContext = useCallback((patch: Partial<AIContextRefs>) => {
    setPageContextState((prev) => ({ ...prev, ...patch }));
  }, []);

  const clearPageContext = useCallback(() => {
    setPageContextState({});
  }, []);

  const toggleDrawer = useCallback(() => {
    setDrawerOpen((prev) => !prev);
  }, []);

  const openCopilotDrawer = useCallback(
    (opts?: { context?: AIContextRefs; prompt?: string; mode?: string; autoSend?: boolean }) => {
      if (opts?.context) {
        setPageContextState((prev) => ({ ...prev, ...opts.context }));
      }
      if (opts?.prompt || opts?.mode) {
        setDrawerSeed({
          prompt: opts.prompt,
          mode: opts.mode,
          autoSend: opts.autoSend,
          nonce: Date.now(),
        });
      }
      setDrawerOpen(true);
    },
    []
  );

  const closeCopilotDrawer = useCallback(() => {
    setDrawerOpen(false);
  }, []);

  const consumeDrawerSeed = useCallback(() => {
    setDrawerSeed(null);
  }, []);

  return (
    <AIContext.Provider
      value={{
        health,
        healthLoading,
        refreshHealth,
        drawerOpen,
        setDrawerOpen,
        toggleDrawer,
        openCopilotDrawer,
        closeCopilotDrawer,
        pageContext,
        setPageContext,
        mergePageContext,
        clearPageContext,
        drawerSeed,
        consumeDrawerSeed,
        activeConversationId,
        setActiveConversationId,
        conversations,
        conversationsLoading,
        refreshConversations,
      }}
    >
      {children}
    </AIContext.Provider>
  );
};

export function useAI(): AIContextValue {
  const ctx = useContext(AIContext);
  if (!ctx) {
    throw new Error('useAI must be used within an AIProvider');
  }
  return ctx;
}
