import { describe, expect, it } from 'vitest';
import { closeShareLink, currentShareLink, requestShareLink, subscribeShareLink } from './shareLinkRequest';

const create = async () => 'https://music.example/s/link';

describe('share link requests', () => {
  it('holds one request at a time, a newer one replacing it', () => {
    const changes: (string | undefined)[] = [];
    const unsubscribe = subscribeShareLink(() => changes.push(currentShareLink()?.title));
    const first = requestShareLink({ title: 'Blue', create });
    const second = requestShareLink({ title: 'Green', create });
    expect(second.id).not.toBe(first.id);
    expect(currentShareLink()).toBe(second);

    // The first dialog closing late (its link finished after the second opened) leaves the second open.
    closeShareLink(first.id);
    expect(currentShareLink()).toBe(second);

    closeShareLink(second.id);
    expect(currentShareLink()).toBeNull();
    unsubscribe();
    requestShareLink({ title: 'Unheard', create });
    expect(changes).toEqual(['Blue', 'Green', undefined]);
    closeShareLink(currentShareLink()!.id);
  });
});
