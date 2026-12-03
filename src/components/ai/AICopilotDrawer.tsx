import React from 'react';
import { useNavigate } from 'react-router-dom';
import { Maximize2, Sparkles, Trash2, X } from 'lucide-react';
import { useAI } from '../../context/AIContext';
import { AIChatWorkspace } from './AIChatWorkspace';

export const AICopilotDrawer: React.FC = () => {
  const navigate = useNavigate();
  const { drawerOpen, closeCopilotDrawer, clearPageContext, health } = useAI();

  if (!drawerOpen) return null;

  return (
    <aside className="w-full sm:w-[460px] lg:w-[500px] shrink-0 h-full border-l border-[#232B3E] bg-[#0B0D12] flex flex-col shadow-2xl z-30">
      <div className="h-14 px-4 border-b border-[#1F2432] bg-[#10131B] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-md bg-[#00ADE4]/15 border border-[#00ADE4]/30 flex items-center justify-center shrink-0">
            <Sparkles className="w-4 h-4 text-[#38C6F4]" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-bold text-white truncate">AI Copilot</div>
            <div className="text-[10px] text-[#8C96AA] truncate">
              {health?.available
                ? `Connected · ${health.active_model}`
                : health?.status || 'Checking AI service...'}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={clearPageContext}
            title="Clear attached page context"
            className="p-1.5 rounded-md text-[#8C96AA] hover:text-white hover:bg-[#1A2132] cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              closeCopilotDrawer();
              navigate('/ai/chat');
            }}
            title="Open Fullscreen AI Workspace"
            className="p-1.5 rounded-md text-[#8C96AA] hover:text-white hover:bg-[#1A2132] cursor-pointer"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={closeCopilotDrawer}
            title="Close Copilot Drawer"
            className="p-1.5 rounded-md text-[#8C96AA] hover:text-white hover:bg-[#1A2132] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0">
        <AIChatWorkspace compact />
      </div>
    </aside>
  );
};
