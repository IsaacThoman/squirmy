import { useSearchParams } from 'react-router'
import { BrowseHeader, Page } from '@/components/layout/Page'
import { useUrlDraft } from '@/lib/use-url-draft'
import { DownloadsPanel } from '@/offline/DownloadsPanel'

export function DownloadsPage() {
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
    <>
      <BrowseHeader title="Downloads" />
      <Page className="max-w-3xl pt-3 md:pt-5">
        <DownloadsPanel search={{ query, onQueryChange }} />
      </Page>
    </>
  )
}
