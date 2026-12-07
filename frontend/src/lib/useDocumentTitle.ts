import { useEffect } from 'react';

/** Sets the browser tab title while the calling component is mounted. */
export function useDocumentTitle(title: string | null): void {
  useEffect(() => {
    // null: leave the title to the page this view is embedded in
    if (title === null) return
    const previous = document.title;
    document.title = title;
    return () => {
      document.title = previous;
    };
  }, [title]);
}
