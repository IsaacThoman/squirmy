import { albumFormatChoices, canChooseAlbumFormat, type Viewer } from '@squirmy/client-core';
import type { AcquirableFormat, AlbumDetail, VersionPickRequest } from '@squirmy/contracts';
import type { AlbumNavProps } from './AlbumButtons';

type Album = Pick<AlbumDetail, 'title' | 'ownedVersions' | 'versionId' | 'canAcquireFormats'>;

export type VersionsButtonOptions = {
  viewer?: Viewer | null;
  formats?: readonly AcquirableFormat[];
  formatsError?: boolean;
  onRetryFormats?: () => void;
  preferAtmos?: boolean;
};

/** What a pick the server refused says, on the Versions button and to VoiceOver. */
export function versionFailure(title: string): string {
  return `Couldn’t change the format of “${title}”. Try again.`;
}

/**
 * The album page's compact format menu button in the navigation bar, shown when the album has
 * more than one format on the server or can be fetched on demand (`canChooseAlbumFormat`), false
 * otherwise. Merges server-held versions and on-demand formats into Automatic (best stereo by
 * default), Stereo, and Spatial (or grouped by edition when multiple editions exist). Picking an
 * option sets it as the album's default format for playback and on-demand fetching.
 */
export function versionsButton(
  album: Album,
  { busy, failed }: { busy: boolean; failed: boolean },
  choose: (pick: VersionPickRequest | null) => void,
  options: VersionsButtonOptions = {},
): AlbumNavProps | false {
  if (!canChooseAlbumFormat(album, options.viewer)) return false;
  const groups = albumFormatChoices(album, options.formats, { preferAtmos: options.preferAtmos });
  const checked = groups.flatMap(group => group.choices).find(choice => choice.checked);
  const pickedTitle = checked?.title ?? 'Automatic';
  const choices: NonNullable<AlbumNavProps['choices']> = [
    ...groups.map((group, index) => ({
      heading: index === 0
        ? 'Plays by default'
        : group.heading
          ? (group.subheading ? `${group.heading} · ${group.subheading}` : group.heading)
          : undefined,
      options: group.choices.map(choice => ({
        id: choice.id,
        title: choice.title,
        subtitle: choice.subtitle ?? undefined,
        checked: choice.checked,
        onPress: () => {
          if (!choice.checked) choose(choice.pick);
        },
      })),
    })),
    ...(options.formatsError && options.onRetryFormats
      ? [{ options: [{ id: 'retry-formats', title: 'Retry checking formats', onPress: options.onRetryFormats }] }]
      : []),
  ];
  return {
    icon: failed ? 'exclamationmark.circle' : 'square.stack',
    role: 'versions',
    busy,
    failed,
    label: failed ? versionFailure(album.title) : `Audio format for ${album.title}, ${pickedTitle}`,
    choices,
  };
}
