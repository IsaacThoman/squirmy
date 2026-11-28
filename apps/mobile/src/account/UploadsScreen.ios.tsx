import { Button, Form, Host, ProgressView, Section, Text, VStack } from '@expo/ui/swift-ui';
import { disabled, foregroundStyle, scrollContentBackground, tint } from '@expo/ui/swift-ui/modifiers';
import { formatBytes, formatDuration, plural } from '@squirmy/client-core';
import { queryKeys, type UploadAlbum, type UploadFile } from '@squirmy/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { Alert, StyleSheet } from 'react-native';
import { closeSheet } from '../closeSheet';
import { isNotFound, loadFailure } from '../data/errors';
import { SheetFormHeader } from '../SheetUI';
import { useColors } from '../theme';
import { useSignedInApi } from './AccountProvider';
import { useUploads } from './uploads';

type DeleteTarget = { album: UploadAlbum; file?: UploadFile };

export function UploadsScreen() {
  const router = useRouter();
  const colors = useColors();
  const api = useSignedInApi();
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
  const confirm = ({ album, file }: DeleteTarget) => {
    if (!api || deleting.current) return;
    const name = file ? file.track?.title ?? file.title : album.album.title;
    const subject = file ? 'This file will be permanently removed' : 'Your uploaded files for this album will be permanently removed';
    Alert.alert(`Delete “${name}”?`, `${subject} from the server for everyone.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: file ? 'Delete File' : 'Delete Album', style: 'destructive', onPress: () => {
        if (deleting.current) return;
        deleting.current = true;
        setNote(null);
        remove.mutate({ album, file });
      } },
    ]);
  };
  const muted = foregroundStyle(colors.muted);
  const blocked = disabled(remove.isPending);
  const items = albums.data?.pages.flatMap(page => page.items) ?? [];

  return <Host style={styles.page}>
    <VStack spacing={0}>
      <SheetFormHeader title="Your Uploads" onClose={() => closeSheet(router)} />
      <Form modifiers={[scrollContentBackground('hidden'), tint(colors.accent)]}>
        {note && <Section><Text modifiers={[foregroundStyle(note.error ? colors.danger : colors.muted)]}>{note.text}</Text></Section>}
        {selected ? <>
          <Section>
            <Button label="All Uploads" systemImage="chevron.left" modifiers={[blocked]} onPress={() => { setSelected(null); setNote(null); }} />
          </Section>
          <Section title={selected.album.title}>
            {isNotFound(files.error) || files.data?.items.length === 0 ? <Text modifiers={[muted]}>No uploaded files remain for this album.</Text>
              : files.isError || files.fetchStatus === 'paused' ? <LoadError error={files.error} retry={() => void files.refetch()} />
                : !files.data ? <ProgressView />
                  : files.data.items.map(file => <VStack key={file.fileId} alignment="leading" spacing={4}>
                    <Text>{file.track?.title ?? file.title}</Text>
                    <Text modifiers={[muted]}>{[file.codec.toUpperCase(), formatDuration(file.durationMs), formatBytes(file.bytes)].join(' · ')}</Text>
                    <Button label="Delete File" role="destructive" modifiers={[blocked]} onPress={() => confirm({ album: selected, file })} />
                  </VStack>)}
          </Section>
          {Boolean(files.data?.items.length) && !isNotFound(files.error) && <Section>
            <Button label="Delete Album" role="destructive" modifiers={[blocked]} onPress={() => confirm({ album: selected })} />
          </Section>}
        </> : <Section footer={<Text modifiers={[muted]}>Deleting an upload removes its files from the server for everyone.</Text>}>
          {!albums.data ? albums.isError || albums.fetchStatus === 'paused'
            ? <LoadError error={albums.error} retry={() => void albums.refetch()} /> : <ProgressView />
            : items.length ? items.map(item => <Button key={item.album.id} modifiers={[blocked]}
              onPress={() => { setSelected(item); setNote(null); }}>
              <VStack alignment="leading" spacing={4}>
                <Text>{item.album.title}</Text>
                <Text modifiers={[muted]}>{[item.album.artistCredit, plural(item.fileCount, 'file'), formatBytes(item.bytes)].join(' · ')}</Text>
              </VStack>
            </Button>) : <Text modifiers={[muted]}>You haven’t uploaded anything yet.</Text>}
          {albums.hasNextPage && <Button label={albums.isFetchingNextPage ? 'Loading…' : albums.isFetchNextPageError ? 'Try Again' : 'Load More'}
            modifiers={[disabled(albums.isFetchingNextPage)]} onPress={() => void albums.fetchNextPage()} />}
        </Section>}
      </Form>
    </VStack>
  </Host>;
}

function LoadError({ error, retry }: { error: unknown; retry: () => void }) {
  const { description } = loadFailure(error);
  return <>
    <Text>{description}</Text>
    <Button label="Try Again" onPress={retry} />
  </>;
}

const styles = StyleSheet.create({ page: { flex: 1 } });
