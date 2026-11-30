import { useEffect, useState } from 'react';
import { trackListWaitMs } from '../data/albums';

/** True once an album page has waited `trackListWaitMs` for the songs of the album `id`, as on web. Phone and TV alike. */
export function useOverdue(awaiting: boolean, id: string): boolean {
  const [overdue, setOverdue] = useState<string | null>(null);
  useEffect(() => {
    if (!awaiting) return;
    const timer = setTimeout(() => setOverdue(id), trackListWaitMs);
    return () => clearTimeout(timer);
  }, [awaiting, id]);
  return awaiting && overdue === id;
}
