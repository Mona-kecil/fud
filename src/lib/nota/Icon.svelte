<script lang="ts">
  let {
    name,
  }: {
    name:
      | "Search"
      | "Send"
      | "History"
      | "New"
      | "Spark"
      | "Trash"
      | "Enter"
      | "ChatIcon"
      | "ReceiptIcon"
      | "DailyIcon"
      | "CategoryIcon"
      | "RepeatIcon"
      | "TrendsIcon"
      | "MailIcon"
      | "ChevronLeft"
      | "ChevronRight"
      | "CloseIcon"
      | "CheckIcon"
      | "TallyIcon"
      | "BlocksIcon"
      | "SettingsIcon";
  } = $props();
</script>

<svg
  width={name === "TallyIcon" || name === "BlocksIcon" ? 16 : 24}
  height={name === "TallyIcon" || name === "BlocksIcon" ? 16 : 24}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width={name === "TallyIcon" ? 2 : 1.75}
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  {#if name === "Search"}<circle cx="10" cy="10" r="7" /><path d="m15 15 6 6" />
  {:else if name === "Send"}<path d="M12 20V4M5 11l7-7 7 7" stroke-width="2.3" />
  {:else if name === "Enter"}<path d="M20 5v7a2 2 0 0 1-2 2H4m5-5-5 5 5 5" />
  {:else if name === "New"}<path d="M12 4v16M4 12h16" />
  {:else if name === "Trash"}<path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7" />
  {:else if name === "History"}<path d="M3 11a9 9 0 1 1 2.3 7M3 5v6h6M12 7v5l3 2" />
  {:else if name === "Spark"}<path
      d="M10 4c.8 6.8 2.2 8.2 9 9-6.8.8-8.2 2.2-9 9-.8-6.8-2.2-8.2-9-9 6.8-.8 8.2-2.2 9-9Z"
      fill="currentColor"
      stroke="none"
    /><path d="M19 2v6m-3-3h6" />
  {:else if name === "ChatIcon"}
    <path
      d="M4 18.5 3 22l5-2.5h8a6 6 0 0 0 6-6V9a6 6 0 0 0-6-6H8a6 6 0 0 0-6 6v4.5a6 6 0 0 0 2 5Z"
    />
    <path stroke-width="2.8" d="M8 11h.01M12 11h.01M16 11h.01" />
  {:else if name === "ReceiptIcon"}
    <path d="M6 3h12v17l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4L6 20z" />
    <path d="M9 8h6M9 11.5h6M9 15h3.5" />
  {:else if name === "DailyIcon"}
    <path d="M3 10.5 12 3l9 7.5V19a2 2 0 0 1-2 2h-5v-7h-4v7H5a2 2 0 0 1-2-2z" />
  {:else if name === "CategoryIcon"}
    <rect x="4" y="4" width="6" height="6" rx="1" />
    <rect x="14" y="4" width="6" height="6" rx="1" />
    <rect x="4" y="14" width="6" height="6" rx="1" />
    <rect x="14" y="14" width="6" height="6" rx="1" />
  {:else if name === "RepeatIcon"}
    <path d="M20 7H7a4 4 0 0 0-4 4M17 3l4 4-4 4M4 17h13a4 4 0 0 0 4-4M7 13l-4 4 4 4" />
  {:else if name === "TrendsIcon"}
    <path d="M4 20h16" />
    <path d="M6.5 16v-4M10.5 16V7M14.5 16v-6M18.5 16V4.5" />
  {:else if name === "MailIcon"}
    <rect x="3.5" y="5.5" width="17" height="13" rx="1.5" />
    <path d="m4 7 8 6 8-6" />
  {:else if name === "ChevronLeft"}
    <path d="m14.5 6-6 6 6 6" />
  {:else if name === "ChevronRight"}
    <path d="m9.5 6 6 6-6 6" />
  {:else if name === "CloseIcon"}
    <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
  {:else if name === "CheckIcon"}
    <path d="m5.5 12.5 4 4 9-9.5" />
  {:else if name === "TallyIcon"}
    <path d="M4 6.5h10M4 12h15M4 17.5h7" />
    <path d="M12 4.5v4M16 10v4M14 15.5v4" stroke-width="1.5" />
  {:else if name === "BlocksIcon"}
    <rect x="3.5" y="3.5" width="9" height="17" rx="1" />
    <rect x="15" y="3.5" width="5.5" height="9" rx="1" />
    <rect x="15" y="15" width="5.5" height="5.5" rx="1" />
  {:else if name === "SettingsIcon"}
    <path d="M4 7h16M4 17h16" />
    <circle cx="9" cy="7" r="3" fill="var(--paper)" />
    <circle cx="15" cy="17" r="3" fill="var(--paper)" />
  {/if}
</svg>
