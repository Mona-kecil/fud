<script lang="ts">
  import { resolve } from "$app/paths";
  import type { Snippet } from "svelte";
  import styles from "../../../app/nota/nota.module.css";

  let { title, id, en }: { title: string; id: Snippet; en: Snippet } = $props();
</script>

<svelte:head><title>{title}</title></svelte:head>

<main class={`${styles.theme} legal`}>
  <nav>
    <a href={resolve("/[[screen=screen]]", {})} aria-label="Fud">
      <img src="/logo.png" alt="" width="64" height="32" />
    </a>
    <a href="#english" hreflang="en" lang="en">English</a>
  </nav>
  <article lang="id">{@render id()}</article>
  <article id="english" lang="en">{@render en()}</article>
</main>

<style>
  .legal {
    width: min(100%, 680px);
    margin: 0 auto;
    padding: max(16px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right))
      calc(48px + env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
    font-size: 16px;
    line-height: 1.6;
    -webkit-tap-highlight-color: transparent;
  }
  nav {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 44px;
    margin-bottom: 24px;
  }
  nav img {
    display: block;
    border-radius: 8px;
    background: #fff9eb;
  }
  article + article {
    margin-top: 56px;
    padding-top: 32px;
    border-top: 1px solid var(--rule);
    scroll-margin-top: 16px;
  }
  .legal :global(h1) {
    margin: 0;
    font-size: 30px;
    font-weight: 700;
    letter-spacing: -0.03em;
    line-height: 1.1;
    text-wrap: balance;
  }
  .legal :global(h1 + p) {
    margin: 8px 0 0;
    color: var(--ink-2);
    font-size: 14px;
  }
  .legal :global(h2) {
    margin: 32px 0 8px;
    font-size: 21px;
    font-weight: 650;
    letter-spacing: -0.025em;
    line-height: 1.25;
  }
  .legal :global(p),
  .legal :global(ul) {
    margin: 0 0 12px;
    text-wrap: pretty;
  }
  .legal :global(ul) {
    padding-left: 20px;
    list-style: disc;
  }
  .legal :global(li + li) {
    margin-top: 6px;
  }
  .legal :global(blockquote) {
    margin: 0 0 12px;
    padding-left: 14px;
    border-left: 3px solid var(--rule);
    font-weight: 600;
  }
  .legal :global(code) {
    font-size: 14px;
    overflow-wrap: anywhere;
  }
  .legal :global(a) {
    color: inherit;
    text-decoration: underline;
    text-decoration-color: var(--ink-3);
    text-underline-offset: 3px;
    overflow-wrap: anywhere;
    touch-action: manipulation;
  }
  nav a {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    font-size: 14px;
    font-weight: 600;
  }
  @media (hover: hover) and (pointer: fine) {
    .legal :global(a:hover) {
      text-decoration-color: currentColor;
    }
  }
</style>
