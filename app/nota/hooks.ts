"use client";

import { animate, useReducedMotion } from "motion/react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";

const wideQuery = "(min-width: 900px)";

export function useWide() {
  return useSyncExternalStore(
    (change) => {
      const query = matchMedia(wideQuery);
      query.addEventListener("change", change);
      return () => query.removeEventListener("change", change);
    },
    () => matchMedia(wideQuery).matches,
    () => false,
  );
}

// Totals roll to their new value so a fresh payment reads as a change, not a swap.
export function useRolling(value: number) {
  const [shown, setShown] = useState(value);
  const current = useRef(value);
  const reduce = useReducedMotion();
  useEffect(() => {
    if (current.current === value) return;
    const show = (latest: number) => {
      current.current = latest;
      setShown(Math.round(latest));
    };
    if (reduce) return show(value);
    const controls = animate(current.current, value, {
      duration: 0.42,
      ease: [0.23, 1, 0.32, 1],
      onUpdate: show,
    });
    return () => controls.stop();
  }, [value, reduce]);
  return shown;
}

// Charts draw in real pixels so strokes and labels keep their size at every width.
export function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

const changed = new Set<() => void>();

/**
 * A choice kept on this device. The cookie lets the server render it on the first paint;
 * localStorage carries it between tabs.
 */
export function usePreference<T extends string>(
  key: string,
  allowed: readonly T[],
  fallback: T,
  initial: string | null = null,
) {
  const stored = useSyncExternalStore(
    (change) => {
      const onStorage = (event: StorageEvent) => event.key === key && change();
      changed.add(change);
      addEventListener("storage", onStorage);
      return () => {
        changed.delete(change);
        removeEventListener("storage", onStorage);
      };
    },
    () => localStorage.getItem(key),
    () => initial,
  );
  const set = useCallback(
    (next: T) => {
      localStorage.setItem(key, next);
      document.cookie = `${key}=${next}; path=/; max-age=31536000; samesite=lax`;
      for (const change of changed) change();
    },
    [key],
  );
  const value = allowed.find((option) => option === stored) ?? fallback;
  return [value, set] as const;
}
