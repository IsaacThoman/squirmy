import { describe, expect, it } from 'vitest'
import {
  DESKTOP_ORIGIN,
  desktopDevelopmentRequestHeaders,
  desktopDevelopmentResponseHeaders,
  desktopPermissionAllowed,
  isCspLoopbackHost,
  isLoopbackHost,
  isPrivateOrLocalHost,
  isTrustedRendererUrl,
  normalizeServerUrl,
  RENDERER_CSP,
  rendererAssetHeaders,
  rendererAssetPath,
  validatedExternalUrl,
  validatedProtocolUrl,
} from './security'

describe('security', () => {
  describe('isLoopbackHost & isPrivateOrLocalHost', () => {
    it('identifies loopback addresses and exact CSP loopback hosts', () => {
      expect(isLoopbackHost('localhost')).toBe(true)
      expect(isLoopbackHost('127.0.0.1')).toBe(true)
      expect(isLoopbackHost('127.255.0.1')).toBe(true)
      expect(isLoopbackHost('::1')).toBe(true)
      expect(isLoopbackHost('[::1]')).toBe(true)
      expect(isLoopbackHost('192.168.1.10')).toBe(false)
      expect(isLoopbackHost('music.example.com')).toBe(false)

      expect(isCspLoopbackHost('localhost')).toBe(true)
      expect(isCspLoopbackHost('127.0.0.1')).toBe(true)
      expect(isCspLoopbackHost('::1')).toBe(true)
      expect(isCspLoopbackHost('[::1]')).toBe(true)
      expect(isCspLoopbackHost('127.0.0.2')).toBe(false)
      expect(isCspLoopbackHost('127.255.0.1')).toBe(false)
    })

    it('identifies RFC1918, link-local, CGNAT, ULA, and local DNS suffixes', () => {
      for (const host of [
        'localhost',
        '127.0.0.1',
        '::1',
        '10.0.2.2',
        '10.255.255.1',
        '172.16.0.1',
        '172.31.255.254',
        '192.168.1.10',
        '169.254.10.20',
        '100.64.0.1',
        'fd12:3456:789a::1',
        'fc00::1',
        'fe80::1',
        'mac-mini.local',
        'nas.lan',
        'stereo.home',
        'music.internal',
      ]) {
        expect(isPrivateOrLocalHost(host), host).toBe(true)
      }
      for (const host of [
        'music.example.com',
        '8.8.8.8',
        '172.15.0.1',
        '172.32.0.1',
        '192.167.1.1',
        '11.0.0.1',
        '2001:4860:4860::8888',
      ]) {
        expect(isPrivateOrLocalHost(host), host).toBe(false)
      }
    })
  })

  describe('normalizeServerUrl', () => {
    it('normalizes bare public hosts to HTTPS only and strips query/fragment/api suffix', () => {
      const result = normalizeServerUrl('  MUSIC.Example.com/squirmy/api/v1/?foo=bar#baz  ')
      expect(result).toEqual({
        ok: true,
        candidates: ['https://music.example.com/squirmy'],
        canonical: 'https://music.example.com/squirmy',
        explicitScheme: false,
        host: 'music.example.com',
        isPrivate: false,
        isLoopback: false,
      })
    })

    it('tries HTTPS then HTTP for bare private LAN and loopback hosts', () => {
      const lan = normalizeServerUrl('192.168.1.10:4747/')
      expect(lan).toEqual({
        ok: true,
        candidates: ['https://192.168.1.10:4747', 'http://192.168.1.10:4747'],
        canonical: 'https://192.168.1.10:4747',
        explicitScheme: false,
        host: '192.168.1.10',
        isPrivate: true,
        isLoopback: false,
      })

      const explicitLan = normalizeServerUrl('http://192.168.1.10:4747/music/api/v1')
      expect(explicitLan).toEqual({
        ok: true,
        candidates: ['http://192.168.1.10:4747/music'],
        canonical: 'http://192.168.1.10:4747/music',
        explicitScheme: true,
        host: '192.168.1.10',
        isPrivate: true,
        isLoopback: false,
      })

      const emulator = normalizeServerUrl('http://10.0.2.2:4747')
      expect(emulator.ok).toBe(true)
    })

    it('rejects public HTTP addresses with public_http', () => {
      const result = normalizeServerUrl('http://music.example.com')
      expect(result).toEqual({
        ok: false,
        code: 'public_http',
        host: 'music.example.com',
        message: 'Use an HTTPS address for a server outside your network.',
      })
    })

    it('rejects userinfo, non-http schemes, and invalid ports', () => {
      for (const bad of [
        '',
        '   ',
        'ftp://music.example.com',
        'javascript:alert(1)',
        'file:///etc/passwd',
        'https://user:pass@music.example.com',
        'https://music.example.com:0',
        'https://music.example.com:70000',
        'https://[::1',
        'not a url',
      ]) {
        const result = normalizeServerUrl(bad)
        expect(result.ok, bad).toBe(false)
        if (!result.ok) expect(result.code, bad).toBe('invalid_url')
      }
    })
  })

  describe('CSP, assets, dev headers, permissions, external & protocol URLs', () => {
    it('allows loopback audio/images/websockets and blocks frames/objects in CSP', () => {
      expect(RENDERER_CSP).toContain("script-src 'self'")
      expect(RENDERER_CSP).toContain('http://127.0.0.1:*')
      expect(RENDERER_CSP).toContain('ws://127.0.0.1:*')
      expect(RENDERER_CSP).toContain("object-src 'none'")
      expect(RENDERER_CSP).toContain("frame-src 'none'")
    })

    it('rewrites dev renderer origin headers cleanly', () => {
      const dev = 'http://localhost:5174'
      expect(desktopDevelopmentRequestHeaders({ Origin: dev, Accept: '*/*' }, dev)).toEqual({
        Origin: DESKTOP_ORIGIN,
        Accept: '*/*',
      })
      expect(desktopDevelopmentResponseHeaders({ 'Access-Control-Allow-Origin': [DESKTOP_ORIGIN] }, dev)).toEqual({
        'Access-Control-Allow-Origin': [dev],
      })
    })

    it('enforces trusted renderer origins and scoped permissions', () => {
      expect(isTrustedRendererUrl(`${DESKTOP_ORIGIN}/albums/1`)).toBe(true)
      expect(isTrustedRendererUrl('http://localhost:5174/mini.html', 'http://localhost:5174')).toBe(true)
      expect(isTrustedRendererUrl('https://evil.example')).toBe(false)

      expect(desktopPermissionAllowed(DESKTOP_ORIGIN, 'clipboard-sanitized-write')).toBe(true)
      expect(desktopPermissionAllowed(DESKTOP_ORIGIN, 'speaker-selection')).toBe(true)
      expect(desktopPermissionAllowed(DESKTOP_ORIGIN, 'media', ['audio'])).toBe(true)
      expect(desktopPermissionAllowed(DESKTOP_ORIGIN, 'media', ['video'])).toBe(false)
      expect(desktopPermissionAllowed(DESKTOP_ORIGIN, 'geolocation')).toBe(false)
      expect(desktopPermissionAllowed('https://evil.example', 'speaker-selection')).toBe(false)
    })

    it('validates external URLs and rejects dangerous schemes and userinfo', () => {
      expect(validatedExternalUrl('https://github.com/IsaacThoman/squirmy', false)).toBe('https://github.com/IsaacThoman/squirmy')
      expect(validatedExternalUrl('http://127.0.0.1:4747/setup', true)).toBe('http://127.0.0.1:4747/setup')
      expect(validatedExternalUrl('http://192.168.1.10:4747', true)).toBe('http://192.168.1.10:4747/')
      expect(() => validatedExternalUrl('http://127.0.0.1:4747', false)).toThrow()
      expect(() => validatedExternalUrl('http://example.com', true)).toThrow()
      expect(() => validatedExternalUrl('javascript:alert(1)', true)).toThrow()
      expect(() => validatedExternalUrl('file:///etc/passwd', true)).toThrow()
      expect(() => validatedExternalUrl('https://user:pass@example.com', true)).toThrow()
    })

    it('validates squirmy:// protocol routes', () => {
      expect(validatedProtocolUrl('squirmy://auth/sso?code=abc')).toBe('squirmy://auth/sso?code=abc')
      expect(validatedProtocolUrl('squirmy://settings')).toBe('squirmy://settings')
      expect(validatedProtocolUrl('squirmy://pair?code=ABCD')).toBe('squirmy://pair?code=ABCD')
      expect(validatedProtocolUrl('squirmy://connect')).toBe('squirmy://connect')
      expect(validatedProtocolUrl('squirmy://album/0190-abc')).toBe('squirmy://album/0190-abc')
      expect(validatedProtocolUrl('squirmy://artist/123')).toBe('squirmy://artist/123')
      expect(validatedProtocolUrl('squirmy://playlist/456')).toBe('squirmy://playlist/456')
      expect(validatedProtocolUrl('squirmy://track/789')).toBe('squirmy://track/789')
      expect(validatedProtocolUrl('squirmy://mix/daily')).toBe('squirmy://mix/daily')

      expect(() => validatedProtocolUrl('squirmy://auth/other')).toThrow()
      expect(() => validatedProtocolUrl('squirmy://album/')).toThrow()
      expect(() => validatedProtocolUrl('squirmy://album/../secret')).toThrow()
      expect(() => validatedProtocolUrl('squirmy://evil/123')).toThrow()
      expect(() => validatedProtocolUrl('https://squirmy.fm')).toThrow()
    })

    it('sanitizes asset paths and cache headers', () => {
      expect(rendererAssetPath('/assets/index.js')).toBe('assets/index.js')
      expect(rendererAssetPath('/mini.html')).toBe('mini.html')
      expect(rendererAssetPath('/../secret')).toBeNull()
      expect(rendererAssetPath('/%2e%2e/secret')).toBeNull()
      expect(rendererAssetHeaders('/assets/app.js')).toEqual({ 'Cache-Control': 'public, max-age=31536000, immutable' })
      expect(rendererAssetHeaders('/mini.html')).toEqual({ 'Cache-Control': 'no-cache' })
    })
  })
})
