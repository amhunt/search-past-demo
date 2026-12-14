import { useCallback, useMemo, useState } from 'react';

export interface NameStore {
  names: Readonly<Record<string, string>>;
  get: (key: string) => string | undefined;
  /** Merge labels; only triggers a re-render when something actually changed. */
  remember: (entries: Iterable<readonly [string, string]>) => void;
}

/**
 * The URL only carries party keys / chat ids; the labels for chips come from whatever responses we have seen
 * (autocomplete, stats, search hits, context). This is the in-memory cache of those labels.
 */
export function useNameStore(): NameStore {
  const [names, setNames] = useState<Record<string, string>>({});

  const remember = useCallback((entries: Iterable<readonly [string, string]>) => {
    setNames((prev) => {
      let next: Record<string, string> | null = null;
      for (const [key, label] of entries) {
        if (!label || prev[key] === label) continue;
        next ??= { ...prev };
        next[key] = label;
      }
      return next ?? prev;
    });
  }, []);

  return useMemo(() => ({ names, get: (key: string) => names[key], remember }), [names, remember]);
}
