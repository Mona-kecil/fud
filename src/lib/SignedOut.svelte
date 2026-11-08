<script lang="ts">
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { onMount } from "svelte";
  import { clearSnapshots } from "../../app/snapshot";
  import styles from "../../app/nota/nota.module.css";
  const notice = $derived(
    {
      failed: "Login gagal. Coba lagi.",
      unavailable: "Login tidak tersedia di sini. Coba demo.",
    }[page.url.searchParams.get("auth") ?? ""],
  );
  onMount(() => {
    void clearSnapshots().catch(() => {});
  });
</script>

<main class={`${styles.theme} ${styles.root}`}>
  <div class={styles.gate}>
    <h1 class={styles.screenTitle} style="margin: 0 0 28px">
      <img
        class={styles.logo}
        src="/logo.png"
        alt="Fud"
        width="180"
        height="90"
        fetchpriority="high"
      />
    </h1>
    {#if notice}<p class={styles.muted} role="alert" style="margin: 0 0 16px">{notice}</p>{/if}
    <a class={styles.button} href={resolve("/sign-in")}>Masuk dengan Google</a>
    <a class={styles.chip} href={resolve("/demo/[[screen=screen]]", {})} style="margin-top: 12px"
      >Coba demo</a
    >
  </div>
</main>
