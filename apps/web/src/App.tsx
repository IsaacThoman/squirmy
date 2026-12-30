import { DesktopTrackRoute } from '@/desktop/DesktopTrackRoute'
import { isDesktopRuntime } from '@/lib/desktop'
import { lazy, Suspense, type ReactNode } from 'react'
import { Navigate, Route, Routes } from 'react-router'
import { AdminOnly, Bootstrap, NativeOnly, RequireSetup, SignedInOnly, SignedOutOnly } from '@/auth/guards'
import { SplashView } from '@/components/auth/AuthShell'
import { Page } from '@/components/layout/Page'
import { Spinner } from '@/components/ui/feedback'
import { useOffline, useOfflineDownloads } from '@/offline/context'
import { HomePage, LibraryRedirect, NotFoundPage } from '@/pages/home'
import { SettingsRoute, ShellPage } from '@/pages/shell'

// Route pages are split into separate downloads so initial Home boot stays small.
const AlbumPage = lazy(() => import('@/pages/music/album').then(module => ({ default: module.AlbumPage })))
const artist = <K extends keyof typeof import('@/pages/music/artist')>(name: K) => lazy(() => import('@/pages/music/artist').then(module => ({ default: module[name] })))
const ArtistPage = artist('ArtistPage')
const ArtistReleasesPage = artist('ArtistReleasesPage')
const ArtistSongsPage = artist('ArtistSongsPage')
const mix = <K extends keyof typeof import('@/pages/music/mix')>(name: K) => lazy(() => import('@/pages/music/mix').then(module => ({ default: module[name] })))
const MixPage = mix('MixPage')
const PresetMixPage = mix('PresetMixPage')
const SimilarMixPage = mix('SimilarMixPage')
const HomeSongsPage = mix('HomeSongsPage')
const playlist = <K extends keyof typeof import('@/pages/music/playlist')>(name: K) => lazy(() => import('@/pages/music/playlist').then(module => ({ default: module[name] })))
const PlaylistPage = playlist('PlaylistPage')
const LikedPage = playlist('LikedPage')
const library = <K extends keyof typeof import('@/pages/music/library')>(name: K) => lazy(() => import('@/pages/music/library').then(module => ({ default: module[name] })))
const LibraryPage = library('LibraryPage')
const CollectionPage = library('CollectionPage')
const SearchPage = lazy(() => import('@/pages/music/search').then(module => ({ default: module.SearchPage })))
const GenrePage = lazy(() => import('@/pages/music/genre').then(module => ({ default: module.GenrePage })))
const WantlistPage = lazy(() => import('@/pages/music/wantlist').then(module => ({ default: module.WantlistPage })))
const ListeningPage = lazy(() => import('@/pages/listening').then(module => ({ default: module.ListeningPage })))
const DownloadsPage = lazy(() => import('@/pages/downloads').then(module => ({ default: module.DownloadsPage })))

// Sign-in, setup, pairing and jam pages are separate downloads so the first Home paint stays small.
const account = <K extends keyof typeof import('@/pages/account')>(name: K) => lazy(() => import('@/pages/account').then(module => ({ default: module[name] })))
const LoginPage = account('LoginPage')
const PendingPage = account('PendingPage')
const SetupPage = account('SetupPage')
const SignupPage = account('SignupPage')
const PairPage = lazy(() => import('@/pages/pair').then(module => ({ default: module.PairPage })))
const JoinJamPage = lazy(() => import('@/pages/jam').then(module => ({ default: module.JoinJamPage })))

