import {
  Archive, Briefcase, ChevronDown, Copy, FolderCog, HeartPulse, Library, Link2, ListChecks, Package, Plug, QrCode, ScrollText, Search, Server, SlidersHorizontal, Upload, Users,
  type LucideIcon,
} from 'lucide-react'
import { type ReactNode } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router'
import { Page, PageHeader } from '@/components/layout/Page'
import { DropdownMenu, type MenuEntry } from '@/components/ui/menu'
import { cn } from '@/lib/utils'

type AdminSection = {
  to: string
  label: string
  icon: LucideIcon
}

type AdminGroup = {
  id: string
  label: string
  supervisedOnly?: boolean
  items: AdminSection[]
}

const adminGroups: AdminGroup[] = [
  {
    id: 'music-library',
    label: 'Music & Library',
    items: [
      { to: '/admin/library', label: 'Library', icon: Library },
      { to: '/admin/uploads', label: 'Uploads', icon: Upload },
      { to: '/admin/reviews', label: 'Review queue', icon: ListChecks },
      { to: '/admin/organize', label: 'Organize', icon: FolderCog },
      { to: '/admin/duplicates', label: 'Duplicates & quality', icon: Copy },
      { to: '/admin/file-health', label: 'File health', icon: HeartPulse },
      { to: '/admin/search-index', label: 'Search index', icon: Search },
      { to: '/admin/providers', label: 'Providers', icon: Package },
    ],
  },
  {
    id: 'people-access',
    label: 'People & Access',
    items: [
      { to: '/admin/users', label: 'Users', icon: Users },
      { to: '/admin/sharing', label: 'Sharing', icon: Link2 },
      { to: '/admin/connect', label: 'Connect & Remote', icon: QrCode },
    ],
  },
  {
    id: 'server',
    label: 'Server',
    items: [
      { to: '/admin/settings', label: 'Server settings', icon: SlidersHorizontal },
      { to: '/admin/integrations', label: 'Integrations', icon: Plug },
      { to: '/admin/jobs', label: 'Jobs', icon: Briefcase },
    ],
  },
  {
    id: 'desktop-host',
    label: 'Desktop Host',
    supervisedOnly: true,
    items: [
      { to: '/admin/host', label: 'Host & runtime', icon: Server },
      { to: '/admin/backups', label: 'Backups', icon: Archive },
      { to: '/admin/logs', label: 'Logs', icon: ScrollText },
    ],
  },
]

type Counts = Record<string, number | undefined>

type AdminLayoutProps = {
  counts?: Counts
  version?: string
  supervised?: boolean
}

function visibleGroups(supervised: boolean): AdminGroup[] {
  return adminGroups.filter(group => !group.supervisedOnly || supervised)
}

function findActiveSection(groups: AdminGroup[], pathname: string): { group: AdminGroup; section: AdminSection } {
  for (const group of groups) {
    for (const section of group.items) {
      if (pathname === section.to || pathname.startsWith(`${section.to}/`)) return { group, section }
    }
  }
  return { group: groups[0]!, section: groups[0]!.items[0]! }
}

/**
 * The admin frame: a categorized sticky navigation rail on desktop, and a compact grouped
 * section switcher in the page header on narrower viewports.
 */
