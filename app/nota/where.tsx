"use client";

import { formatUnsignedAmount } from "../money";
import { dayLabel, type Against } from "../month";
import { standing, cx, groupLabel, ink, useMonth, useNota, type View } from "./context";
import { BlocksIcon, TallyIcon } from "./icons";
import { Mosaic } from "./mosaic";
import { Dot, Rolling, Sign, Slip } from "./paper";
import styles from "./nota.module.css";

/** One Group against its usual: the bar is this month, the tick is where a usual month stood. */
export function AgainstRow({
  row,
  top,
  pressed,
  usualLabel = "biasanya",
  onClick,
  children,
}: {
  row: Against;
  top: number;
  pressed?: boolean;
  usualLabel?: string;
  onClick: () => void;
  children?: React.ReactNode;
}) {
  const { historyPending } = useNota();
  const { text, level } = standing(row.amountMinor, row.usualMinor);
  return (
    <button
      className={cx(styles.row, styles.againstRow)}
      style={ink(row.group)}
      aria-pressed={pressed}
      onClick={onClick}
    >
      <span className={styles.rowText}>
        <span className={styles.line}>
          <Dot group={row.group} />
          <span className={styles.name}>{groupLabel(row.group)}</span>
          <Sign level={level} />
          <span className={styles.leader} />
          <Rolling value={row.amountMinor} signed className={styles.amount} />
        </span>
        <span className={styles.againstTrack} aria-hidden="true">
          <span
            className={styles.againstBar}
            style={{ width: `${(Math.max(0, row.amountMinor) / top) * 100}%` }}
          />
          {!!row.usualMinor && (
            <span
              className={styles.againstTick}
              style={{ left: `${(row.usualMinor / top) * 100}%` }}
            />
          )}
        </span>
        <span className={cx(styles.rowSub, styles.againstSub)}>
          <span className={styles.level} data-level={level ?? undefined}>
            {historyPending ? "Memperbarui pembanding…" : text}
          </span>
          {!!row.usualMinor && (
            <span className={styles.num}>
              {usualLabel} {formatUnsignedAmount(row.usualMinor)}
            </span>
          )}
        </span>
        {children}
      </span>
    </button>
  );
}

const choices: { id: View; label: string; Icon: () => React.ReactNode }[] = [
  { id: "tally", label: "Kebiasaan", Icon: TallyIcon },
  { id: "blocks", label: "Blok", Icon: BlocksIcon },
];

const steps: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/** A two-way switch whose thumb slides, so the change reads as one control moving. */
export function ViewSwitch() {
  const { view, setView } = useNota();
  // A radio group is one tab stop; arrows move the choice and the focus together.
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = steps[event.key];
    if (!step) return;
    event.preventDefault();
    const index =
      (choices.findIndex(({ id }) => id === view) + step + choices.length) % choices.length;
    setView(choices[index].id);
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[index]?.focus();
  };
  return (
    <div
      className={styles.segment}
      role="radiogroup"
      aria-label="Tampilan kategori"
      data-view={view}
      onKeyDown={onKeyDown}
    >
      <span className={styles.segmentThumb} aria-hidden="true" />
      {choices.map(({ id, label, Icon }) => (
        <button
          key={id}
          role="radio"
          aria-checked={view === id}
          tabIndex={view === id ? 0 : -1}
          className={styles.segmentItem}
          onClick={() => setView(id)}
        >
          <Icon />
          {label}
        </button>
      ))}
    </div>
  );
}

// Each sign carries its own label, so the key only serves the eye.
function SignKey() {
  return (
    <span className={styles.signKey} aria-hidden="true">
      <span>
        <Sign level="above" />
        Di atas kebiasaan
      </span>
      <span>
        <Sign level="far" />
        Jauh di atas kebiasaan
      </span>
    </span>
  );
}

function OwnLine() {
  const own = useMonth().groups.find(({ group }) => group === "own");
  if (!own) return null;
  return (
    <p className={cx(styles.rowSub, styles.ownLine)}>
      <Dot group="own" />
      Rekening sendiri memindahkan{" "}
      <span className={styles.num}>{formatUnsignedAmount(own.amountMinor)}</span>. Di luar
      pengeluaran.
    </p>
  );
}

function TallyRows() {
  const { filter, showGroup } = useNota();
  const rows = useMonth()
    .against.filter(({ amountMinor, usualMinor }) => amountMinor !== 0 || !!usualMinor)
    .sort((a, b) => (a.group === null ? 1 : b.group === null ? -1 : b.amountMinor - a.amountMinor));
  const top = Math.max(
    1,
    ...rows.flatMap(({ amountMinor, usualMinor }) => [amountMinor, usualMinor ?? 0]),
  );
  if (rows.length === 0) return <p className={styles.empty}>Belum ada pengeluaran bulan ini.</p>;
  return rows.map((row) => (
    <AgainstRow
      key={row.group ?? "none"}
      row={row}
      top={top}
      pressed={filter === row.group}
      onClick={() => showGroup(filter === row.group ? undefined : row.group)}
    />
  ));
}

export function WhereSlip() {
  const { live, view, filter, showGroup, historyPending } = useNota();
  const data = useMonth();
  const { month, currentMonth, today } = live;
  const current = month === currentMonth;
  // Blocks draw only Groups that spent; a Group whose refunds outweigh its payments sits outside them.
  const counted = data.groups.filter(({ group }) => group !== "own");
  const paid = counted.reduce((sum, { amountMinor }) => sum + Math.max(0, amountMinor), 0);
  const back = counted.reduce((sum, { amountMinor }) => sum - Math.min(0, amountMinor), 0);
  const note = historyPending ? (
    "Memperbarui pembanding…"
  ) : view === "blocks" ? (
    back > 0 ? (
      <>
        Bagian dari <span className={styles.num}>{formatUnsignedAmount(paid)}</span> sebelum{" "}
        <span className={styles.num}>{formatUnsignedAmount(back)}</span> dikembalikan
      </>
    ) : (
      <>
        Bagian dari <span className={styles.num}>{formatUnsignedAmount(data.spentMinor)}</span>{" "}
        pengeluaran
      </>
    )
  ) : current ? (
    `Dibanding kebiasaan sampai ${dayLabel(today, false)}`
  ) : (
    "Dibanding kebiasaan sebulan"
  );
  return (
    <Slip>
      <header className={styles.slipHead} style={{ alignItems: "center", marginBottom: 0 }}>
        <h2 className={styles.slipTitle}>Kategori</h2>
        <ViewSwitch />
      </header>
      <div className={styles.whereNote}>
        <span role={historyPending ? "status" : undefined}>{note}</span>
        {filter !== undefined ? (
          <button className={styles.chip} onClick={() => showGroup(undefined)}>
            Tampilkan semua
          </button>
        ) : (
          !historyPending && <SignKey />
        )}
      </div>
      <div key={view} className={styles.swap}>
        {view === "blocks" && !historyPending ? (
          <Mosaic groups={data.groups} against={data.against} />
        ) : (
          <TallyRows />
        )}
      </div>
      <OwnLine />
    </Slip>
  );
}