// Admin, import and developer pages are separate downloads; most visits never open them.
const admin = (name: keyof typeof import('@/pages/admin')) => lazy(() => import('@/pages/admin').then(module => ({ default: module[name] })))
const AdminLayout = admin('AdminLayout')
const AdminLibraryPage = admin('AdminLibraryPage')
const AdminReviewsPage = admin('AdminReviewsPage')
const AdminDuplicatesPage = admin('AdminDuplicatesPage')
const AdminFileHealthPage = admin('AdminFileHealthPage')
const AdminOrganizePage = admin('AdminOrganizePage')
const AdminSearchIndexPage = admin('AdminSearchIndexPage')
const AdminUsersPage = admin('AdminUsersPage')
const AdminProvidersPage = admin('AdminProvidersPage')
const AdminSettingsPage = admin('AdminSettingsPage')
const AdminSharingPage = admin('AdminSharingPage')
const AdminConnectPage = admin('AdminConnectPage')
const AdminIntegrationsPage = admin('AdminIntegrationsPage')
const AdminJobsPage = admin('AdminJobsPage')
const AdminHostPage = admin('AdminHostPage')
const AdminBackupsPage = admin('AdminBackupsPage')
const AdminLogsPage = admin('AdminLogsPage')
const imports = (name: keyof typeof import('@/pages/imports')) => lazy(() => import('@/pages/imports').then(module => ({ default: module[name] })))
const ImportsPage = imports('ImportsPage')
const ImportPage = imports('ImportPage')
const uploads = (name: keyof typeof import('@/pages/uploads')) => lazy(() => import('@/pages/uploads').then(module => ({ default: module[name] })))
const UploadsPage = uploads('UploadsPage')
// Public share pages: a download of their own, for visitors who never open the app.
const SharePage = lazy(() => import('@/pages/share').then(module => ({ default: module.SharePage })))
const AdminUploadsPage = uploads('AdminUploadsPage')
// The developer pages run on fixtures, which production builds leave out.
const dev = import.meta.env.DEV && {
  KitchenSinkPage: lazy(() => import('@/pages/KitchenSink').then(module => ({ default: module.KitchenSinkPage }))),
  EnginePage: lazy(() => import('@/pages/dev-engine').then(module => ({ default: module.EnginePage }))),
}

function Loading({ children }: { children: ReactNode }) {
  return <Suspense fallback={<Page className="flex justify-center pt-24"><Spinner /></Page>}>{children}</Suspense>
}

function FullScreenLoading({ children }: { children: ReactNode }) {
  return <Suspense fallback={<SplashView />}>{children}</Suspense>
}

function HomeRoute() {
  const offline = useOffline()
  const downloads = useOfflineDownloads()
  return offline && downloads ? <Navigate to="/downloads" replace /> : <HomePage />
}

export const JAM_PATH = '/jam/:id'

