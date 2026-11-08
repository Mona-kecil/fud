<script lang="ts">
  import { css } from "./style";
  import type { GroupId } from "../../../domain/groups";
  import { formatUnsignedAmount } from "../../../app/money";
  import type { Against } from "../../../app/month";
  import { compact } from "../../../app/standing";
  import { standing as standingOf, cx, groupLabel, ink, getNota } from "./context";
  import Dot from "./Dot.svelte";
  import Sign from "./Sign.svelte";
  import styles from "../../../app/nota/nota.module.css";

  type Group = { group: GroupId | null; amountMinor: number; count: number };
  type Placed<T> = T & { x: number; y: number; w: number; h: number };
  function squarify<T extends { area: number }>(items: T[], width: number, height: number) {
    const placed: Placed<T>[] = [];
    let x = 0;
    let y = 0;
    let w = width;
    let h = height;
    const worst = (row: T[], side: number) => {
      const sum = row.reduce((total, item) => total + item.area, 0);
      return Math.max(
        ...row.map((item) =>
          Math.max(
            (side * side * item.area) / (sum * sum),
            (sum * sum) / (side * side * item.area),
          ),
        ),
      );
    };
    const place = (row: T[]) => {
      const sum = row.reduce((total, item) => total + item.area, 0);
      if (w >= h) {
        const column = sum / h;
        let offset = y;
        for (const item of row) {
          const size = item.area / column;
          placed.push({ ...item, x, y: offset, w: column, h: size });
          offset += size;
        }
        x += column;
        w -= column;
      } else {
        const band = sum / w;
        let offset = x;
        for (const item of row) {
          const size = item.area / band;
          placed.push({ ...item, x: offset, y, w: size, h: band });
          offset += size;
        }
        y += band;
        h -= band;
      }
    };
    let row: T[] = [];
    for (const item of items) {
      const side = Math.min(w, h);
      if (row.length === 0 || worst([...row, item], side) <= worst(row, side)) row.push(item);
      else {
        place(row);
        row = [item];
      }
    }
    if (row.length) place(row);
    return placed;
  }
  const gap = 4;
  const room = (width: number, characters: number, em: number) => (width - 20) / (characters * em);
  let { groups, against }: { groups: Group[]; against: Against[] } = $props();
  const nota = getNota();
  let { filter, showGroup, historyPending } = $derived(nota);
  let ref = $state<HTMLDivElement>();
  let width = $state(0);
  $effect(() => {
    if (!ref) return;
    const observer = new ResizeObserver(([entry]) => {
      width = Math.round(entry.contentRect.width);
    });
    observer.observe(ref);
    return () => observer.disconnect();
  });
  let height = $derived(
    Math.round(Math.min(400, Math.max(260, width * (width >= 480 ? 0.66 : 0.92)))),
  );
  let shown = $derived(
    groups.filter(({ group, amountMinor }) => group !== "own" && amountMinor > 0),
  );
  let credits = $derived(
    groups.filter(({ group, amountMinor }) => group !== "own" && amountMinor < 0),
  );
  let sum = $derived(shown.reduce((acc, { amountMinor }) => acc + amountMinor, 0));
  let floor = $derived(sum * 0.05);
  let weighted = $derived(
    shown
      .map((group) => ({ ...group, weight: Math.max(group.amountMinor, floor) }))
      .sort((a, b) => (a.group === null ? 1 : b.group === null ? -1 : b.weight - a.weight)),
  );
  let weightSum = $derived(weighted.reduce((acc, { weight }) => acc + weight, 0));
  let area = $derived((width + gap) * (height + gap));
  let tiles = $derived(
    width > 0
      ? squarify(
          weighted.map((group) => ({ ...group, area: (group.weight / weightSum) * area })),
          width + gap,
          height + gap,
        )
      : [],
  );
  const levelOf = ({ group, amountMinor }: Group) =>
    standingOf(amountMinor, against.find((row) => row.group === group)?.usualMinor ?? null).level;
  let bare = $derived(tiles.filter((tile) => tile.w - gap < 64 || tile.h - gap < 44));
</script>