export function AdminLayout({ counts, version, supervised = false }: AdminLayoutProps) {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const groups = visibleGroups(supervised)
  const { group: activeGroup, section: activeSection } = findActiveSection(groups, pathname)
  const totalCount = groups.reduce(
    (sum, group) => sum + group.items.reduce((groupSum, item) => groupSum + (counts?.[item.to] ?? 0), 0),
    0,
  )

  const mobileEntries: MenuEntry[] = groups.flatMap((group, groupIndex) => {
    const entries: MenuEntry[] = []
    if (groupIndex > 0) entries.push({ kind: 'separator' })
    entries.push({ kind: 'label', label: group.label })
    for (const item of group.items) {
      const count = counts?.[item.to]
      entries.push({
        label: count ? `${item.label} (${count})` : item.label,
        icon: <item.icon />,
        checked: item.to === activeSection.to,
        onSelect: () => { void navigate(item.to) },
      })
    }
    return entries
  })

  const ActiveIcon = activeSection.icon

  return (
    <div className="flex min-h-full flex-col lg:flex-row">
      <PageHeader title="Admin" controls="end" className="lg:hidden">
        <DropdownMenu
          align="end"
          contentClassName="w-60"
          entries={mobileEntries}
          trigger={(
            <button
              type="button"
              aria-label={`Admin section: ${activeSection.label}`}
              className="inline-flex h-8 pointer-coarse:h-11 max-w-full items-center gap-2 rounded-md border bg-background px-2.5 text-sm font-medium text-foreground shadow-xs outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent"
            >
              <ActiveIcon aria-hidden className="size-4 shrink-0 text-primary" />
              <span className="min-w-0 truncate">
                <span className="hidden text-xs font-normal text-muted-foreground sm:inline">{activeGroup.label} / </span>
                {activeSection.label}
              </span>
              {totalCount > 0 && (
                <>
                  <Count value={totalCount} />
                  <span className="sr-only">, {totalCount} open</span>
                </>
              )}
              <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            </button>
          )}
        />
      </PageHeader>

      <aside className="hidden lg:sticky lg:top-0 lg:flex lg:max-h-[calc(100dvh-var(--player-height,0px))] lg:min-h-[calc(100dvh-var(--player-height,0px))] lg:w-56 lg:shrink-0 lg:flex-col lg:self-start lg:border-r lg:bg-background/60">
        <div className="flex h-12 shrink-0 items-center border-b px-4">
          <p className="text-sm font-semibold tracking-tight">Admin</p>
        </div>
        <nav aria-label="Admin sections" className="flex-1 space-y-5 overflow-y-auto px-2.5 py-4">
          {groups.map(group => (
            <div key={group.id}>
              <h2 className="px-2.5 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/80">
                {group.label}
              </h2>
              <ul className="space-y-0.5">
                {group.items.map(item => {
                  const Icon = item.icon
                  const count = counts?.[item.to]
                  return (
                    <li key={item.to}>
                      <NavLink
                        to={item.to}
                        className={cn(
                          'relative flex h-8 pointer-coarse:h-11 items-center gap-2.5 rounded-lg px-2.5 text-sm text-muted-foreground outline-none transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-accent aria-[current=page]:font-medium aria-[current=page]:text-foreground',
                          'before:absolute before:inset-y-1.5 before:left-0 before:w-[3px] before:rounded-full before:bg-primary before:opacity-0 aria-[current=page]:before:opacity-100 aria-[current=page]:[&_svg]:text-primary',
                        )}
                      >
                        <Icon aria-hidden className="size-4 shrink-0" />
                        <span className="min-w-0 flex-1 truncate">{item.label}</span>
                        {count ? (
                          <>
                            <Count value={count} />
                            <span className="sr-only">, {count} open</span>
                          </>
                        ) : null}
                      </NavLink>
                    </li>
                  )
                })}
              </ul>
            </div>
          ))}
        </nav>
        {version && (
          <p className="shrink-0 border-t px-4 py-3 text-xs text-muted-foreground">Squirmy {version}</p>
        )}
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <Page className="max-w-5xl flex-1"><Outlet /></Page>
        {version && (
          <p className="mx-auto w-full max-w-5xl px-(--gutter) pb-6 text-xs text-muted-foreground lg:hidden">Squirmy {version}</p>
        )}
      </div>
    </div>
  )
}

/** The small number beside a section, such as open reviews. */
function Count({ value }: { value: number }) {
  return <span aria-hidden className="min-w-4 rounded-full bg-primary px-1 text-center text-[11px] font-medium leading-4 tabular text-primary-foreground">{value > 99 ? '99+' : value}</span>
}

/** The top of an admin page: what it is for, and its main actions. */
export function AdminHeader({ title, description, children }: { title: string; description?: ReactNode; children?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        {description && <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{description}</p>}
      </div>
      {children && <div className="flex flex-wrap gap-2">{children}</div>}
    </div>
  )
}

/** A number with a label, for the top of admin pages. */
export function Stat({ label, value, detail }: { label: string; value: string; detail?: ReactNode }) {
  return (
    <div className="rounded-xl border bg-card p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular tracking-tight">{value}</p>
      {detail && <div className="mt-0.5 text-xs text-muted-foreground">{detail}</div>}
    </div>
  )
}

/** Kept here for the admin pages that import it; it lives with the other dialog parts. */
export { DialogForm } from '@/components/ui/dialog'
