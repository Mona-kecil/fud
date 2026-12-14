<script module lang="ts">
  import type { GroupId } from "../../../domain/groups";

  const drawings: Record<GroupId | "none", string> = {
    food: "M3 9h14v4a7 7 0 0 1-14 0z M17 10h1.5a3 3 0 0 1 0 6h-2 M7 6c2-2-2-2 0-4 M12 6c2-2-2-2 0-4 M3 21h15",
    groceries:
      "M2 10h20l-2 9a2 2 0 0 1-2 1.5H6A2 2 0 0 1 4 19z M6 10l4-7 M18 10l-4-7 M8 14l.5 3 M12 14v3 M16 14l-.5 3",
    transport:
      "M3 17v-5l2-6a2 2 0 0 1 2-1.5h10A2 2 0 0 1 19 6l2 6v5z M4 10h16 M7 13.5h1 M16 13.5h1 M4 17v2.5h3V17 M17 17v2.5h3V17 M3.5 10 2 9 M20.5 10 22 9",
    shopping: "M5 7h14l1.5 14h-17z M8.5 9V6a3.5 3.5 0 0 1 7 0v3",
    personal: "M5 21V10h9v11z M7 10V6l5-3v7 M19 4v6 M16 7h6 M17 15h4v6h-4z",
    entertainment:
      "M9 17V5l11-2v12 M9 9l11-2 M9 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0 M20 15a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
    subscriptions:
      "M3 11a9 9 0 0 1 15-6l2 2M20 3v4h-4 M21 13a9 9 0 0 1-15 6l-2-2M4 21v-4h4 M10 9l5 3-5 3z",
    bills: "M5 3h14v18l-3.5-2-3.5 2-3.5-2L5 21z M9 8h6 M9 12h4",
    rent: "M3 11 12 3l9 8 M5 10v11h14V10 M10 21v-7h4v7",
    insurance: "M12 2 3.5 6v5q0 6 8.5 11 8.5-5 8.5-11V6z M8 12l3 3 5-6",
    health: "M9 3h6v6h6v6h-6v6H9v-6H3V9h6z",
    travel: "M21 3q2 2-3 7l3 8-2 1-5-6-5 4v4l-2 1-2-4-4-2 1-2h4l4-5-6-5 1-2 8 3q6-4 8-2z",
    education: "M2 9 12 4l10 5-10 5z M6 11v6q6 5 12 0v-6 M22 9v7",
    gifts: "M4 12v9h16v-9 M2 8h20v4H2z M12 8v13 M12 8C1 8 5-4 12 8c11 0 7-12 0 0",
    fees: "M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18 M9 15l6-6 M9 9v.1 M15 15v.1",
    wallets: "M20 8H5a2 2 0 0 1 0-4h12v4 M3 6v12a2 2 0 0 0 2 2h15V8 M20 12h-5v4h5",
    people: "M10 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M3 20a7 6 0 0 1 14 0 M17 5q5 4 0 7 M19 15q3 2 3 5",
    own: "M3 8h17l-5-5 M21 16H4l5 5",
    other: "M4 12h.2 M12 12h.2 M20 12h.2",
    none: "M3 4h9l9 9-8 8-10-10z M7.5 8h.1",
  };
</script>

<script lang="ts">
  let { group }: { group: GroupId | null } = $props();
</script>

<svg
  width="26"
  height="26"
  viewBox="0 0 24 24"
  fill="none"
  stroke={`var(--g-${group ?? "none"})`}
  stroke-linecap="round"
  stroke-linejoin="round"
  stroke-width={group === "other" ? 3 : 1.65}
  aria-hidden="true"
>
  <path d={drawings[group ?? "none"]} />
</svg>

<style>
  svg {
    flex: none;
    margin-inline: 2px 4px;
  }
</style>
