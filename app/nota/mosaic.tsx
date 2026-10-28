"use client";

import type { GroupId } from "../../domain/groups";
import { formatUnsignedAmount } from "../money";
import type { Against } from "../month";
import { compact } from "../standing";
import { standing as standingOf, cx, groupLabel, ink, useNota } from "./context";
import { useWidth } from "./hooks";
import { Dot, Sign } from "./paper";
import styles from "./nota.module.css";

type Group = { group: GroupId | null; amountMinor: number; count: number };
type Placed<T> = T & { x: number; y: number; w: number; h: number };

// Squarified treemap: a row grows while it keeps its tiles close to square.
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
        Math.max((side * side * item.area) / (sum * sum), (sum * sum) / (side * side * item.area)),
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

// Conservative character widths keep amounts inside tiles after reserving 20px for padding.
const room = (width: number, characters: number, em: number) => (width - 20) / (characters * em);

export function Mosaic({ groups, against }: { groups: Group[]; against: Against[] }) {
  const { filter, showGroup, historyPending } = useNota();
  const [ref, width] = useWidth<HTMLDivElement>();
  const height = Math.round(Math.min(400, Math.max(260, width * (width >= 480 ? 0.66 : 0.92))));
  const shown = groups.filter(({ group, amountMinor }) => group !== "own" && amountMinor > 0);
  // A tile cannot have negative area, so a Group with more refunds than payments joins the list below.
  const credits = groups.filter(({ group, amountMinor }) => group !== "own" && amountMinor < 0);
  const sum = shown.reduce((acc, { amountMinor }) => acc + amountMinor, 0);
  // A small Group gets a floor so its name and amount stay readable and tappable.
  const floor = sum * 0.05;
  const weighted = shown
    .map((group) => ({ ...group, weight: Math.max(group.amountMinor, floor) }))
    .sort((a, b) => (a.group === null ? 1 : b.group === null ? -1 : b.weight - a.weight));
  const weightSum = weighted.reduce((acc, { weight }) => acc + weight, 0);
  const area = (width + gap) * (height + gap);
  const tiles =
    width > 0
      ? squarify(
          weighted.map((group) => ({ ...group, area: (group.weight / weightSum) * area })),
          width + gap,
          height + gap,
        )
      : [];

  const levelOf = ({ group, amountMinor }: Group) =>
    standingOf(amountMinor, against.find((row) => row.group === group)?.usualMinor ?? null).level;
  const bare = tiles.filter((tile) => tile.w - gap < 64 || tile.h - gap < 44);

  return (
    <>
      <div
        ref={ref}
        className={styles.mosaic}
        data-filtered={filter === undefined ? undefined : ""}
        style={{ height: shown.length ? height : "auto" }}
      >
        {shown.length === 0 && <p className={styles.empty}>Belum ada pengeluaran bulan ini.</p>}
        {tiles.map((tile) => {
          const w = tile.w - gap;
          const h = tile.h - gap;
          const side = Math.min(w, h);
          const roomy = side >= 120;
          const tight = h < 58;
          const share = Math.round((tile.amountMinor / sum) * 100);
          const standing = standingOf(
            tile.amountMinor,
            against.find(({ group }) => group === tile.group)?.usualMinor ?? null,
            true,
          );
          const label = groupLabel(tile.group);
          const ideal = Math.min(24, Math.max(13, side * 0.12));
          const full = formatUnsignedAmount(tile.amountMinor);
          const short = compact(tile.amountMinor);
          const options = [full, short, short.slice(3)];
          const shown = bare.includes(tile)
            ? null
            : (options.find((text, index) => room(w, text.length, 0.68) >= (index ? 11 : ideal)) ??
              options[2]);
          const size = Math.floor(
            Math.max(10, Math.min(ideal, room(w, (shown ?? "").length, 0.68))),
          );
          const word = Math.max(...label.split(" ").map((part) => part.length));
          const labelSize = Math.floor(
            Math.max(11, Math.min(roomy ? 15 : 13, room(w, word, 0.56))),
          );
          const signed = w >= 28 && h >= 28 && standing.level !== null;
          // The sign sits beside the label when the longest word leaves room, else above it.
          const beside = w - 20 - word * 0.56 * labelSize >= 20;
          return (
            <button
              key={tile.group ?? "none"}
              className={cx(styles.tile, tile.group === null && styles.tileNone)}
              aria-pressed={filter === tile.group}
              aria-label={`${label}, ${formatUnsignedAmount(tile.amountMinor)}, ${share}% dari blok, ${historyPending ? "Memperbarui pembanding…" : standing.text}`}
              onClick={() => showGroup(filter === tile.group ? undefined : tile.group)}
              style={{
                ...ink(tile.group),
                transform: `translate(${tile.x}px, ${tile.y}px)`,
                width: w,
                height: h,
              }}
            >
              {signed && <Sign level={standing.level} className={styles.tileSign} />}
              {shown !== null && (
                <span
                  className={styles.tileLabel}
                  style={{
                    fontSize: labelSize,
                    ...(signed && (beside ? { paddingRight: 16 } : { marginTop: 16 })),
                  }}
                >
                  {label}
                </span>
              )}
              {shown !== null && !tight && (
                <span className={styles.tileFoot}>
                  {roomy && (
                    <span className={styles.tileMeta}>
                      {share}% ·{" "}
                      {standing.gap === null ? `${tile.count} pembayaran` : standing.text}
                    </span>
                  )}
                  <span className={cx(styles.num, styles.tileAmount)} style={{ fontSize: size }}>
                    {shown}
                  </span>
                </span>
              )}
            </button>
          );
        })}
      </div>
      {bare.length + credits.length > 0 && (
        <div className={styles.mosaicRest}>
          {bare.map((tile) => (
            <button
              key={tile.group ?? "none"}
              className={styles.restItem}
              aria-pressed={filter === tile.group}
              onClick={() => showGroup(filter === tile.group ? undefined : tile.group)}
            >
              <Dot group={tile.group} />
              {groupLabel(tile.group)}{" "}
              <span className={styles.num}>{compact(tile.amountMinor)}</span>
              <Sign level={levelOf(tile)} />
            </button>
          ))}
          {credits.map((credit) => (
            <button
              key={credit.group ?? "none"}
              className={styles.restItem}
              aria-pressed={filter === credit.group}
              onClick={() => showGroup(filter === credit.group ? undefined : credit.group)}
            >
              <Dot group={credit.group} />
              {groupLabel(credit.group)}{" "}
              <span className={styles.num}>+{compact(-credit.amountMinor)}</span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}
