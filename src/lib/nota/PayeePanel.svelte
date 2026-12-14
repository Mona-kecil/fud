<script lang="ts">
  import { cycleFocus } from "./dialog";
  import { getNota } from "./context";
  import styles from "../../../app/nota/nota.module.css";
  import Icon from "./Icon.svelte";
  import PayeeView from "./PayeeView.svelte";

  let { payee, closePayee }: { payee: string; closePayee: () => void } = $props();
  const nota = getNota();
  const wide = $derived(nota.wide);
  let start = $state<{ x: number; y: number; time: number } | null>(null);
  let drag = $state(0);
  function swipeStart(event: PointerEvent) {
    if (!wide && event.button === 0)
      start = { x: event.clientX, y: event.clientY, time: event.timeStamp };
  }
  function swipeMove(event: PointerEvent) {
    if (start && Math.abs(event.clientX - start.x) > Math.abs(event.clientY - start.y))
      drag = Math.max(0, event.clientX - start.x);
  }
  function swipeEnd(event: PointerEvent) {
    if (!start) return;
    if (drag > 100 || drag / Math.max(1, event.timeStamp - start.time) > 0.5) closePayee();
    start = null;
    drag = 0;
  }
  let panel: HTMLDivElement;
  function focusBack(node: HTMLButtonElement) {
    node.focus({ preventScroll: true });
  }
</script>

<svelte:window
  onkeydown={(event) => {
    if (event.defaultPrevented) return;
    if (event.key === "Escape") closePayee();
    else cycleFocus(event, panel);
  }}
/>
<button class="backdrop" tabindex="-1" aria-label="Tutup penerima" onclick={closePayee}></button>
<div
  bind:this={panel}
  class="pushed"
  role="dialog"
  aria-modal="true"
  tabindex="-1"
  aria-label="Penerima"
  style:transform={drag ? `translateX(${drag}px)` : undefined}
  class:dragging={!!start}
  onpointerdown={swipeStart}
  onpointermove={swipeMove}
  onpointerup={swipeEnd}
  onpointercancel={() => {
    start = null;
    drag = 0;
  }}
>
  <div class="back">
    <button class={styles.iconButton} aria-label="Kembali" onclick={closePayee} use:focusBack
      ><Icon name={wide ? "CloseIcon" : "ChevronLeft"} /></button
    >
  </div>
  {#key payee}<PayeeView name={payee} />{/key}
</div>

<style>
  .pushed,
  .backdrop {
    position: absolute;
    inset: 0;
    background: var(--paper);
    z-index: 4;
  }
  .backdrop {
    background: rgb(27 17 10 / 32%);
    cursor: pointer;
  }
  .pushed {
    overflow: auto;
    overscroll-behavior: contain;
    touch-action: pan-y;
    padding: 0 20px calc(32px + env(safe-area-inset-bottom));
    z-index: 5;
  }
  @media (prefers-reduced-motion: no-preference) {
    .pushed:not(.dragging) {
      transition: transform 260ms var(--ease-drawer);
    }
    @starting-style {
      .pushed {
        transform: translateX(100%);
      }
    }
  }
  .back {
    position: sticky;
    top: 0;
    z-index: 2;
    margin-left: -10px;
    padding-block: calc(8px + env(safe-area-inset-top)) 6px;
    background: var(--paper);
    display: flex;
  }
  @media (min-width: 900px) {
    .pushed {
      left: auto;
      width: min(540px, 55vw);
      padding-inline: 36px;
      box-shadow: -5px 0 36px var(--shadow);
    }
    .back {
      justify-content: flex-end;
      margin-right: -16px;
    }
  }
</style>
