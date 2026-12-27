import { formatBytes, formatDuration, plural } from '@squirmy/client-core';
import type { UploadAlbum, UploadFile } from '@squirmy/contracts';
import { queryKeys } from '@squirmy/contracts/runtime';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useRef, useState } from 'react';
import { closeSheet } from '../closeSheet';
import { isNotFound, loadFailure } from '../data/errors';
import { showAlert } from '../dialog';
import { SystemBack } from '../systemBack';
import { IconButton, ListItem } from '../material';
import { useAccount, useSignedInApi } from './AccountProvider';
import { ActionItem, SectionLoading, SettingsEmpty, SettingsPage, SettingsSection } from './SettingsList';
import { useUploads } from './uploads';

type DeleteTarget = { album: UploadAlbum; file?: UploadFile };

const deleteNote = 'Deleting an upload removes its files from the server for everyone.';

/**
 * Your uploads on Android: a full-screen page listing the albums you uploaded to; one opens in
 * place to its files, and Back (the bar's or the system's) returns to the list before leaving.
 */
export function UploadsScreen() {
  const router = useRouter();
  const api = useSignedInApi();
  const { state: account } = useAccount();
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<UploadAlbum | null>(null);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const deleting = useRef(false);
  const albums = useUploads();
  const albumId = selected?.album.id;
  const files = useQuery({
    queryKey: [...queryKeys.uploads(), 'album', albumId],
    queryFn: () => api!.uploads.album(albumId!),
    enabled: Boolean(api && albumId),
  });
  const remove = useMutation({
    mutationFn: ({ album, file }: DeleteTarget) => file ? api!.uploads.deleteFile(file.fileId) : api!.uploads.deleteAlbum(album.album.id),
    onSuccess: (result, target) => {
      const { deletedFiles, deletedBytes, keptFiles } = result;
      const summary = deletedFiles ? `Deleted ${plural(deletedFiles, 'file')} (${formatBytes(deletedBytes)}) from the server.` : '';
      const kept = keptFiles ? `${plural(keptFiles, 'file')} could not be deleted.` : '';
      setNote({ text: [summary, kept].filter(Boolean).join(' ') || 'There were no files left to delete.', error: !deletedFiles && keptFiles > 0 });
      if (!target.file && !keptFiles) setSelected(null);
    },
    onError: error => setNote({ text: `Couldn’t delete the upload. ${loadFailure(error).description}`, error: true }),
    onSettled: async () => {
      try {
        await queryClient.invalidateQueries({ queryKey: queryKeys.uploads() });
      } finally {
        deleting.current = false;
      }
    },
  });

  const open = (album: UploadAlbum | null) => {
    setSelected(album);
    setNote(null);
  };
  const confirm = ({ album, file }: DeleteTarget) => {
    if (!api || deleting.current) return;
    const name = file ? file.track?.title ?? file.title : album.album.title;
    const subject = file ? 'This file will be permanently removed' : 'Your uploaded files for this album will be permanently removed';
    showAlert(`Delete “${name}”?`, `${subject} from the server for everyone.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: file ? 'Delete file' : 'Delete album', style: 'destructive', onPress: () => {
        if (deleting.current) return;
        deleting.current = true;
        setNote(null);
        remove.mutate({ album, file });
      } },
    ]);
  };
  const busy = remove.isPending;
  const status = note && <SettingsSection error={note.error ? note.text : null} footer={note.error ? null : note.text} />;

  if (selected) {
    const gone = isNotFound(files.error) || files.data?.items.length === 0;
    const failed = !gone && (files.isError || files.fetchStatus === 'paused');
    return <SettingsPage key={selected.album.id} title={selected.album.title} onBack={() => open(null)}>
      {/* System Back closes the open album first, as the bar's Back does. */}
      <SystemBack enabled onBack={() => open(null)} />
      {status}
      {gone ? <SettingsSection footer="No uploaded files remain for this album." />
        : failed ? <LoadError error={files.error} retry={() => void files.refetch()} />
          : !files.data ? <SectionLoading label="Loading files" />
            : <>
              <SettingsSection title="Files" footer={deleteNote}>
                {files.data.items.map(file => {
                  const name = file.track?.title ?? file.title;
                  return <ListItem key={file.fileId} headline={name}
                    supporting={[file.codec.toUpperCase(), formatDuration(file.durationMs), formatBytes(file.bytes)].join(' · ')}
                    trailing={<IconButton icon="trash" accessibilityLabel={`Delete ${name}`} disabled={busy}
                      onPress={() => confirm({ album: selected, file })} />} />;
                })}
              </SettingsSection>
              <SettingsSection>
                <ActionItem headline="Delete album" icon="trash" destructive disabled={busy} onPress={() => confirm({ album: selected })} />
              </SettingsSection>
            </>}
    </SettingsPage>;
  }

  const items = albums.data?.pages.flatMap(page => page.items) ?? [];
  return <SettingsPage key="all" title="Your uploads" onBack={() => closeSheet(router)}>
    {status}
    {!albums.data ? albums.isError || albums.fetchStatus === 'paused'
      ? <LoadError error={albums.error} retry={() => void albums.refetch()} /> : <SectionLoading label="Loading your uploads" />
      : items.length ? <SettingsSection footer={deleteNote}>
        {items.map(item => <ListItem key={item.album.id} headline={item.album.title} disabled={busy}
          supporting={[item.album.artistCredit, plural(item.fileCount, 'file'), formatBytes(item.bytes)].join(' · ')}
          leading={{ artwork: item.album.artwork, placeholderIcon: 'square.stack' }} onPress={() => open(item)} />)}
        {albums.hasNextPage && <ActionItem headline={albums.isFetchingNextPage ? 'Loading…' : albums.isFetchNextPageError ? 'Try again' : 'Load more'}
          icon={albums.isFetchNextPageError ? 'arrow.clockwise' : 'chevron.down'} disabled={albums.isFetchingNextPage}
          onPress={() => void albums.fetchNextPage()} />}
      </SettingsSection>
        : <SettingsEmpty fill icon="icloud.and.arrow.up" title="Nothing uploaded yet"
          description={`Upload music with Add music in the web app. It shows up here, where you can delete it. ${deleteNote}`}
          action={account.status === 'signedIn' ? {
            label: 'Open web app', icon: 'safari',
            onPress: () => void WebBrowser.openBrowserAsync(`${account.server.url.replace(/\/+$/, '')}/imports`),
          } : undefined} />}
  </SettingsPage>;
}

function LoadError({ error, retry }: { error: unknown; retry: () => void }) {
  return <SettingsSection error={loadFailure(error).description}>
    <ActionItem headline="Try again" icon="arrow.clockwise" onPress={retry} />
  </SettingsSection>;
}
