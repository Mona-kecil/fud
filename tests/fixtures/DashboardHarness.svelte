<script lang="ts">
  import { page } from "$app/state";
  import { untrack } from "svelte";
  import Root from "../../src/lib/Root.svelte";
  import type { Bootstrap } from "../../src/lib/bootstrap";
  import { jakartaDate, shownMonth } from "../../app/month";
  let {
    owner = "fixture-owner",
    initialView = null,
  }: { owner?: string; initialView?: string | null } = $props();
  const initial = untrack(() => {
    const now = Date.now();
    const today = jakartaDate(now);
    const month = shownMonth(page.url.searchParams.get("month"), today.slice(0, 7));
    return { now, today, month, url: page.url.href };
  });
  const bootstrap: Bootstrap = $derived({
    kind: "owner",
    owner,
    initialView,
    now: initial.now,
    url: initial.url,
    recordPath: `dashboard?${new URLSearchParams({ month: initial.month, today: initial.today })}`,
    record: { kind: "unavailable", reason: "transport" },
    gmail: null,
    payee: null,
  });
</script>

<Root {bootstrap} />
