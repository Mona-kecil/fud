const themeKey = "fud.theme";
export type Theme = "system" | "light" | "dark";

export function readTheme(): Theme {
  const value = document.documentElement.dataset.theme;
  return value === "light" || value === "dark" ? value : "system";
}

function applyTheme(value: string | null) {
  const root = document.documentElement;
  if (value === "light" || value === "dark") root.dataset.theme = value;
  else delete root.dataset.theme;
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    const scheme = meta.dataset.scheme;
    meta.media = !root.dataset.theme
      ? `(prefers-color-scheme: ${scheme})`
      : scheme === value
        ? "all"
        : "not all";
  }
}

export function chooseTheme(value: Theme) {
  applyTheme(value);
  try {
    if (value === "system") localStorage.removeItem(themeKey);
    else localStorage.setItem(themeKey, value);
  } catch {
    // The current page still works when storage is blocked.
  }
}

export function mountTheme() {
  function restore() {
    try {
      applyTheme(localStorage.getItem(themeKey));
    } catch {
      applyTheme(readTheme());
    }
  }
  function changed(event: StorageEvent) {
    if (event.key === themeKey || event.key === null) restore();
  }
  restore();
  window.addEventListener("storage", changed);
  window.addEventListener("pageshow", restore);
  return () => {
    window.removeEventListener("storage", changed);
    window.removeEventListener("pageshow", restore);
  };
}
