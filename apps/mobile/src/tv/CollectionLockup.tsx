import { headingTitle, mixCoverName } from '@squirmy/client-core';
import { useIsFocused, useRouter } from 'expo-router';
import { createContext, memo, useCallback, useContext, useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { handOff } from '../data/handoff';
import { useCollectionPlayer } from '../library/collectionActions';
import { MadeCover } from '../library/MadeCover';
import { madeCover } from '../library/madeArt';
import { mosaicCovers } from '../library/mosaic';
import { CollectionCover, type Collection } from '../library/shared';
import { clearFocusPlayTarget, setFocusPlayTarget } from './appearance';
import { Lockup } from './Lockup';
import { Menu } from './Menu';
import type { useCollectionMenu } from './menus';
import { tv } from './theme';

const PlayCollection = createContext<ReturnType<typeof useCollectionPlayer>['play'] | null>(null);

/** One collection loader for all shelves, including a tile scrolled away during its request. */
export function CollectionPlayProvider({ children }: { children: ReactNode }) {
  const { play } = useCollectionPlayer();
  const latest = useRef(play);
  latest.current = play;
  const start = useCallback((item: Collection, shuffle: boolean) => latest.current(item, shuffle), []);
  return <PlayCollection.Provider value={start}>{children}</PlayCollection.Provider>;
}

/** Pass to onFocusChange on a collection card. A single album can appear in several rails. */
export function useCollectionFocusPlay(item: Collection | null) {
  const id = useId();
  const play = useContext(PlayCollection);
  const onScreen = useIsFocused();
  const enabled = onScreen && item && !item.dim && !item.empty && !(item.preview?.kind === 'artist' && item.preview.summary.blocked);
  const latest = useRef(item);
  latest.current = item;
  useLayoutEffect(() => () => clearFocusPlayTarget(id), [id, enabled]);
  return (focused: boolean) => {
    if (!focused || !enabled || !play) return clearFocusPlayTarget(id);
    setFocusPlayTarget(id, () => {
      if (latest.current) play(latest.current, false);
    });
  };
}

type Props = {
  item: Collection;
  size?: number;
  height?: number;
  onFocusChange?: (focused: boolean) => void;
  menu: ReturnType<typeof useCollectionMenu>;
  hasTVPreferredFocus?: boolean;
};

/**
 * An album, artist or playlist as a tile: it opens its page, and holding the click opens its menu.
 * Its cover is the phone's (`CollectionCover`): an album's or artist's is the system's focused
 * image; a playlist's mosaic, Liked Songs' heart and a mix's or empty list's made cover are drawn.
 */
export const CollectionLockup = memo(function CollectionLockup({ item, size = tv.tile, height, menu, hasTVPreferredFocus, onFocusChange }: Props) {
  const router = useRouter();
  const focusPlay = useCollectionFocusPlay(item);
  const title = item.kind === 'mix' ? mixCoverName(item.title, item.custom) : item.made ? headingTitle(item.title) : item.title;
  const { actions, onAction } = menu(item);
  const covers = mosaicCovers(item.artworks ?? []);
  const artwork = item.artwork ?? covers[0] ?? null;
  const made = madeCover(item, title);
  const cover = made ? <MadeCover made={made} size={size} height={height} radius={tv.radius} />
    : item.special === 'liked' || covers.length >= 4 ? <CollectionCover item={item} size={size} radius={tv.radius} /> : undefined;
  return <Menu actions={actions} onAction={onAction} title={title}>
    <Lockup
      artwork={artwork}
      title={title}
      subtitle={item.round ? undefined : item.subtitle}
      circle={item.round}
      size={size}
      aspectHeight={height}
      onFocusChange={focused => {
        focusPlay(focused);
        onFocusChange?.(focused);
      }}
      dim={item.dim}
      cover={cover}
      hasTVPreferredFocus={hasTVPreferredFocus}
      onPress={() => {
        // The page draws its header from the lockup's summary at once (`handOff`).
        if (item.preview) handOff(item.preview);
        router.push(item.href);
      }}
    />
  </Menu>;
});
