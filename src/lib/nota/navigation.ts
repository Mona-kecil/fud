import { goto } from "$app/navigation";
import { resolve } from "$app/paths";
import type { Tab } from "./context";
import { inboxParams, type InboxSelection } from "./inbox";
export const tabs = [
  { id: "month", label: "Bulan", path: "/", icon: "ReceiptIcon" },
  { id: "trends", label: "Tren", path: "/trends", icon: "TrendsIcon" },
  { id: "emails", label: "Email", path: "/emails", icon: "MailIcon" },
  { id: "settings", label: "Atur Fud", path: "/settings", icon: "SettingsIcon" },
] as const;
export const phoneTabs = [
  { id: "inbox", label: "Inbox", path: "/", section: "", icon: "ReceiptIcon" },
  { id: "daily", label: "Harian", path: "/", section: "daily", icon: "DailyIcon" },
  { id: "categories", label: "Kategori", path: "/", section: "categories", icon: "CategoryIcon" },
  { id: "repeating", label: "Rutin", path: "/", section: "repeating", icon: "RepeatIcon" },
  { id: "trends", label: "Tren", path: "/trends", section: "", icon: "TrendsIcon" },
] as const;
export type PhoneTab = (typeof phoneTabs)[number]["id"];
export function phoneHref(
  id: PhoneTab | "settings",
  month: string,
  selection: InboxSelection,
  base: string,
) {
  const destination = phoneTabs.find((tab) => tab.id === id);
  const path = destination?.path ?? "/settings";
  const params = inboxParams(month, selection);
  if (destination?.section) params.set("section", destination.section);
  return `${base && path === "/" ? base : base + path}?${params}`;
}
export const tabAt = (pathname: string) => tabs.find(({ path }) => path === pathname)?.id ?? null;
export function tabHref(tab: Tab, month: string, base = "") {
  const path = tabs.find(({ id }) => id === tab)?.path ?? "/";
  return `${base && path === "/" ? base : base + path}?month=${month}`;
}
export function go(url: string, replace = false) {
  void goto(resolve(url), { shallow: true, replace });
}
export function inPlace(navigate: () => void) {
  return (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)
      return;
    event.preventDefault();
    navigate();
  };
}
