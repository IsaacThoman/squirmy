import { existsSync } from 'node:fs'
import { defineConfig, type HeadConfig } from 'vitepress'

const repository = 'https://github.com/IsaacThoman/squirmy'
// GitHub Pages serves a project site under /<repository>/ unless a custom domain is set.
const rawBase = process.env.DOCS_BASE ?? '/'
const base = (rawBase.endsWith('/') ? rawBase : `${rawBase}/`).replace(/^\/+/, '/')
const hostname = process.env.DOCS_HOSTNAME?.trim().replace(/\/+$/, '')
// Docker builds omit .git to keep the context small; VitePress shells out to git when enabled.
const hasGit = existsSync(new URL('../../.git', import.meta.url))

const sidebar = [
  {
    text: 'Get started',
    items: [
      { text: 'Welcome', link: '/' },
      { text: 'Install Squirmy Server', link: '/server/desktop' },
      { text: 'Install with Docker', link: '/server/quick-start' },
      { text: 'Troubleshooting', link: '/server/troubleshooting' },
      { text: 'Privacy policy', link: '/privacy' },
    ],
  },
  {
    text: 'Listen',
    items: [
      { text: 'Desktop app', link: '/use/desktop' },
      { text: 'Web app', link: '/use/web' },
      { text: 'iPhone and iPad', link: '/use/ios' },
      { text: 'Android', link: '/use/android' },
      { text: 'Apple TV', link: '/use/apple-tv' },
      { text: 'Apple Watch', link: '/use/watch' },
      { text: 'Playback and devices', link: '/server/playback' },
    ],
  },
  {
    text: 'Your music',
    items: [
      { text: 'Your library', link: '/server/library' },
      { text: 'Add and organize music', link: '/server/adding-music' },
      { text: 'Share music', link: '/use/sharing' },
    ],
  },
  {
    text: 'Run a server',
    collapsed: true,
    items: [
      { text: 'Users and permissions', link: '/server/users' },
      { text: 'Sign-in and security', link: '/server/authentication' },
      { text: 'Remote access', link: '/server/relay' },
      { text: 'HTTPS and reverse proxies', link: '/server/reverse-proxy' },
      { text: 'Back up and restore', link: '/server/backup' },
      { text: 'Metadata and privacy', link: '/server/metadata-and-privacy' },
      { text: 'Configuration', link: '/server/configuration' },
    ],
  },
  {
    text: 'Apps and integrations',
    collapsed: true,
    items: [
      { text: 'Other music servers', link: '/other-music-servers' },
      { text: 'Subsonic apps', link: '/server/subsonic' },
      { text: 'Set up a speaker', link: '/server/speaker' },
      { text: 'Scrobbling and integrations', link: '/server/integrations' },
      { text: 'Music providers', link: '/server/acquisition' },
    ],
  },
]

const head: HeadConfig[] = [
  ['link', { rel: 'icon', sizes: '16x16 32x32 48x48', href: `${base}favicon.ico` }],
  ['link', { rel: 'apple-touch-icon', href: `${base}apple-touch-icon.png` }],
  ['meta', { name: 'theme-color', media: '(prefers-color-scheme: light)', content: '#ffffff' }],
  ['meta', { name: 'theme-color', media: '(prefers-color-scheme: dark)', content: '#141416' }],
  ['meta', { property: 'og:type', content: 'website' }],
  ['meta', { property: 'og:site_name', content: 'Squirmy Docs' }],
]

if (hostname) {
  head.push(['meta', { property: 'og:image', content: `${hostname}/apple-touch-icon.png` }])
}

export default defineConfig({
  lang: 'en-US',
  title: 'Squirmy Docs',
  titleTemplate: ':title · Squirmy Docs',
  description:
    'A self-hosted music server with modern apps for macOS, Windows, iOS, Android, Apple TV, Apple Watch, and web.',
  base,
  cleanUrls: true,
  lastUpdated: hasGit,
  // Keep internal engineering and design docs in git, out of the public docs site and search.
  srcExclude: [
    'android-design.md',
    'architecture.md',
    'audio-engine.md',
    'detached-playback-ui.md',
    'ios-design.md',
    'local-search-index.md',
    'plan.md',
    'provider-protocol.md',
    'roadmap.md',
    'tray-and-relay.md',
  ],
  // Dead links fail the build, so a broken link fails CI.
  ignoreDeadLinks: false,
  // Trailing slash preserves any path prefix (e.g. GitHub Pages /<repo>/) when sitemap resolves relative page URLs.
  ...(hostname ? { sitemap: { hostname: `${hostname}/` } } : {}),
  head,
  themeConfig: {
    logo: '/squirmy-mark.png',
    siteTitle: 'Squirmy Docs',
    sidebar,
    search: {
      provider: 'local',
    },
    socialLinks: [{ icon: 'github', link: repository }],
    editLink: {
      pattern: `${repository}/edit/dev/docs/:path`,
      text: 'Edit this page on GitHub',
    },
    footer: {
      message: 'Squirmy documentation is open source.',
      copyright: 'Squirmy',
    },
    outline: { level: 2 },
  },
})
