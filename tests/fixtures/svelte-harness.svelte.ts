import { flushSync, mount as mountComponent, tick, unmount, type Component } from "svelte";
import SvelteHost from "./SvelteHost.svelte";

type View = { component: Component<Record<string, unknown>>; props: Record<string, unknown> };
export const navigation = $state({ url: new URL("http://localhost/"), state: {} });
export const page = {
  get url() {
    return navigation.url;
  },
  get shallow() {
    return { url: navigation.url };
  },
  get state() {
    return navigation.state;
  },
};
export function syncLocation() {
  navigation.url = new URL(window.location.href);
  navigation.state = window.history.state ?? {};
}
export async function goto(url: string | URL, options: { replace?: boolean; state?: object } = {}) {
  window.history[options.replace ? "replaceState" : "pushState"](options.state ?? {}, "", url);
  syncLocation();
  await tick();
}
function eraseProps<P extends Record<string, unknown>>(component: Component<P>): View["component"] {
  return component as View["component"];
}
export function createElement<P extends Record<string, unknown>>(
  component: Component<P>,
  ...args: Record<string, never> extends P ? [props?: P] : [props: P]
): View {
  const [props] = args;
  const next: Record<string, unknown> = { ...props };
  if (typeof next.live === "object" && next.live !== null) next.live = new Proxy(next.live, {});
  return { component: eraseProps(component), props: next };
}
export async function act(action: () => unknown | Promise<unknown>) {
  await action();
  syncLocation();
  flushSync();
  await tick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  flushSync();
}
export function createRoot(target: HTMLElement) {
  let view = $state.raw<View | null>(null);
  let instance: ReturnType<typeof mountComponent> | null = null;
  const traversed = () => {
    syncLocation();
  };
  window.addEventListener("popstate", traversed);
  return {
    render(next: View | null) {
      syncLocation();
      if (!instance)
        instance = mountComponent(SvelteHost, {
          target,
          props: {
            get view() {
              return view;
            },
          },
        });
      view = next ? { ...next, props: { ...next.props } } : null;
    },
    async unmount() {
      window.removeEventListener("popstate", traversed);
      if (instance) await unmount(instance);
      instance = null;
      view = null;
    },
  };
}
export type Root = ReturnType<typeof createRoot>;
