<script lang="ts">
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import PushControl from "./PushControl.svelte";
  import { signOut } from "../snapshot";
  import { getNota } from "./context";
  import GmailControl from "./GmailControl.svelte";

  import AiControl from "./AiControl.svelte";
  import AnalyticsControl from "./AnalyticsControl.svelte";
  import styles from "../../../app/nota/nota.module.css";
  import ThemePicker from "./ThemePicker.svelte";
  import LegalLinks from "../legal/LegalLinks.svelte";

  let props: { onboarding: true; onDone: () => void } | { onboarding?: false } = $props();
  const nota = getNota();
  let { live } = $derived(nota);
  let aiOpen = $state(false);
  $effect(() => {
    if (page.url.hash === "#akses-ai") aiOpen = true;
  });
  let saving = $state(false);
  let failed = $state(false);
  async function finishSetup() {
    if (!live.preferences || !live.setPreferences || saving) throw new Error("Setup unavailable");
    const { groups, onboarded } = live.preferences;
    if (onboarded) return;
    saving = true;
    failed = false;
    try {
      await live.setPreferences({ groups });
    } finally {
      saving = false;
    }
  }
</script>

{#if !live.preferences || !live.setPreferences}
  <h1 class={styles.screenTitle}>Pengaturan</h1>
  <p class={styles.lead} role="status">Memuat pengaturan…</p>
{:else}
  <div class={styles.settingsContent}>
    {#if props.onboarding}
      <div class={styles.setupHeader}>
        <h1 class={styles.screenTitle}>Mulai dengan Fud</h1>
        <img
          src="/mascot-welcome-v1.png"
          alt=""
          width={150}
          height={150}
          class={styles.setupMascot}
        />
      </div>
      <GmailControl beforeConnect={finishSetup} />
      {#if failed}
        <p class={styles.failure} role="alert">Pengaturan belum tersimpan. Coba lagi.</p>
      {/if}
      <button
        class={styles.button}
        data-quiet=""
        disabled={saving}
        onclick={async () => {
          try {
            await finishSetup();
            if (props.onboarding) props.onDone();
          } catch {
            failed = true;
          }
        }}
      >
        Lewati, buka Fud
      </button>
    {:else}
      <h1 class={styles.screenTitle}>Pengaturan</h1>
      <ThemePicker />
      <GmailControl />
      <section class={styles.settingsSection}>
        <h2 class={styles.slipTitle}>Notifikasi</h2>

        {#if live.alerts}
          <PushControl {...live.alerts} />
        {/if}
      </section>

      <details id="akses-ai" class={styles.settingsSection} bind:open={aiOpen}>
        <summary class={styles.slipTitle}>Akses AI</summary>
        {#if aiOpen}<AiControl embedded onUndo={() => void live.refresh?.()} />{/if}
      </details>

      <section class={styles.settingsSection}>
        <AnalyticsControl />
      </section>

      <a class={styles.chip} href={resolve("/sign-out")} onclick={signOut} onauxclick={signOut}>
        Keluar
      </a>
      <LegalLinks />
    {/if}
  </div>
{/if}
