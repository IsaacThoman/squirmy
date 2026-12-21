import { useRouter } from 'expo-router';
import { memo, useState, type ComponentRef, type Ref } from 'react';
import type { Pressable } from 'react-native';
import { handOff } from '../data/handoff';
import { madeCover } from '../library/madeArt';
import { mosaicCovers } from '../library/mosaic';
import { CollectionCover, type Collection } from '../library/shared';
import { Lockup } from './Lockup';
import { Menu } from './Menu';
import { useOwnPlaylists, type useCollectionMenu } from './menus';
import { tv } from './theme';

type Props = {
  focusRef?: Ref<ComponentRef<typeof Pressable>>;
  item: Collection;
  size?: number;
  menu: ReturnType<typeof useCollectionMenu>;
  hasTVPreferredFocus?: boolean;
};

/**
 * An album, artist or playlist as a tile: it opens its page, and holding the click opens its menu.
 * Its cover is the phone's (`CollectionCover`): an album's or artist's is the system's focused
 * image; a playlist's mosaic, Liked Songs' heart and a mix's or empty list's made cover are drawn.
 */
export const CollectionLockup = memo(function CollectionLockup({ focusRef, item, size = tv.tile, menu, hasTVPreferredFocus }: Props) {
  const router = useRouter();
  const [focused, setFocused] = useState(false);
  const playlists = useOwnPlaylists(focused && item.kind === 'album' ? 'deferred' : false);
  const { actions, onAction } = menu(item, playlists);
  const covers = mosaicCovers(item.artworks ?? []);
  const artwork = item.artwork ?? covers[0] ?? null;
  const drawn = item.special === 'liked' || covers.length >= 4 || madeCover(item) !== null;
  return <Menu actions={actions} onAction={onAction} title={item.title}>
    <Lockup
      focusRef={focusRef}
      artwork={artwork}
      title={item.title}
      subtitle={item.round ? undefined : item.subtitle}
      circle={item.round}
      size={size}
      dim={item.dim}
      cover={drawn ? <CollectionCover item={item} size={size} radius={tv.radius} /> : undefined}
      hasTVPreferredFocus={hasTVPreferredFocus}
      onFocusChange={setFocused}
      onPress={() => {
        // The page draws its header from the lockup's summary at once (`handOff`).
        if (item.preview) handOff(item.preview);
        router.push(item.href);
      }}
    />
  </Menu>;
});
