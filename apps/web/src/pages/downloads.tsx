import { useSearchParams } from 'react-router'
import { Page, PageTitle } from '@/components/layout/Page'
import { usePageTitle } from '@/lib/document-title'
import { useUrlDraft } from '@/lib/use-url-draft'
import { DownloadsPanel } from '@/offline/DownloadsPanel'

export function DownloadsPage() {
  usePageTitle('Downloads')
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
