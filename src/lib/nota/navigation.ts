import { goto } from "$app/navigation";
import { resolve } from "$app/paths";
import { inboxParams, type InboxSelection } from "./inbox";

import type { Screen } from "../../../app/recordPath";
export { screenAt, type Screen } from "../../../app/recordPath";
export function screenHref(screen: Screen, month: string, selection: InboxSelection, base: string) {
  const path = screen === "settings" || screen === "trends" ? "/" + screen : "";
  const params = inboxParams(month, selection);
  if (!path && screen !== "inbox") params.set("section", screen);
  return `${base + path || "/"}?${params}`;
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
