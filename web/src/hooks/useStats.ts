import { useCallback, useEffect, useState } from 'react';
import type { StatsResponse } from '@shared/api-types';
import { api, isAbortError } from '../api';

export interface StatsState {
  data: StatsResponse | null;
  loading: boolean;
  error: unknown;
  retry: () => void;
}

/** Loads /api/stats once (and on retry). */
export function useStats(): StatsState {
  const [data, setData] = useState<StatsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    api
      .stats(controller.signal)
      .then((res) => {
        setData(res);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (isAbortError(err)) return;
        setError(err);
        setLoading(false);
      });
    return () => controller.abort();
  }, [nonce]);

  const retry = useCallback(() => setNonce((n) => n + 1), []);
  return { data, loading, error, retry };
}
