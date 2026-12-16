import { lazy, Suspense, type ReactNode } from 'react'
import { Navigate, Route, Routes, useSearchParams } from 'react-router'
import { AdminOnly, Bootstrap, NativeOnly, RequireSetup, SignedInOnly, SignedOutOnly } from '@/auth/guards'
import { SplashView } from '@/components/auth/AuthShell'
import { Page, PageTitle } from '@/components/layout/Page'
import { Spinner } from '@/components/ui/feedback'
import { useUrlDraft } from '@/lib/use-url-draft'
import { useOffline, useOfflineDownloads } from '@/offline/context'
import { DownloadsPanel } from '@/offline/DownloadsPanel'
import { HomePage, LibraryRedirect, NotFoundPage } from '@/pages/home'
import {
  AlbumPage, ArtistPage, ArtistReleasesPage, ArtistSongsPage, CollectionPage, GenrePage, HomeSongsPage, LibraryPage, LikedPage, MixPage, PlaylistPage, SearchPage, SimilarMixPage, WantlistPage,
} from '@/pages/music'
import { SettingsRoute, ShellPage } from '@/pages/shell'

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

function DownloadsPage() {
  const [params, setParams] = useSearchParams()
  const [query, setDraft] = useUrlDraft(params.get('q') ?? '')
  const onQueryChange = (value: string) => {
    setDraft(value)
    const next = new URLSearchParams(params)
    if (value) next.set('q', value)
    else next.delete('q')
    setParams(next, { replace: true })
  }
  return (
    <Page className="max-w-3xl space-y-4 pt-14 md:pt-8">
      <PageTitle>Downloads</PageTitle>
      <DownloadsPanel search={{ query, onQueryChange }} />
    </Page>
  )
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
          <Route path="/pair" element={<NativeOnly><FullScreenLoading><PairPage /></FullScreenLoading></NativeOnly>} />
          <Route element={<SignedInOnly pending={<FullScreenLoading><PendingPage /></FullScreenLoading>} />}>
            <Route element={<ShellPage />}>
              <Route index element={<HomeRoute />} />
              <Route path="downloads" element={<DownloadsPage />} />
              <Route path="search" element={<SearchPage />} />
              <Route path="search/genre/:genre" element={<GenrePage />} />
              <Route path="library" element={<LibraryPage />} />
              {/* The list pages from before the combined Library, kept for links and bookmarks. */}
              <Route path="library/albums" element={<LibraryRedirect filter="albums" />} />
              <Route path="library/artists" element={<LibraryRedirect filter="artists" />} />
              <Route path="library/songs" element={<LibraryRedirect filter="songs" />} />
              <Route path="library/playlists" element={<LibraryRedirect filter="playlists" />} />
              <Route path="collection" element={<CollectionPage />} />
              <Route path="liked" element={<LikedPage />} />
              <Route path="home/:section" element={<HomeSongsPage />} />
              <Route path="wantlist" element={<NativeOnly><WantlistPage /></NativeOnly>} />
              <Route path="album/:id" element={<AlbumPage />} />
              <Route path="artist/:id" element={<ArtistPage />} />
              <Route path="artist/:id/songs/:kind" element={<ArtistSongsPage />} />
              <Route path="artist/:id/releases/:section" element={<ArtistReleasesPage />} />
              <Route path="playlist/:id" element={<PlaylistPage />} />
              <Route path="mix/:id" element={<NativeOnly><MixPage /></NativeOnly>} />
              <Route path="similar/track/:id" element={<SimilarMixPage type="track" />} />
              <Route path="similar/album/:id" element={<SimilarMixPage type="album" />} />
              <Route path="similar/artist/:id" element={<SimilarMixPage type="artist" />} />
              <Route path="settings" element={<SettingsRoute />} />
              <Route path="settings/:section" element={<SettingsRoute />} />
              <Route path="imports" element={<NativeOnly><Loading><ImportsPage /></Loading></NativeOnly>} />
              <Route path="imports/:id" element={<NativeOnly><Loading><ImportPage /></Loading></NativeOnly>} />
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
