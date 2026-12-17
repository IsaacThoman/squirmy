import { describe, expect, it } from 'vitest';
import { confirmationLayout, dialogButtons, sentenceCase, titleCase } from './dialogButtons';

describe('sentenceCase', () => {
  it('lowers the title-case words after the first', () => {
    expect(sentenceCase('Remove Download')).toBe('Remove download');
    expect(sentenceCase('Sign Out')).toBe('Sign out');
    expect(sentenceCase('Don’t Add')).toBe('Don’t add');
    expect(sentenceCase('Signing In…')).toBe('Signing in…');
    expect(sentenceCase('Sign in a Device')).toBe('Sign in a device');
    expect(sentenceCase('Enter Another Code')).toBe('Enter another code');
    expect(sentenceCase('Looking Up Code…')).toBe('Looking up code…');
    expect(sentenceCase('Approve Speaker')).toBe('Approve speaker');
    expect(sentenceCase('Approve Apple Watch')).toBe('Approve Apple Watch');
  });

  it('keeps names, acronyms and the first word', () => {
    expect(sentenceCase('Only on this Apple TV')).toBe('Only on this Apple TV');
    expect(sentenceCase('Sign In with Authentik')).toBe('Sign in with Authentik');
    expect(sentenceCase('Remove Liked Songs')).toBe('Remove Liked Songs');
    expect(sentenceCase('Disconnect Last.fm')).toBe('Disconnect Last.fm');
    expect(sentenceCase('Out')).toBe('Out');
    expect(sentenceCase('OK')).toBe('OK');
  });

  it('writes settings choices in sentence case', () => {
    expect(sentenceCase('Per Song')).toBe('Per song');
    expect(sentenceCase('2 Seconds')).toBe('2 seconds');
    expect(sentenceCase('Bass Boost')).toBe('Bass boost');
    expect(sentenceCase('Late Night')).toBe('Late night');
    expect(sentenceCase('Data Saver')).toBe('Data saver');
    expect(sentenceCase('Shuffle and Repeat')).toBe('Shuffle and repeat');
    expect(sentenceCase('Share Listening Activity')).toBe('Share listening activity');
  });

  it('keeps the first word of each sentence and quoted names in a note', () => {
    expect(sentenceCase('Fills out the bass. Late Night is quieter. Data Saver: Album Rules.'))
      .toBe('Fills out the bass. Late night is quieter. Data saver: Album rules.');
    expect(sentenceCase('Remove “Late Night Album” From This Download?')).toBe('Remove “Late Night Album” From This download?');
    expect(sentenceCase('Delete “Night”?')).toBe('Delete “Night”?');
  });
});

describe('titleCase', () => {
  it('capitalises each word but the short ones inside a label', () => {
    expect(titleCase('Add to playlist')).toBe('Add to Playlist');
    expect(titleCase('Play separately on this iPhone')).toBe('Play Separately on This iPhone');
    expect(titleCase('Start listening together')).toBe('Start Listening Together');
    expect(titleCase('Remove from queue')).toBe('Remove from Queue');
  });

  it('keeps a short word first or last, and capitals already there', () => {
    expect(titleCase('on and on')).toBe('On and On');
    expect(titleCase('Bluetooth and other outputs')).toBe('Bluetooth and Other Outputs');
  });
});

describe('dialogButtons', () => {
  const cancel = { text: 'Cancel', style: 'cancel' as const, onPress: () => {} };
  const remove = { text: 'Remove', style: 'destructive' as const, onPress: () => {} };
  const keep = { text: 'Keep', onPress: () => {} };

  it('puts Cancel in dismiss and the last other button at the end', () => {
    const layout = dialogButtons([remove, cancel, keep]);
    expect(layout.dismiss).toBe(cancel);
    expect(layout.confirm).toBe(keep);
    expect(layout.middle).toEqual([remove]);
    expect(layout.dismissible).toBe(true);
    expect(layout.onDismiss).toBe(cancel.onPress);
  });

  it('gives a dialog without buttons an OK that back closes', () => {
    const layout = dialogButtons([]);
    expect(layout.confirm.text).toBe('OK');
    expect(layout.dismiss).toBeUndefined();
    expect(layout.dismissible).toBe(true);
  });

  it('answers a lone button when dismissed', () => {
    const layout = dialogButtons([keep]);
    expect(layout.dismissible).toBe(true);
    expect(layout.onDismiss).toBe(keep.onPress);
  });

  it('makes a choice without Cancel be answered, unless cancelable', () => {
    expect(dialogButtons([remove, keep]).dismissible).toBe(false);
    const onDismiss = () => {};
    const layout = dialogButtons([remove, keep], { cancelable: true, onDismiss });
    expect(layout.dismissible).toBe(true);
    expect(layout.onDismiss).toBe(onDismiss);
  });

  it('uses a lone Cancel as the confirm button', () => {
    const layout = dialogButtons([cancel]);
    expect(layout.confirm).toBe(cancel);
    expect(layout.dismiss).toBeUndefined();
  });
});

describe('confirmationLayout', () => {
  it('moves Cancel last and marks destructive actions', () => {
    const layout = confirmationLayout([
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive' },
      { text: 'Keep' },
    ]);
    expect(layout.labels).toEqual(['Remove', 'Keep', 'Cancel']);
    expect(layout.order).toEqual([1, 2, 0]);
    expect(layout.cancelIndex).toBe(2);
    expect(layout.destructiveIndexes).toEqual([0]);
  });

  it('has no cancel index without a Cancel button', () => {
    const layout = confirmationLayout([{ text: 'For 1 Day' }, { text: 'For 7 Days' }]);
    expect(layout.cancelIndex).toBeUndefined();
    expect(layout.labels).toEqual(['For 1 Day', 'For 7 Days']);
  });
});