export function AppRoutes() {
  return (
    <Routes>
      {/* For anyone with the link: no session, no setup check, nothing of the signed-in app. */}
      <Route path={JAM_PATH} element={<Loading><JoinJamPage /></Loading>} />
      <Route path="/s/:token" element={<Loading><SharePage /></Loading>} />
      <Route element={<Bootstrap />}>
        <Route path="/setup" element={<FullScreenLoading><SetupPage step="account" /></FullScreenLoading>} />
        <Route path="/setup/library" element={<FullScreenLoading><SetupPage step="library" /></FullScreenLoading>} />
        <Route path="/setup/done" element={<FullScreenLoading><SetupPage step="done" /></FullScreenLoading>} />
        <Route element={<RequireSetup />}>
          <Route element={<SignedOutOnly />}>
            <Route path="/login" element={<FullScreenLoading><LoginPage /></FullScreenLoading>} />
            <Route path="/signup" element={<FullScreenLoading><SignupPage /></FullScreenLoading>} />
          </Route>
          <Route element={<SignedInOnly pending={<FullScreenLoading><PendingPage /></FullScreenLoading>} />}>
            <Route path="/pair" element={<NativeOnly><FullScreenLoading><PairPage /></FullScreenLoading></NativeOnly>} />
            <Route element={<ShellPage />}>
              <Route index element={<HomeRoute />} />
              <Route path="downloads" element={<Loading><DownloadsPage /></Loading>} />
              <Route path="search" element={<Loading><SearchPage /></Loading>} />
              <Route path="search/genre/:genre" element={<Loading><GenrePage /></Loading>} />
              <Route path="library" element={<Loading><LibraryPage /></Loading>} />
              {/* The list pages from before the combined Library, kept for links and bookmarks. */}
              <Route path="library/albums" element={<LibraryRedirect filter="albums" />} />
              <Route path="library/artists" element={<LibraryRedirect filter="artists" />} />
              <Route path="library/songs" element={<LibraryRedirect filter="songs" />} />
              <Route path="library/playlists" element={<LibraryRedirect filter="playlists" />} />
              <Route path="collection" element={<Loading><CollectionPage /></Loading>} />
              <Route path="liked" element={<Loading><LikedPage /></Loading>} />
              <Route path="home/:section" element={<Loading><HomeSongsPage /></Loading>} />
              <Route path="wantlist" element={<NativeOnly><Loading><WantlistPage /></Loading></NativeOnly>} />
              {isDesktopRuntime() && <Route path="track/:id" element={<DesktopTrackRoute />} />}
              <Route path="album/:id" element={<Loading><AlbumPage /></Loading>} />
              <Route path="artist/:id" element={<Loading><ArtistPage /></Loading>} />
              <Route path="artist/:id/songs/:kind" element={<Loading><ArtistSongsPage /></Loading>} />
              <Route path="artist/:id/releases/:section" element={<Loading><ArtistReleasesPage /></Loading>} />
              <Route path="playlist/:id" element={<Loading><PlaylistPage /></Loading>} />
              <Route path="mix/preset/:slug" element={<NativeOnly><Loading><PresetMixPage /></Loading></NativeOnly>} />
              <Route path="mix/:id" element={<NativeOnly><Loading><MixPage /></Loading></NativeOnly>} />
              <Route path="similar/track/:id" element={<Loading><SimilarMixPage type="track" /></Loading>} />
              <Route path="similar/album/:id" element={<Loading><SimilarMixPage type="album" /></Loading>} />
              <Route path="similar/artist/:id" element={<Loading><SimilarMixPage type="artist" /></Loading>} />
              <Route path="settings" element={<SettingsRoute />} />
              <Route path="settings/:section" element={<SettingsRoute />} />
              <Route path="imports" element={<NativeOnly><Loading><ImportsPage /></Loading></NativeOnly>} />
              <Route path="imports/:id" element={<NativeOnly><Loading><ImportPage /></Loading></NativeOnly>} />
              <Route path="listening" element={<NativeOnly><Loading><ListeningPage /></Loading></NativeOnly>} />
              <Route path="uploads" element={<NativeOnly><Loading><UploadsPage /></Loading></NativeOnly>} />
              <Route path="admin" element={<AdminOnly />}>
                <Route element={<Loading><AdminLayout /></Loading>}>
                  <Route index element={<Navigate to="/admin/library" replace />} />
                  <Route path="library" element={<Loading><AdminLibraryPage /></Loading>} />
                  <Route path="uploads" element={<Loading><AdminUploadsPage /></Loading>} />
                  <Route path="reviews" element={<Loading><AdminReviewsPage /></Loading>} />
                  <Route path="duplicates" element={<Loading><AdminDuplicatesPage /></Loading>} />
                  <Route path="file-health" element={<Loading><AdminFileHealthPage /></Loading>} />
                  <Route path="organize" element={<Loading><AdminOrganizePage /></Loading>} />
                  <Route path="search-index" element={<Loading><AdminSearchIndexPage /></Loading>} />
                  <Route path="users" element={<Loading><AdminUsersPage /></Loading>} />
                  <Route path="providers" element={<Loading><AdminProvidersPage /></Loading>} />
                  <Route path="sharing" element={<Loading><AdminSharingPage /></Loading>} />
                  <Route path="connect" element={<Loading><AdminConnectPage /></Loading>} />
                  <Route path="settings" element={<Loading><AdminSettingsPage /></Loading>} />
                  <Route path="integrations" element={<Loading><AdminIntegrationsPage /></Loading>} />
                  <Route path="jobs" element={<Loading><AdminJobsPage /></Loading>} />
                  <Route path="host" element={<Loading><AdminHostPage /></Loading>} />
                  <Route path="backups" element={<Loading><AdminBackupsPage /></Loading>} />
                  <Route path="logs" element={<Loading><AdminLogsPage /></Loading>} />
                </Route>
              </Route>
              {dev && <Route path="dev/kitchen-sink" element={<Loading><dev.KitchenSinkPage /></Loading>} />}
              {dev && <Route path="dev/engine" element={<Loading><dev.EnginePage /></Loading>} />}
              <Route path="*" element={<NotFoundPage />} />
            </Route>
          </Route>
        </Route>
      </Route>
    </Routes>
  )
}
