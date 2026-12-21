import { useState, useEffect } from 'react'
import { Navigate, useParams } from 'react-router'
import { useApi } from '@/api/services'

/** Tracks have no standalone page. Open the album, or search for an unfiled track. */
export function DesktopTrackRoute() {
  const api = useApi()
  const { id } = useParams()
  const [path, setPath] = useState('')
  useEffect(() => {
    let live = true
    void api.catalog.track(id!).then(track => {
      if (live) setPath(track.album ? '/album/' + track.album.id : '/search?q=' + encodeURIComponent(track.title))
    }, () => { if (live) setPath('/search') })
    return () => { live = false }
  }, [api, id])
  return path ? <Navigate replace to={path} /> : null
}

