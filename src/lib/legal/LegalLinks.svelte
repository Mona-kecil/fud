<script lang="ts">
  import { resolve } from "$app/paths";
  import styles from "../../../app/nota/nota.module.css";
</script>

<nav aria-label="Dokumen hukum">
  <a class={styles.chip} href={resolve("/privacy")}>Privasi</a>
  <a class={styles.chip} href={resolve("/terms")}>Ketentuan</a>
</nav>

<style>
  nav {
    display: flex;
    gap: 16px;
  }
  a {
    color: var(--ink-2);
  }
</style>
