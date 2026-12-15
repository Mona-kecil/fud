import { onMount, untrack } from "svelte";
import { animate } from "motion";

function useMedia(query: string, initial = false) {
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
      // Both charts change height with width. Write outside the observer's layout pass.
      let frame: number;
      const observer = new ResizeObserver(([entry]) => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => (width = Math.round(entry.contentRect.width)));
      });
      observer.observe(element);
      return {
        destroy() {
          cancelAnimationFrame(frame);
          observer.disconnect();
        },
      };
    },
  };
}
