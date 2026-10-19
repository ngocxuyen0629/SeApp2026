import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'

/** New page → start at the top. Hash links (#section) and query-only changes keep their position. */
export function ScrollToTop() {
  const { pathname, hash } = useLocation()
  useEffect(() => { if (!hash) window.scrollTo(0, 0) }, [pathname]) // eslint-disable-line react-hooks/exhaustive-deps
  return null
}
