"use client";

import type { ReactNode } from "react";
import type { GroupId } from "../../convex/groups";
import { formatUnsignedAmount, netAmount } from "../money";
import { displayName } from "../month";
import type { Level } from "../standing";
import { cx, ink } from "./context";
import { useRolling } from "./hooks";
import styles from "./nota.module.css";

export function Slip({
  children,
  id,
  className,
}: {
  children: ReactNode;
  id?: string;
  className?: string;
}) {
  return (
    <section className={styles.slipShadow} id={id}>
      <div className={cx(styles.slip, className)}>{children}</div>
    </section>
  );
}

export function SlipHead({ title, meta }: { title: string; meta?: ReactNode }) {
  return (
    <header className={styles.slipHead}>
      <h2 className={styles.slipTitle}>{title}</h2>
      {meta !== undefined && <div className={cx(styles.slipMeta, styles.num)}>{meta}</div>}
    </header>
  );
}

export function Rolling({
  value,
  currency = "IDR",
  signed = false,
  className,
}: {
  value: number;
  currency?: string;
  // A net total can dip below zero when refunds outweigh payments.
  signed?: boolean;
  className?: string;
}) {
  const shown = useRolling(value);
  const text = signed ? netAmount(shown, currency) : formatUnsignedAmount(shown, currency);
  return <span className={cx(styles.num, className)}>{text}</span>;
}

/**
 * A warning sign: an amber triangle above usual, a red disc far above it.
 * Each has its own shape, so the warning still reads without its colour.
 */
export function Sign({ level, className }: { level: Level; className?: string }) {
  if (level !== "far" && level !== "above") return null;
  return (
    <svg
      className={cx(styles.sign, className)}
      data-level={level}
      viewBox="0 0 16 16"
      role="img"
      aria-label={level === "far" ? "Far above usual" : "Above usual"}
    >
      {level === "far" ? (
        <circle cx="8" cy="8" r="7" />
      ) : (
        <path d="M8 1.5 15 14.5H1z" strokeLinejoin="round" />
      )}
      <path className={styles.signMark} d={level === "far" ? "M8 4.2v4.6" : "M8 6v4"} />
      <circle className={styles.signDot} cx="8" cy={level === "far" ? 11.4 : 12.3} r="1" />
    </svg>
  );
}

/** The Group's ink at text size: the same colour its tile or band carries. */
export function Dot({ group }: { group: GroupId | null }) {
  return <span className={styles.dot} style={ink(group)} aria-hidden="true" />;
}

/** Saves that failed, each with its own retry. */
export function SaveErrors<T extends { counterparty: string; request: number }>({
  errors,
  onRetry,
  action = "save",
}: {
  errors: T[];
  onRetry: (error: T) => void;
  action?: string;
}) {
  return errors.map((error) => (
    <p className={styles.failure} role="alert" key={error.request}>
      Couldn&apos;t {action} {displayName(error.counterparty) || "No name provided"}.
      <button className={styles.chip} onClick={() => onRetry(error)}>
        Try again
      </button>
    </p>
  ));
}
