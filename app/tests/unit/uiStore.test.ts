import { beforeEach, describe, expect, it } from 'vitest';
import { useUIStore } from '@/state/uiStore';

describe('uiStore', () => {
  beforeEach(() => {
    useUIStore.setState(useUIStore.getInitialState(), true);
  });

  it('defaults chrome mode to auto and chat to closed', () => {
    expect(useUIStore.getState().chromeMode).toBe('auto');
    expect(useUIStore.getState().chatState).toBe('closed');
  });

  it('opens and closes panels', () => {
    useUIStore.getState().setOpenPanel('addAgent');
    expect(useUIStore.getState().openPanel).toBe('addAgent');
    useUIStore.getState().setOpenPanel('none');
    expect(useUIStore.getState().openPanel).toBe('none');
  });

  it('tracks active agent', () => {
    useUIStore.getState().setActiveAgent('koa');
    expect(useUIStore.getState().activeAgentId).toBe('koa');
  });
});
