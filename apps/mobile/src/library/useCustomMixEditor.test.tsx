// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type PropsWithChildren } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen } from '../../test/render';
import { useCustomMixEditor } from './useCustomMixEditor';

const { create } = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('../account/AccountProvider', () => ({ useSignedInApi: () => null }));
vi.mock('../data/library', () => ({ useCustomMixActions: () => ({ create }) }));

function Queries({ children }: PropsWithChildren) {
  const [client] = useState(() => new QueryClient());
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function openEditor(onSaved = vi.fn()) {
  return renderHook(() => useCustomMixEditor({ onSaved, preview: false }), { wrapper: Queries }).result;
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

  it('commits the clean draft before notifying the caller that can close the editor', async () => {
    const saved = { id: 'mix', name: 'Friday evening' };
    create.mockResolvedValueOnce(saved);
    const onSaved = vi.fn(() => screen.getByRole('status').textContent);
    function Editor() {
      const editor = useCustomMixEditor({ onSaved, preview: false });
      return <>
        <output>{editor.changed ? 'Unsaved' : 'Saved'}</output>
        <button onClick={() => editor.setName(saved.name)}>Rename</button>
        <button onClick={() => void editor.save()}>Save</button>
      </>;
    }
    render(<Editor />, { wrapper: Queries });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    expect(screen.getByRole('status').textContent).toBe('Unsaved');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    expect(onSaved).toHaveBeenCalledExactlyOnceWith(saved, true);
    expect(onSaved).toHaveReturnedWith('Saved');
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
