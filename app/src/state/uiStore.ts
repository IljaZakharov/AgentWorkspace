import { create } from 'zustand';
import { defaultBackground } from '@/data/mockState';
import type { BackgroundDescriptor, ChromeMode, OpenPanel } from '@/types/domain';

export type ChatState = 'closed' | 'open' | 'full';

type UIStore = {
  chromeMode: ChromeMode;
  setChromeMode: (mode: ChromeMode) => void;
  background: BackgroundDescriptor;
  setBackground: (background: BackgroundDescriptor) => void;
  chatState: ChatState;
  setChatState: (state: ChatState) => void;
  activeAgentId: string | null;
  setActiveAgent: (id: string | null) => void;
  openPanel: OpenPanel;
  setOpenPanel: (panel: OpenPanel) => void;
  fullscreenAgentId: string | null;
  setFullscreenAgent: (id: string | null) => void;
  openPdfId: string | null;
  setOpenPdf: (id: string | null) => void;
};

export const useUIStore = create<UIStore>((set) => ({
  chromeMode: 'auto',
  setChromeMode: (chromeMode) => set({ chromeMode }),
  background: defaultBackground,
  setBackground: (background) => set({ background }),
  chatState: 'closed',
  setChatState: (chatState) => set({ chatState }),
  activeAgentId: 'koa',
  setActiveAgent: (activeAgentId) => set({ activeAgentId }),
  openPanel: 'none',
  setOpenPanel: (openPanel) => set({ openPanel }),
  fullscreenAgentId: null,
  setFullscreenAgent: (fullscreenAgentId) => set({ fullscreenAgentId }),
  openPdfId: null,
  setOpenPdf: (openPdfId) => set({ openPdfId }),
}));
