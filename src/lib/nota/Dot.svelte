<script lang="ts">
  import { css } from "./style";
  import type { GroupId } from "../../../domain/groups";

  import { ink } from "./context";
  import styles from "../../../app/nota/nota.module.css";

  let { group }: { group: GroupId | null } = $props();
</script>

<span class={styles.dot} style={css(ink(group))} aria-hidden="true"></span>
