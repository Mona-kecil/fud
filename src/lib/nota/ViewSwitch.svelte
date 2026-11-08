<script lang="ts">
  import { getNota, type View } from "./context";
  import Icon from "./Icon.svelte";

  import styles from "../../../app/nota/nota.module.css";

  const choices = [
    { id: "tally", label: "Kebiasaan", icon: "TallyIcon" },
    { id: "blocks", label: "Blok", icon: "BlocksIcon" },
  ] satisfies { id: View; label: string; icon: "TallyIcon" | "BlocksIcon" }[];
  const steps: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
  const nota = getNota();
  let { view, setView } = $derived(nota);
  const onKeyDown = (event: KeyboardEvent & { currentTarget: HTMLDivElement }) => {
    const step = steps[event.key];
    if (!step) return;
    event.preventDefault();
    const index =
      (choices.findIndex(({ id }) => id === view) + step + choices.length) % choices.length;
    setView(choices[index].id);
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[index]?.focus();
  };
</script>

<div
  class={styles.segment}
  role="radiogroup"
  tabindex={-1}
  aria-label="Tampilan kategori"
  data-view={view}
  onkeydown={onKeyDown}
>
  <span class={styles.segmentThumb} aria-hidden="true"></span>

  {#each choices as { id, label, icon } (id)}
    <button
      role="radio"
      aria-checked={view === id}
      tabindex={view === id ? 0 : -1}
      class={styles.segmentItem}
      onclick={() => setView(id)}
    >
      <Icon name={icon} />
      {label}
    </button>
  {/each}
</div>
