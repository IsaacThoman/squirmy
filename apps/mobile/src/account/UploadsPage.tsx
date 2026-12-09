import { Button, ContentUnavailableView, HStack, List, ProgressView, Section, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, disabled, font, foregroundStyle, lineLimit, listRowBackground } from '@expo/ui/swift-ui/modifiers';
import { formatBytes, formatDuration, plural } from '@squirmy/client-core';
import { queryKeys, type UploadAlbum, type UploadFile } from '@squirmy/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { isNotFound, loadFailure } from '../data/errors';
import { showAlert } from '../dialog';
import { SheetLink, SheetPage, useSheetNavigation } from '../SheetStack';
import { useColors } from '../theme';
import { useSignedInApi } from './AccountProvider';
import { useUploads } from './uploads';

/** The page an uploaded album pushes, by its album's id. */
export const uploadAlbumPage = (albumId: string) => `uploads/${albumId}`;

/**
 * Your Uploads on iOS: the albums uploaded to this server, each pushing a page of its files,
 * where a swipe deletes one file and Delete Album the rest. Nothing uploaded is the system's
 * empty state.
 */
export function UploadsPage({ onClose }: { onClose?: () => void }) {
  const colors = useColors();
  const albums = useUploads();
  const muted = foregroundStyle(colors.muted);
  const items = albums.data?.pages.flatMap(page => page.items) ?? [];
  return <SheetPage title="Your Uploads" onClose={onClose}>
    {!albums.data
      ? albums.isError || albums.fetchStatus === 'paused'
        ? <Section><LoadError error={albums.error} retry={() => void albums.refetch()} /></Section>
        : <Section modifiers={[listRowBackground('clear')]}><HStack><Spacer /><ProgressView /><Spacer /></HStack></Section>
      : items.length
        ? <Section>
          {items.map(item => <SheetLink key={item.album.id} page={uploadAlbumPage(item.album.id)} title={item.album.title}
            value={formatBytes(item.bytes)} />)}
          {albums.hasNextPage && <Button label={albums.isFetchingNextPage ? 'Loading…' : albums.isFetchNextPageError ? 'Try Again' : 'Load More'}
            modifiers={[disabled(albums.isFetchingNextPage)]} onPress={() => void albums.fetchNextPage()} />}
        </Section>
        : <Section modifiers={[listRowBackground('clear')]}>
          <ContentUnavailableView title="No Uploads" systemImage="square.and.arrow.up"
            description="Music you upload to this server in the web app shows here." />
        </Section>}
    {items.length > 0 && <Section footer={<Text modifiers={[muted]}>Deleting an upload removes it from the server for everyone.</Text>}>{null}</Section>}
  </SheetPage>;
}

type DeleteTarget = { album: UploadAlbum; file?: UploadFile };

/** One uploaded album's files: a swipe deletes a file, Delete Album all of them, each after a confirmation. */
export function UploadAlbumPage({ albumId }: { albumId: string }) {
  const colors = useColors();
  const api = useSignedInApi();
  const queryClient = useQueryClient();
  const { pop } = useSheetNavigation();
  const albums = useUploads();
  const album = albums.data?.pages.flatMap(page => page.items).find(item => item.album.id === albumId);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const deleting = useRef(false);
  const files = useQuery({
    queryKey: [...queryKeys.uploads(), 'album', albumId],
    queryFn: () => api!.uploads.album(albumId),
    enabled: Boolean(api),
  });
  const remove = useMutation({
    mutationFn: ({ album: target, file }: DeleteTarget) => file ? api!.uploads.deleteFile(file.fileId) : api!.uploads.deleteAlbum(target.album.id),
    onSuccess: (result, target) => {
      const { deletedFiles, deletedBytes, keptFiles } = result;
      // The album is gone: back to the list, where its row is gone too.
      if (!target.file && !keptFiles) return pop();
      const summary = deletedFiles ? `Deleted ${plural(deletedFiles, 'file')} (${formatBytes(deletedBytes)}).` : '';
      const kept = keptFiles ? `${plural(keptFiles, 'file')} couldn’t be deleted.` : '';
      setNote({ text: [summary, kept].filter(Boolean).join(' ') || 'There were no files left to delete.', error: !deletedFiles && keptFiles > 0 });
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
  const confirm = (target: DeleteTarget) => {
    if (!api || deleting.current) return;
    const { file } = target;
    const name = file ? file.track?.title ?? file.title : target.album.album.title;
    showAlert(`Delete “${name}”?`, file ? 'The file is removed from the server for everyone.' : 'Your files for this album are removed from the server for everyone.', [
      { text: 'Cancel', style: 'cancel' },
      { text: file ? 'Delete File' : 'Delete Album', style: 'destructive', onPress: () => {
        if (deleting.current) return;
        deleting.current = true;
        setNote(null);
        remove.mutate(target);
      } },
    ], { sheet: true });
  };
  const muted = foregroundStyle(colors.muted);
  const list = files.data?.items ?? [];
  const title = album?.album.title ?? 'Upload';
  return <SheetPage title={title}>
    {note && <Section><Text modifiers={[foregroundStyle(note.error ? colors.danger : colors.muted)]}>{note.text}</Text></Section>}
    {isNotFound(files.error) || files.data?.items.length === 0
      ? <Section modifiers={[listRowBackground('clear')]}>
        <ContentUnavailableView title="No Files" systemImage="music.note" description="No uploaded files remain for this album." />
      </Section>
      : files.isError || files.fetchStatus === 'paused' ? <Section><LoadError error={files.error} retry={() => void files.refetch()} /></Section>
        : !files.data ? <Section modifiers={[listRowBackground('clear')]}><HStack><Spacer /><ProgressView /><Spacer /></HStack></Section>
          : <Section title={album?.album.artistCredit}>
            <List.ForEach data={list} keyExtractor={file => file.fileId}
              onDelete={indices => { const file = list[indices[0] ?? -1]; if (file && album) confirm({ album, file }); }}>
              {({ item: file }) => <VStack alignment="leading" spacing={2}
                modifiers={[accessibilityLabel(`${file.track?.title ?? file.title}, ${formatBytes(file.bytes)}`)]}>
                <Text modifiers={[lineLimit(1)]}>{file.track?.title ?? file.title}</Text>
                <Text modifiers={[font({ textStyle: 'subheadline' }), muted, lineLimit(1)]}>
                  {[file.codec.toUpperCase(), formatDuration(file.durationMs), formatBytes(file.bytes)].join(' · ')}
                </Text>
              </VStack>}
            </List.ForEach>
          </Section>}
    {album && list.length > 0 && <Section>
      <Button label="Delete Album" role="destructive" modifiers={[disabled(remove.isPending)]} onPress={() => confirm({ album })} />
    </Section>}
  </SheetPage>;
}

function LoadError({ error, retry }: { error: unknown; retry: () => void }) {
  const { description } = loadFailure(error);
  return <>
    <Text>{description}</Text>
    <Button label="Try Again" onPress={retry} />
  </>;
}
