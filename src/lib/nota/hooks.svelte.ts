import { onMount, untrack } from "svelte";
import { animate } from "motion";

export function useMedia(query: string, initial = false) {
  let current = $state(initial);
  onMount(() => {
    const media = matchMedia(query);
    const update = () => {
      current = media.matches;
    };
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  });
  return {
    get current() {
      return current;
    },
  };
}
export const useWide = () => useMedia("(min-width: 900px)");
export const useReducedMotion = () => useMedia("(prefers-reduced-motion: reduce)");
export function useRolling(value: () => number) {
  let current = $state(value());
  const reduce = useReducedMotion();
  $effect(() => {
    const next = value();
    const previous = untrack(() => current);
    if (previous === next) return;
    if (reduce.current) {
      current = next;
      return;
    }
    const controls = animate(previous, next, {
      duration: 0.42,
      ease: [0.23, 1, 0.32, 1],
      onUpdate: (latest) => {
        current = Math.round(latest);
      },
    });
    return () => controls.stop();
  });
  return {
    get current() {
      return current;
    },
  };
}
export function useWidth() {
  let width = $state(0);
  return {
    get width() {
      return width;
    },
    observe(element: HTMLElement) {
      const observer = new ResizeObserver(([entry]) => {
        width = Math.round(entry.contentRect.width);
      });
      observer.observe(element);
      return {
        destroy() {
          observer.disconnect();
        },
      };
    },
  };
}
export function usePreference<T extends string>(
  key: string,
  allowed: readonly T[],
  fallback: T,
  initial: string | null = null,
) {
  let stored = $state(initial);
  onMount(() => {
    try {
      stored = localStorage.getItem(key) ?? initial;
    } catch {}
    const changed = (event: StorageEvent) => {
      if (event.key === key) stored = event.newValue;
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  });
  return {
    get current() {
      return allowed.find((option) => option === stored) ?? fallback;
    },
    set(next: T) {
      stored = next;
      try {
        localStorage.setItem(key, next);
      } catch {}
      document.cookie = `${key}=${next}; path=/; max-age=31536000; samesite=lax`;
    },
  };
}
