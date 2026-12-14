export type Screen = "daily" | "inbox" | "reports" | "repeating" | "trends" | "settings" | "ask";
export function screenAt(path: string, params: Pick<URLSearchParams, "get" | "has">): Screen {
  if (path === "/trends") return "trends";
  if (path === "/emails" || path === "/settings") return "settings";
  const section = params.get("section");
  if (section === "categories" || section === "reports") return "reports";
  if (section === "daily" || section === "repeating" || section === "ask") return section;
  return ["month", "group", "q", "page"].some((key) => params.has(key)) ? "inbox" : "daily";
}

export function recordPathFor(url: URL, month: string, today: string) {
  if (
    month === today.slice(0, 7) &&
    ["daily", "ask"].includes(screenAt(url.pathname, url.searchParams))
  )
    return `home?today=${today}`;
  return `dashboard?${new URLSearchParams({ month, today })}`;
}
