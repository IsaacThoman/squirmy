import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { clipDomains, clipEntitlements, appDomains, compilationConditions } = require('./app.plugin.js') as {
  clipDomains: (value?: string) => string[];
  clipEntitlements: (bundle: string, domains: string[]) => Record<string, unknown>;
  appDomains: (existing: string[], domains: string[]) => string[];
  compilationConditions: (existing?: string | string[]) => string;
};

describe('Listen Together App Clip provisioning', () => {
  it('opts in only for configured hosts and collapses equivalent spellings', () => {
    expect(clipDomains()).toEqual([]);
    expect(clipDomains('  ')).toEqual([]);
    expect(clipDomains('Music.Example.com, music.example.com, other.example.org')).toEqual(['music.example.com', 'other.example.org']);
  });

  it.each(['https://music.example.com', 'music.example.com:443', 'music.example.com/jam', '*.example.com',
    'localhost', '127.0.0.1', 'music.example.com,', 'music..example.com', 'a-.example.org'])('rejects %s', domain => {
    expect(() => clipDomains(domain)).toThrow(/DNS names/);
  });

  it('keeps passkeys, universal links and App Clip associations on the phone', () => {
    expect(appDomains(['webcredentials:music.example.com', 'applinks:music.example.com'], ['music.example.com']))
      .toEqual(['webcredentials:music.example.com', 'applinks:music.example.com', 'appclips:music.example.com']);
  });

  it('preserves quoted Xcode flags, including arrays of inherited conditions', () => {
    expect(compilationConditions()).toBe('"$(inherited) SQUIRMY_APP_CLIP"');
    expect(compilationConditions('"$(inherited) DEBUG"')).toBe('"$(inherited) DEBUG SQUIRMY_APP_CLIP"');
    expect(compilationConditions(['"$(inherited)"', 'DEBUG', 'SQUIRMY_APP_CLIP'])).toBe('"$(inherited) DEBUG SQUIRMY_APP_CLIP"');
  });

  it('ties the guest-only Clip to the correct phone variant and its exact domains', () => {
    expect(clipEntitlements('com.example.squirmy.dev', ['music.example.com', 'cast.example.org'])).toEqual({
      'com.apple.developer.parent-application-identifiers': ['$(AppIdentifierPrefix)com.example.squirmy.dev'],
      'com.apple.developer.on-demand-install-capable': true,
      'com.apple.developer.associated-domains': ['appclips:music.example.com', 'appclips:cast.example.org'],
    });
  });
});
