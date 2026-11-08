<script lang="ts">
  import Sign from "./Sign.svelte";

  import styles from "../../../app/nota/nota.module.css";
</script>

<span class={styles.signKey} aria-hidden="true">
  <span>
    <Sign level="above" />
    Di atas kebiasaan
  </span>
  <span>
    <Sign level="far" />
    Jauh di atas kebiasaan
  </span>
</span>
