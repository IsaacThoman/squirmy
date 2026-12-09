// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PropsWithChildren } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '../../test/render';
import { useCustomMixEditor } from './useCustomMixEditor';

const { create } = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('../account/AccountProvider', () => ({ useSignedInApi: () => null }));
vi.mock('../data/library', () => ({ useCustomMixActions: () => ({ create }) }));

function openEditor(onSaved = vi.fn()) {
  const client = new QueryClient();
  const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook(() => useCustomMixEditor({ onSaved, preview: false }), { wrapper }).result;
}

describe('useCustomMixEditor', () => {
  it('starts clean, marks edits, and starts clean again with the chosen template', () => {
    const editor = openEditor();
    expect(editor.current.changed).toBe(false);
    act(() => editor.current.setName('Friday evening'));
    expect(editor.current.changed).toBe(true);
    act(() => editor.current.applyTemplate('trending'));
    expect(editor.current.draft.name).toBe('Trending');
    expect(editor.current.changed).toBe(false);
  });

  it('keeps the draft marked as changed when saving fails', async () => {
    create.mockRejectedValueOnce(new Error('offline'));
    const onSaved = vi.fn();
    const editor = openEditor(onSaved);
    act(() => editor.current.setName('Friday evening'));
    await act(() => editor.current.save());
    expect(editor.current.failure).toBeTruthy();
    expect(editor.current.changed).toBe(true);
    expect(onSaved).not.toHaveBeenCalled();
  });
});
