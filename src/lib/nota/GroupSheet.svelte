<script lang="ts">
  import { onMount, tick } from "svelte";
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import { groups, type GroupId } from "../../../domain/groups";
  import { netAmount } from "../../../app/money";
  import {
    displayName,
    type GroupSuggestion,
    type SheetState,
    type GroupSave,
  } from "../../../app/month";
  import { cx, groupLabel, getNota } from "./context";
  import Icon from "./Icon.svelte";
  import Dot from "./Dot.svelte";
  import SaveErrors from "./SaveErrors.svelte";
  import styles from "../../../app/nota/nota.module.css";
  let {
    sheet,
    suggestions,
    period,
    onClose,
    onSave,
  }: {
    sheet: SheetState;
    suggestions: readonly GroupSuggestion[];
    period: string;
    onClose: () => void;
    onSave: (name: string, group: GroupId | null, advance: boolean) => void;
  } = $props();
  const nota = getNota();
  let dialog: HTMLDialogElement;
  let heading: HTMLHeadingElement;
  let trigger: HTMLElement | null = null;
  let open = false;
  let marker: string | null = null;
  let pushing = false;
  let closing = false;
  let start = $state<{ x: number; y: number; time: number } | null>(null);
  let previousIndex: number | undefined;
  let drag = $state(0);
  const current = $derived(sheet.payees[sheet.index]);
  const errors = $derived(sheet.errors.filter(({ request }) => sheet.requests.includes(request)));
  const pending = $derived(sheet.pending.filter(({ request }) => sheet.requests.includes(request)));
  const payee = $derived(current ?? (sheet.hadFailure ? undefined : sheet.payees.at(-1)));
  const saving = $derived(
    (pending.length > 0 && (!current || sheet.remove)) ||
      sheet.pending.some(({ name }) => name === current?.name),
  );
  const suggestion = $derived(
    current?.group === null
      ? suggestions.find(
          ({ name, group }) =>
            name === current.name &&
            (!nota.live.preferences || nota.live.preferences.groups.includes(group)),
        )?.group
      : undefined,
  );
  const historyMarker = () =>
    "fudGroupSheet" in page.state ? page.state.fudGroupSheet : undefined;
  function removeMarker() {
    const navigation = window.navigation;
    if (navigation) {
      const index = navigation.currentEntry?.index;
      const from = previousIndex ?? navigation.activation?.from?.index;
      const forward =
        from !== undefined && index !== undefined && from < index && navigation.canGoForward;
      closing = true;
      window.history.go(forward ? 1 : -1);
      return;
    }
    const state = { ...page.state };
    if ("fudGroupSheet" in state) delete state.fudGroupSheet;
    void goto((page.shallow?.url ?? page.url).href, { shallow: true, replace: true, state });
  }
  $effect(() => {
    const wide = nota.wide;
    const active = sheet.open;
    const stored = historyMarker();
    if (pushing) return;
    if (marker && stored !== marker) {
      marker = null;
      closing = false;
      if (active) {
        onClose();
        return;
      }
    }
    if (marker && (!active || wide)) {
      marker = null;
      closing = true;
      window.history.back();
    } else if (!marker && typeof stored === "string") {
      if (!closing) removeMarker();
    } else if (!marker && active && !wide && !closing) {
      marker = crypto.randomUUID();
      pushing = true;
      void goto((page.shallow?.url ?? page.url).href, {
        shallow: true,
        state: { ...page.state, fudGroupSheet: marker },
      }).finally(() => {
        pushing = false;
      });
    } else if (!active) closing = false;
  });
  $effect(() => {
    if (sheet.open && !open) {
      open = true;
      trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.showModal();
      heading?.focus();
    } else if (!sheet.open && open) {
      open = false;
      dialog.close();
      trigger?.focus({ preventScroll: true });
    }
  });
  $effect(() => {
    if (sheet.open) {
      void sheet.index;
      void payee?.name;
      void tick().then(() => {
        if (sheet.open) heading?.focus();
      });
    }
  });
  onMount(() => {
    const navigation = window.navigation;
    const traversed = (event: NavigationCurrentEntryChangeEvent) => {
      if (event.navigationType === "traverse") {
        previousIndex = event.from.index;
        closing = false;
      }
    };
    navigation?.addEventListener("currententrychange", traversed);
    let focused: HTMLElement | null = null;
    const focus = (event: FocusEvent) => {
      if (!dialog.open) return;
      if (event.target instanceof HTMLElement && dialog.contains(event.target))
        focused = event.target;
      else (focused ?? heading).focus();
    };
    const key = (event: KeyboardEvent) => {
      if (!dialog.open) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
      if (event.key !== "Tab") return;
      const choices = [
        ...dialog.querySelectorAll<HTMLElement>(
          'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), [tabindex="0"]',
        ),
      ];
      const first = choices[0];
      const last = choices.at(-1);
      if (
        event.shiftKey &&
        (document.activeElement === first || document.activeElement === heading)
      ) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("focusin", focus);
    document.addEventListener("keydown", key);
    return () => {
      navigation?.removeEventListener("currententrychange", traversed);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("keydown", key);
      if (dialog?.open) dialog.close();
    };
  });
  function pointerDown(event: PointerEvent) {
    if (event.button !== 0) return;
    start = { x: event.clientX, y: event.clientY, time: event.timeStamp };
    event.currentTarget instanceof HTMLElement &&
      event.currentTarget.setPointerCapture(event.pointerId);
  }
  function pointerMove(event: PointerEvent) {
    if (start) drag = Math.max(0, nota.wide ? event.clientX - start.x : event.clientY - start.y);
  }
  function pointerUp(event: PointerEvent) {
    if (!start) return;
    const velocity = drag / Math.max(1, event.timeStamp - start.time);
    if (drag > 100 || velocity > 0.5) onClose();
    drag = 0;
    start = null;
  }
</script>

<!-- svelte-ignore a11y_no_redundant_roles (The existing browser checks query the explicit dialog role.) -->
<dialog
  bind:this={dialog}
  role="dialog"
  aria-modal="true"
  aria-labelledby="group-sheet-title"
  aria-describedby="group-sheet-description"
  class={cx(styles.theme, styles.sheet)}
  data-side={nota.wide ? "" : undefined}
  data-state={sheet.open ? "open" : "closed"}
  style:transform={drag ? `translate${nota.wide ? "X" : "Y"}(${drag}px)` : undefined}
  style:transition={start ? "none" : undefined}
  onpointerdown={(event) => {
    if (nota.wide && event.clientX - dialog.getBoundingClientRect().left < 32) pointerDown(event);
  }}
  onpointermove={(event) => {
    if (nota.wide) pointerMove(event);
  }}
  onpointerup={(event) => {
    if (nota.wide) pointerUp(event);
  }}
  onpointercancel={() => {
    start = null;
    drag = 0;
  }}
  oncancel={(event) => {
    event.preventDefault();
    onClose();
  }}
  onclick={(event) => {
    if (event.target === dialog) {
      const rect = dialog.getBoundingClientRect();
      if (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      )
        onClose();
    }
  }}
>
  {#if !nota.wide}<div
      class={styles.handle}
      role="button"
      tabindex="0"
      aria-label="Tutup kategori"
      style="touch-action: none"
      onpointerdown={pointerDown}
      onpointermove={pointerMove}
      onpointerup={pointerUp}
      onpointercancel={() => {
        drag = 0;
        start = null;
      }}
      onkeydown={(event) => {
        if (event.key === "Enter" || event.key === " ") onClose();
      }}
    ></div>{/if}
  {#if !payee || sheet.payees.length > 1}<p class={cx(styles.rowSub, styles.num)}>
      {payee
        ? `${Math.min(sheet.index + 1, sheet.payees.length)} dari ${sheet.payees.length}`
        : "Selesai"}
    </p>{/if}
  <h2 bind:this={heading} id="group-sheet-title" tabindex="-1" class={styles.sheetTitle}>
    {payee ? displayName(payee.counterparty) || "Tanpa nama" : "Penerima sudah diperiksa"}
  </h2>
  <p id="group-sheet-description" class={styles.rowSub} style="white-space: normal" hidden={!payee}>
    Kategori berlaku untuk semua transaksi penerima ini.
  </p>
  {#if payee}
    <div class={styles.sheetBody}>
      <p class={styles.sheetAmount}>
        <span class={styles.num}>{netAmount(payee.amountMinor)}</span>
        <span class={styles.muted}>{period}</span>
      </p>
      {#each payee.otherAmounts as amount (amount.currency)}<p
          class={cx(styles.rowSub, styles.num)}
        >
          {netAmount(amount.amountMinor, amount.currency)} · tidak dihitung
        </p>{/each}
      {#if current}
        {#if suggestion}<button
            class={cx(styles.row, styles.suggestion)}
            disabled={saving}
            onclick={() => suggestion && onSave(current.name, suggestion, true)}
            ><span class={styles.name}
              ><Dot group={suggestion} />{groupLabel(suggestion)} · Saran</span
            ></button
          >{/if}
        {#each groups.filter(({ id }) => !nota.live.preferences || nota.live.preferences.groups.includes(id) || id === "own" || id === current.group) as group (group.id)}
          <button
            class={styles.row}
            aria-pressed={current.group === group.id}
            disabled={saving}
            onclick={() => onSave(current.name, group.id, true)}
          >
            <span class={styles.rowText}
              ><span class={styles.name}><Dot group={group.id} />{groupLabel(group.id)}</span
              >{#if group.id === "own"}<span class={styles.rowSub}
                  >Transfer antar rekening sendiri. Di luar pengeluaran.</span
                >{/if}</span
            >
            {#if current.group === group.id}<span class={styles.check}
                ><Icon name="CheckIcon" /></span
              >{/if}
          </button>
        {/each}
        {#if sheet.remove}<button
            class={styles.button}
            data-quiet=""
            disabled={saving}
            onclick={() => onSave(current.name, null, true)}>Hapus kategori</button
          >{/if}
      {/if}
      {#if saving}<p class={styles.rowSub} role="status">Menyimpan kategori…</p>{/if}
    </div>
  {:else}<p class={styles.rowSub} role="status">
      {saving ? "Menyimpan kategori…" : "Ada kategori yang belum tersimpan."}
    </p>{/if}
  <SaveErrors {errors} onRetry={(error: GroupSave) => onSave(error.name, error.group, false)} />
  {#if !payee}<button class={styles.button} onclick={onClose}>Selesai</button>{/if}
</dialog>
