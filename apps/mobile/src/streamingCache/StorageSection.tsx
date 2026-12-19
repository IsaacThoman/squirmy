import { useAccountStorage } from '../account/storageUsage';
import { ActionItem, ChoiceItem, SettingsSection, ValueItem } from '../account/SettingsList';
import { deviceNoun } from '../thisDevice';
import { accountNote, cacheNote, limitOptions, signedOutNote, useStorageSection } from './settings';

/**
 * The Storage section of Settings: the streaming cache's limit (a radio dialog), what it holds,
 * Clear, then what each account on this phone keeps here, the one in use and those kept for
 * switching back.
 */
export function StorageSection() {
  const storage = useStorageSection();
  const accounts = useAccountStorage();
  return <>
    <SettingsSection title="Streaming cache" footer={cacheNote}>
      <ChoiceItem headline="Cache limit" value={storage.limitBytes} options={limitOptions} note={cacheNote} onChange={storage.setLimit} />
      <ValueItem headline="Used" value={storage.used} />
      <ActionItem headline="Clear streaming cache" icon="trash" destructive disabled={storage.empty} onPress={storage.clear} />
    </SettingsSection>
    {accounts.map(({ account, title, downloads, downloadsLine, cacheLine, removeDownloads, removeAccount }) => (
      <SettingsSection key={account.key} title={account.server.name}
        footer={account.current ? null : account.signedIn ? accountNote : signedOutNote}>
        <ValueItem headline={title} value={account.current ? 'In use' : account.signedIn ? 'Signed in' : 'Signed out'} />
        <ValueItem headline="Downloads" value={downloadsLine} />
        <ValueItem headline="Streaming cache" value={cacheLine} />
        <ActionItem headline="Remove downloads for this server" icon="trash" destructive disabled={!downloads.count} onPress={removeDownloads}
          accessibilityLabel={`Remove ${title}’s downloads for ${account.server.name}`} />
        {removeAccount && <ActionItem headline="Remove account" icon="person.crop.circle.badge.minus" destructive onPress={removeAccount}
          accessibilityLabel={`Remove ${title} on ${account.server.name} from this ${deviceNoun()}`} />}
      </SettingsSection>
    ))}
  </>;
}