<div
  bind:this={ref}
  class={styles.mosaic}
  data-filtered={filter === undefined ? undefined : ""}
  style={css({ height: shown.length ? height : "auto" })}
>
  {#if shown.length === 0}
    <p class={styles.empty}>Belum ada pengeluaran bulan ini.</p>
  {/if}

  {#each tiles as tile (tile.group ?? "none")}
    {@const w = tile.w - gap}
    {@const h = tile.h - gap}
    {@const side = Math.min(w, h)}
    {@const roomy = side >= 120}
    {@const tight = h < 58}
    {@const share = Math.round((tile.amountMinor / sum) * 100)}
    {@const standing = standingOf(
      tile.amountMinor,
      against.find(({ group }) => group === tile.group)?.usualMinor ?? null,
      true,
    )}
    {@const label = groupLabel(tile.group)}
    {@const ideal = Math.min(24, Math.max(13, side * 0.12))}
    {@const full = formatUnsignedAmount(tile.amountMinor)}
    {@const short = compact(tile.amountMinor)}
    {@const options = [full, short, short.slice(3)]}
    {@const shown = bare.includes(tile)
      ? null
      : (options.find((text, index) => room(w, text.length, 0.68) >= (index ? 11 : ideal)) ??
        options[2])}
    {@const size = Math.floor(Math.max(10, Math.min(ideal, room(w, (shown ?? "").length, 0.68))))}
    {@const word = Math.max(...label.split(" ").map((part) => part.length))}
    {@const labelSize = Math.floor(Math.max(11, Math.min(roomy ? 15 : 13, room(w, word, 0.56))))}
    {@const signed = w >= 28 && h >= 28 && standing.level !== null}
    {@const beside = w - 20 - word * 0.56 * labelSize >= 20}
    <button
      class={cx(styles.tile, tile.group === null && styles.tileNone)}
      aria-pressed={filter === tile.group}
      aria-label={`${label}, ${formatUnsignedAmount(tile.amountMinor)}, ${share}% dari blok, ${historyPending ? "Memperbarui pembanding…" : standing.text}`}
      onclick={() => showGroup(filter === tile.group ? undefined : tile.group)}
      style={css({
        ...ink(tile.group),
        transform: `translate(${tile.x}px, ${tile.y}px)`,
        width: w,
        height: h,
      })}
    >
      {#if signed}
        <Sign level={standing.level} className={styles.tileSign} />
      {/if}

      {#if shown !== null}
        <span
          class={styles.tileLabel}
          style={css({
            fontSize: labelSize,
            ...(signed && (beside ? { paddingRight: 16 } : { marginTop: 16 })),
          })}
        >
          {label}
        </span>
      {/if}

      {#if shown !== null && !tight}
        <span class={styles.tileFoot}>
          {#if roomy}
            <span class={styles.tileMeta}>
              {share}% ·{" "}
              {standing.gap === null ? `${tile.count} pembayaran` : standing.text}
            </span>
          {/if}

          <span class={cx(styles.num, styles.tileAmount)} style={css({ fontSize: size })}>
            {shown}
          </span>
        </span>
      {/if}
    </button>
  {/each}
</div>

{#if bare.length + credits.length > 0}
  <div class={styles.mosaicRest}>
    {#each bare as tile (tile.group ?? "none")}
      <button
        class={styles.restItem}
        aria-pressed={filter === tile.group}
        onclick={() => showGroup(filter === tile.group ? undefined : tile.group)}
      >
        <Dot group={tile.group} />
        {groupLabel(tile.group)}{" "}
        <span class={styles.num}>{compact(tile.amountMinor)}</span>
        <Sign level={levelOf(tile)} />
      </button>
    {/each}

    {#each credits as credit (credit.group ?? "none")}
      <button
        class={styles.restItem}
        aria-pressed={filter === credit.group}
        onclick={() => showGroup(filter === credit.group ? undefined : credit.group)}
      >
        <Dot group={credit.group} />
        {groupLabel(credit.group)}{" "}
        <span class={styles.num}>+{compact(-credit.amountMinor)}</span>
      </button>
    {/each}
  </div>
{/if}
