import { useEffect, useRef, type RefObject } from 'react';

/** A ref that always holds the latest value — lets stable callbacks read fresh state without re-subscribing. */
export function useLatest<T>(value: T): RefObject<T> {
  const ref = useRef<T>(value);
  useEffect(() => {
    ref.current = value;
  });
  return ref;
}
