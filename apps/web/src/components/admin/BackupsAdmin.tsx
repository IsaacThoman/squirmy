import { formatBytes, hostBackupDownloadUrl } from '@squirmy/client-core'
import { queryKeys } from '@squirmy/contracts/runtime'
import type { HostBackupEntry } from '@squirmy/contracts'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, Download, Plus, Trash2, Upload } from 'lucide-react'
import { useRef, useState } from 'react'
import { useApi } from '@/api/services'
import { useSetupStatus } from '@/auth/session'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { EmptyState, Skeleton } from '@/components/ui/feedback'
import { loadFailure } from '@/components/ui/load-failure'
import { Row, Section } from '@/components/ui/section'
import { formatDate, formatRelative } from '@/lib/format'
import { AdminHeader } from './AdminLayout'
import { useNote } from './note'
import { cardClass, DataTable, InlineNote, Panel, Td, Th, Tr } from './Panel'

const backupsKey = [...queryKeys.admin(), 'host', 'backups'] as const
const hostStatusKey = [...queryKeys.admin(), 'host', 'status'] as const

export function BackupsAdmin() {
  const api = useApi()
  const queryClient = useQueryClient()
  const setup = useSetupStatus()
  const supervised = setup.data?.supervised

  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [confirmRestore, setConfirmRestore] = useState(false)
  const [deletingBackup, setDeletingBackup] = useState<HostBackupEntry | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const createNote = useNote()
  const restoreNote = useNote()

  const backups = useQuery({
    queryKey: backupsKey,
    queryFn: () => api.admin.hostBackups(),
    enabled: supervised === true,
  })

  // A restore runs the archive's database commands on the host, so the server only
  // accepts one from the computer running Squirmy.
  const hostStatus = useQuery({
    queryKey: hostStatusKey,
    queryFn: () => api.admin.hostStatus(),
    enabled: supervised === true,
    staleTime: 30_000,
  })
  const canRestore = hostStatus.data?.isLocalClient === true

  const createBackup = useMutation({
    mutationFn: () => api.admin.hostCreateBackup(),
    onSuccess: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: backupsKey }),
      queryClient.invalidateQueries({ queryKey: hostStatusKey }),
    ]),
  })

  const deleteBackup = useMutation({
    mutationFn: (name: string) => api.admin.hostDeleteBackup(name),
    onSuccess: (_result, name) => {
      createNote.setNote({ tone: 'info', text: `Deleted backup ${name}.` })
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: backupsKey }),
        queryClient.invalidateQueries({ queryKey: hostStatusKey }),
      ])
    },
  })

  const restoreBackup = useMutation({
    mutationFn: (file: File) => api.admin.hostRestoreBackup(file),
    onSuccess: () => {
      setSelectedFile(null)
      if (fileInputRef.current) fileInputRef.current.value = ''
      restoreNote.setNote({ tone: 'info', text: 'Backup archive uploaded. Squirmy is restarting with the restored data.' })
    },
  })

  if (setup.data && !supervised) {
    return (
      <div>
        <AdminHeader title="Backups & restore" description="Create and restore local desktop backup archives." />
        <EmptyState
          className={cardClass}
          icon={<Archive />}
          title="Desktop tray app only"
          description="Local backup archives are managed by the Squirmy desktop tray app."
        />
      </div>
    )
  }

  const items = backups.data?.items
  const failure = loadFailure(backups, 'Backups did not load')

  return (
    <div>
      <AdminHeader
        title="Backups & restore"
        description="Save a snapshot of your database, root secret key, and artwork assets, or restore from an archive."
      >
        <Button
          size="sm"
          variant="primary"
          pending={createBackup.isPending}
          onClick={() => void createNote.run(() => createBackup.mutateAsync(), entry => `Created backup ${entry.name} (${formatBytes(entry.size)}).`)}
        >
          <Plus />
          Create backup
        </Button>
      </AdminHeader>

      {createNote.note && <InlineNote note={createNote.note} className="mb-4" />}

      <div className="flex flex-col gap-7">
        <Panel title="Saved local backups" description="Stored in your desktop data folder. Download a copy to keep off-machine.">
          {!items && (failure ?? <Skeleton className="h-40 w-full rounded-xl" />)}
          {items?.length === 0 && (
            <EmptyState
              className={cardClass}
              icon={<Archive />}
              title="No local backups yet"
              description="Create a backup snapshot before making major changes or upgrading."
            />
          )}
          {items && items.length > 0 && (
            <DataTable>
              <thead>
                <tr className="border-b">
                  <Th>Archive</Th>
                  <Th>Created</Th>
                  <Th>Size</Th>
                  <Th><span className="sr-only">Actions</span></Th>
                </tr>
              </thead>
              <tbody>
                {items.map(entry => (
                  <Tr key={entry.name}>
                    <Td className="font-mono text-xs">{entry.name}</Td>
                    <Td className="whitespace-nowrap text-muted-foreground" title={entry.createdAt}>
                      {formatDate(entry.createdAt)} · {formatRelative(entry.createdAt)}
                    </Td>
                    <Td className="whitespace-nowrap tabular text-muted-foreground">{formatBytes(entry.size)}</Td>
                    <Td className="text-right">
                      <div className="inline-flex items-center justify-end gap-2">
                        <Button asChild size="sm" variant="outline">
                          <a href={hostBackupDownloadUrl('', entry.name)} download={entry.name}>
                            <Download />
                            Download
                          </a>
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                          onClick={() => setDeletingBackup(entry)}
                        >
                          <Trash2 />
                          Delete
                        </Button>
                      </div>
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </DataTable>
          )}
        </Panel>

        <Section
          title="Restore from archive"
          description="Upload a previously exported .tar.gz backup archive to replace the current desktop state."
        >
          {canRestore ? (
            <Row
              htmlFor="backup-archive-file"
              label="Backup archive (.tar.gz)"
              description={selectedFile
                ? `${selectedFile.name} (${formatBytes(selectedFile.size)})`
                : 'Choose a .tar.gz archive created by Squirmy.'}
            >
              <input
                ref={fileInputRef}
                id="backup-archive-file"
                type="file"
                accept=".tar.gz,.tgz,application/gzip"
                onChange={event => {
                  setSelectedFile(event.target.files?.[0] ?? null)
                  restoreNote.setNote(null)
                }}
                className="block w-full max-w-xs text-xs text-muted-foreground file:mr-3 file:rounded-md file:border file:border-input file:bg-background file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-foreground hover:file:bg-accent"
              />
              <Button
                size="sm"
                variant="danger"
                disabled={!selectedFile}
                onClick={() => setConfirmRestore(true)}
              >
                <Upload />
                Restore backup
              </Button>
            </Row>
          ) : !hostStatus.isPending ? (
            <p className="text-xs text-muted-foreground">
              Restoring is only available on the computer running Squirmy, because it runs the archive's database commands there. You can still create and download backups from here.
            </p>
          ) : (
            <Skeleton className="h-8 w-full" />
          )}
          {restoreNote.note && (
            <div>
              <InlineNote note={restoreNote.note} />
            </div>
          )}
        </Section>
      </div>

      <ConfirmDialog
        open={deletingBackup !== null}
        onOpenChange={open => { if (!open) setDeletingBackup(null) }}
        title="Delete backup archive?"
        description={deletingBackup && (
          <>
            Permanently remove <code className="font-mono text-xs text-foreground">{deletingBackup.name}</code> from your desktop data folder? This cannot be undone.
          </>
        )}
        confirmLabel="Delete backup"
        onConfirm={() => (deletingBackup ? deleteBackup.mutateAsync(deletingBackup.name) : Promise.resolve())}
      />

      <ConfirmDialog
        open={confirmRestore}
        onOpenChange={setConfirmRestore}
        title="Restore from backup archive?"
        description="Restoring temporarily stops Squirmy, replaces your database, root secret key, and artwork assets, then restarts the server."
        confirmLabel="Restore backup"
        onConfirm={() => (selectedFile ? restoreBackup.mutateAsync(selectedFile) : Promise.resolve())}
      />
    </div>
  )
}
