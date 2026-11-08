<script lang="ts">
  import { resolve } from "$app/paths";
  import { toast } from "./toast";

  import PushControl from "./PushControl.svelte";
  import { signOut } from "../snapshot";
  import { getNota } from "./context";
  import GmailControl from "./GmailControl.svelte";

  import AiControl from "./AiControl.svelte";
  import styles from "../../../app/nota/nota.module.css";
  import PreferencesForm from "./PreferencesForm.svelte";

  let props:
    { onboarding: true; onDone: () => void } | { onboarding?: false; onStart: () => void } =
    $props();
  const nota = getNota();
  let { live, wide } = $derived(nota);
  let step = $state<"preferences" | "connect">("preferences");
</script>

{#if !live.preferences || !live.setPreferences}
  <h1 class={styles.screenTitle}>Pengaturan</h1>
  <p class={styles.lead} role="status">Memuat pengaturan…</p>
{:else if props.onboarding && step === "connect"}
  <div class={styles.settingsContent}>
    <h1 class={styles.screenTitle}>Sambungkan Gmail</h1>

    {#if live.demo}
      <p class={styles.lead}>
        Demo memakai transaksi contoh. Masuk untuk menghubungkan Gmail milikmu.
      </p>
    {:else}
      <GmailControl />
    {/if}

    <button class={styles.button} data-quiet="" onclick={props.onDone}>
      {live.demo ? "Buka demo" : "Lewati, buka Fud"}
    </button>
  </div>
{:else}
  <div class={styles.settingsContent}>
    {#if props.onboarding}
      <div class={styles.setupHeader}>
        <h1 class={styles.screenTitle}>Atur Fud untukmu</h1>
        <img
          src="/mascot-welcome-v1.png"
          alt=""
          width={150}
          height={150}
          class={styles.setupMascot}
        />
      </div>
    {:else}
      <h1 class={styles.screenTitle}>Pengaturan</h1>
    {/if}

    {#key JSON.stringify(live.preferences)}
      <PreferencesForm
        preferences={live.preferences}
        onboarding={props.onboarding === true}
        onSaved={() => {
          if (props.onboarding) step = "connect";
          else toast.success("Pengaturan tersimpan.");
        }}
      />
    {/key}

    {#if !props.onboarding}
      {#if !wide}
        <GmailControl />
      {/if}

      <section class={styles.settingsSection}>
        <h2 class={styles.slipTitle}>Notifikasi</h2>

        {#if live.demo}
          <p class={styles.rule}>
            Notifikasi tersedia setelah masuk. Demo tidak mengirim notifikasi.
          </p>
        {:else if live.alerts}
          <PushControl {...live.alerts} />
        {/if}
      </section>

      {#if !live.demo}
        <AiControl />
      {/if}

      {#if live.demo}
        <div class={styles.settingsActions}>
          {#if !wide}
            <button class={styles.button} data-quiet="" onclick={live.demo.reset}>
              Atur ulang demo
            </button>
          {/if}

          <button class={styles.button} data-quiet="" onclick={props.onStart}>
            Coba pengenalan
          </button>
        </div>
      {:else}
        <a class={styles.chip} href={resolve("/sign-out")} onclick={signOut} onauxclick={signOut}>
          Keluar
        </a>
      {/if}
    {/if}
  </div>
{/if}
