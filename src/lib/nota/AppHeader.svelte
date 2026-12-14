<script lang="ts">
  import { resolve } from "$app/paths";
  import { getNota } from "./context";
  import { go, inPlace, type Screen } from "./navigation";
  import Icon from "./Icon.svelte";
  import styles from "../../../app/nota/nota.module.css";
  let { screen, back }: { screen: Screen; back: () => void } = $props();
  const nota = getNota();
  const live = $derived(nota.live);
</script>

<header>
  {#if screen !== "daily"}<button class={styles.iconButton} aria-label="Kembali" onclick={back}
      ><Icon name="ChevronLeft" /></button
    >{/if}
  <a
    class="brand"
    aria-label="Beranda Fud"
    href={resolve(nota.href("daily"))}
    onclick={inPlace(() => go(nota.href("daily")))}>fud</a
  >
  {#if live.demo}<span>Demo</span>{/if}
  <div>
    {#if !live.demo}
      <button
        class={styles.iconButton}
        aria-label={live.refreshing ? "Memuat…" : "Muat ulang"}
        disabled={live.refreshing}
        onclick={() => void live.refresh?.()}><Icon name="RepeatIcon" /></button
      >
    {:else}
      <a class={styles.chip} href={resolve("/sign-in")}>Masuk</a>
    {/if}
    {#if screen !== "settings"}
      <a
        aria-label="Pengaturan"
        class={styles.iconButton}
        href={resolve(nota.href("settings"))}
        onclick={inPlace(() => go(nota.href("settings")))}><Icon name="SettingsIcon" /></a
      >
    {/if}
  </div>
  {#if live.refreshError}<p role="alert">Catatan belum dapat dimuat. Pilih Muat ulang.</p>{/if}
</header>

<style>
  header,
  div,
  .brand {
    display: flex;
    align-items: center;
  }
  header {
    max-width: var(--canvas);
    width: 100%;
    margin: auto;
    padding: calc(clamp(8px, 2.3vw, 30px) + env(safe-area-inset-top)) var(--gutter)
      clamp(8px, 1.8vw, 24px);
    flex-wrap: wrap;
  }
  .brand {
    font-size: clamp(34px, 4vw, 42px);
    line-height: 1;
    min-height: 44px;
    letter-spacing: -0.075em;
    font-weight: 820;
  }
  header > button {
    margin-left: -12px;
  }
  span {
    color: var(--ink-2);
    font-size: 12px;
    font-weight: 600;
    margin: 6px 0 0 10px;
  }
  div {
    margin-left: auto;
    gap: 6px;
    margin-right: -8px;
  }
  p {
    flex-basis: 100%;
    color: var(--red);
    font-size: 14px;
  }
</style>
