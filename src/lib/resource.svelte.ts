import type { Loaded } from "./bootstrap";
import { read, ReadAuthError, ReadServerError, ReadTransportError } from "../../app/data";
import { clearSnapshots } from "../../app/snapshot";

type Snapshot<T> = {
  fetch?: (path: string, previous?: T) => Promise<T>;
  read: (path: string) => Promise<T | undefined>;
  save: (path: string, data: T) => Promise<void>;
};

export function createResource<T>(
  initialPath: string | null,
  initial?: Loaded<T>,
  snapshot?: Snapshot<T>,
) {
  let path = $state(initialPath);
  let revision = 0;
  let data = $state<T | null | undefined>(
    initial?.kind === "ready" ? initial.data : initial ? null : undefined,
  );
  let failed = $state(initial?.kind === "unavailable");
  let loading = $state(false);
  let authFailed = $state(initial?.kind === "unavailable" && initial.reason === "auth");
  let fromSnapshot = $state(false);
  let request = 0;
  let disposed = false;
  const cache = new Map<string, T>();
  if (initialPath && initial?.kind === "ready") cache.set(initialPath, initial.data);

  async function load(fallback?: T, restore = false) {
    const attempt = ++request;
    const target = path;
    const version = revision;
    if (target === null || disposed) return;
    loading = true;
    const current = () => !disposed && attempt === request && version === revision;
    const saved =
      restore && snapshot
        ? snapshot.read(target).catch(() => undefined)
        : Promise.resolve(undefined);
    try {
      const next = snapshot?.fetch ? await snapshot.fetch(target, fallback) : await read<T>(target);
      if (!current()) return;
      cache.set(target, next);
      data = next;
      failed = false;
      authFailed = false;
      fromSnapshot = false;
      if (snapshot && next !== fallback) void snapshot.save(target, next).catch(() => {});
    } catch (error) {
      if (!current()) return;
      if (error instanceof ReadAuthError) {
        authFailed = true;
        cache.clear();
        data = null;
        fromSnapshot = false;
        if (snapshot) void clearSnapshots().catch(() => {});
      } else if (
        error instanceof ReadTransportError ||
        (snapshot && error instanceof ReadServerError)
      ) {
        const restored = fallback ?? (await saved);
        if (!current()) return;
        data = restored ?? null;
        fromSnapshot = restored !== undefined;
      } else {
        data = null;
        fromSnapshot = false;
      }
      failed = true;
    } finally {
      if (current()) loading = false;
    }
  }

  return {
    get data() {
      return data;
    },
    get failed() {
      return failed;
    },
    get loading() {
      return loading;
    },
    get authFailed() {
      return authFailed;
    },
    get snapshot() {
      return fromSnapshot;
    },
    async mount() {
      if (initial?.kind === "ready") {
        if (initialPath && snapshot) await snapshot.save(initialPath, initial.data).catch(() => {});
      } else if (initial?.kind === "unavailable") {
        if (initial.reason === "auth") {
          if (snapshot) await clearSnapshots().catch(() => {});
        } else if (initialPath) {
          const attempt = request;
          const restored = snapshot
            ? await snapshot.read(initialPath).catch(() => undefined)
            : undefined;
          if (disposed || attempt !== request) return;
          if (restored !== undefined) {
            data = restored;
            fromSnapshot = true;
          } else {
            data = undefined;
            failed = false;
          }
          await load(restored);
        }
      } else if (initialPath) await load(undefined, true);
    },
    select(next: string | null, nextRevision = revision) {
      if (disposed || (next === path && nextRevision === revision)) return;
      request++;
      if (revision !== nextRevision) cache.clear();
      revision = nextRevision;
      path = next;
      data = next === null ? null : cache.get(next);
      failed = false;
      fromSnapshot = false;
      loading = false;
      if (next !== null && data === undefined) void load(undefined, true);
    },
    refresh(retain = false, next = path) {
      if (next !== path) {
        request++;
        path = next;
        data = next === null ? null : cache.get(next);
        fromSnapshot = false;
      }
      const previous = data ?? undefined;
      const restore = fromSnapshot;
      cache.clear();
      failed = false;
      return load(retain || restore ? previous : undefined);
    },
    dispose() {
      disposed = true;
      request++;
      cache.clear();
      data = null;
      loading = false;
    },
  };
}
