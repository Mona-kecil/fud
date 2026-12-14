<script lang="ts">
  import { onMount } from "svelte";
  import { chooseTheme, readTheme, type Theme } from "../theme";

  const options = [
    { id: "system", label: "Sistem" },
    { id: "light", label: "Terang" },
    { id: "dark", label: "Gelap" },
  ] as const;
  let current = $state<Theme>("system");

  onMount(() => {
    current = readTheme();
    const observer = new MutationObserver(() => (current = readTheme()));
    observer.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  });
</script>

<fieldset>
  <legend>Tema</legend>
  <div>
    {#each options as option (option.id)}
      <label>
        <input
          type="radio"
          name="theme"
          value={option.id}
          checked={current === option.id}
          onchange={() => chooseTheme(option.id)}
        />
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          width="18"
          height="18"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          {#if option.id === "system"}
            <circle cx="12" cy="12" r="9" />
            <path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor" />
          {:else if option.id === "light"}
            <circle cx="12" cy="12" r="4" />
            <path
              d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"
            />
          {:else}
            <path d="M20.8 14A9 9 0 1 1 10 3.2 8 8 0 0 0 20.8 14Z" />
          {/if}
        </svg>
        {option.label}
      </label>
    {/each}
  </div>
</fieldset>

<style>
  fieldset {
    margin-top: 24px;
  }
  legend {
    font-size: 15px;
    font-weight: 600;
    margin-bottom: 10px;
  }
  div {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    max-width: 420px;
    padding: 4px;
    border-radius: 16px;
    background: var(--press);
  }
  label {
    display: flex;
    position: relative;
    align-items: center;
    justify-content: center;
    min-height: 44px;
    border-radius: 12px;
    gap: 6px;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
    touch-action: manipulation;
  }
  input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    opacity: 0;
    cursor: pointer;
  }
  label:has(:focus-visible) {
    outline: 2px solid var(--ink);
    outline-offset: 1px;
  }
  label:has(:checked) {
    background: var(--yellow);
    color: var(--on-yellow);
  }
  @media (hover: hover) and (pointer: fine) {
    label:not(:has(:checked)):hover {
      background: var(--press);
    }
  }
</style>
