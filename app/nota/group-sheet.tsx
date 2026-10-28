"use client";

import { useEffect, useEffectEvent, useRef } from "react";
import { Drawer } from "vaul";
import { groups, type GroupId } from "../../domain/groups";
import { netAmount } from "../money";
import { displayName, type GroupSuggestion, type SheetState } from "../month";
import { cx, groupLabel, useNota } from "./context";
import { CheckIcon } from "./icons";
import { Dot, SaveErrors } from "./paper";
import styles from "./nota.module.css";

/** Puts Payees into Groups: one Payee to change, or several to step through. */
export function GroupSheet({
  sheet,
  suggestions,
  period,
  onClose,
  onSave,
}: {
  sheet: SheetState;
  suggestions: readonly GroupSuggestion[];
  period: string;
  onClose: () => void;
  onSave: (name: string, group: GroupId | null, advance: boolean) => void;
}) {
  const { wide, live } = useNota();
  const heading = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const historyStep = useRef<
    { kind: "closed" } | { kind: "open"; id: string } | { kind: "closing" }
  >({ kind: "closed" });
  const current = sheet.payees[sheet.index];
  const errors = sheet.errors.filter(({ request }) => sheet.requests.includes(request));
  const pending = sheet.pending.filter(({ request }) => sheet.requests.includes(request));
  const payee = current ?? (sheet.hadFailure ? undefined : sheet.payees.at(-1));
  const saving =
    (pending.length > 0 && (!current || sheet.remove)) ||
    sheet.pending.some(({ name }) => name === current?.name);
  const suggestion =
    current?.group === null
      ? suggestions.find(
          ({ name, group }) =>
            name === current.name && (!live.preferences || live.preferences.groups.includes(group)),
        )?.group
      : undefined;

  // Each step moves focus to the next Payee's name, so a screen reader hears the new question.
  useEffect(() => {
    if (sheet.open) heading.current?.focus();
  }, [sheet.open, sheet.index, payee?.name]);

  const syncHistory = useEffectEvent((traversed: boolean, previousIndex?: number) => {
    const marker: unknown = window.history.state?.fudGroupSheet;
    const step = historyStep.current;
    if (step.kind === "open" && marker !== step.id) {
      historyStep.current = { kind: "closed" };
      onClose();
      if (typeof marker !== "string") return;
    }
    if (traversed && step.kind === "closing") historyStep.current = { kind: "closed" };
    const current = historyStep.current;
    if (current.kind === "closed") {
      if (typeof marker === "string") {
        const navigation = window.navigation;
        if (navigation) {
          const index = navigation.currentEntry?.index;
          const forward =
            previousIndex !== undefined &&
            index !== undefined &&
            previousIndex < index &&
            navigation.canGoForward;
          historyStep.current = { kind: "closing" };
          window.history.go(forward ? 1 : -1);
        } else window.history.replaceState(null, "");
      } else if (sheet.open && !wide) {
        const id = crypto.randomUUID();
        historyStep.current = { kind: "open", id };
        window.history.pushState({ fudGroupSheet: id }, "");
      }
    } else if (current.kind === "open" && (!sheet.open || wide)) {
      if (marker === current.id) {
        historyStep.current = { kind: "closing" };
        window.history.back();
      } else historyStep.current = { kind: "closed" };
    }
  });

  useEffect(() => {
    const navigation = window.navigation;
    if (navigation) {
      const traverse = (event: NavigationCurrentEntryChangeEvent) =>
        syncHistory(
          event.navigationType === "traverse",
          event.navigationType === "traverse" ? event.from.index : undefined,
        );
      navigation.addEventListener("currententrychange", traverse);
      if (historyStep.current.kind === "closed")
        syncHistory(
          navigation.activation?.navigationType === "traverse",
          navigation.activation?.from?.index,
        );
      return () => navigation.removeEventListener("currententrychange", traverse);
    }
    const traverse = () => syncHistory(true);
    window.addEventListener("popstate", traverse);
    return () => window.removeEventListener("popstate", traverse);
  }, []);

  useEffect(() => {
    syncHistory(false);
  }, [sheet.open, wide]);

  return (
    <Drawer.Root
      open={sheet.open}
      onOpenChange={(open) => !open && onClose()}
      direction={wide ? "right" : "bottom"}
    >
      <Drawer.Portal>
        <Drawer.Overlay className={styles.overlay} />
        <Drawer.Content
          className={cx(styles.theme, styles.sheet)}
          data-side={wide ? "" : undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            trigger.current =
              document.activeElement instanceof HTMLElement ? document.activeElement : null;
            heading.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus({ preventScroll: true });
          }}
        >
          {!wide && <Drawer.Handle className={styles.handle} />}
          {(!payee || sheet.payees.length > 1) && (
            <p className={cx(styles.rowSub, styles.num)}>
              {payee
                ? `${Math.min(sheet.index + 1, sheet.payees.length)} dari ${sheet.payees.length}`
                : "Selesai"}
            </p>
          )}
          <Drawer.Title ref={heading} tabIndex={-1} className={styles.sheetTitle}>
            {payee ? displayName(payee.counterparty) || "Tanpa nama" : "Penerima sudah diperiksa"}
          </Drawer.Title>
          <Drawer.Description
            className={styles.rowSub}
            style={{ whiteSpace: "normal" }}
            hidden={!payee}
          >
            Kategori berlaku untuk semua transaksi penerima ini.
          </Drawer.Description>
          {payee ? (
            <div className={styles.sheetBody}>
              <p className={styles.sheetAmount}>
                <span className={styles.num}>{netAmount(payee.amountMinor)}</span>{" "}
                <span className={styles.muted}>{period}</span>
              </p>
              {payee.otherAmounts.map(({ currency, amountMinor }) => (
                <p className={cx(styles.rowSub, styles.num)} key={currency}>
                  {netAmount(amountMinor, currency)} · tidak dihitung
                </p>
              ))}
              {current && (
                <>
                  {suggestion && (
                    <button
                      className={cx(styles.row, styles.suggestion)}
                      disabled={saving}
                      onClick={() => onSave(current.name, suggestion, true)}
                    >
                      <span className={styles.name}>
                        <Dot group={suggestion} />
                        {groupLabel(suggestion)} · Saran
                      </span>
                    </button>
                  )}
                  {groups
                    .filter(
                      ({ id }) =>
                        !live.preferences ||
                        live.preferences.groups.includes(id) ||
                        id === "own" ||
                        id === current.group,
                    )
                    .map(({ id }) => (
                      <button
                        key={id}
                        className={styles.row}
                        aria-pressed={current.group === id}
                        disabled={saving}
                        onClick={() => onSave(current.name, id, true)}
                      >
                        <span className={styles.rowText}>
                          <span className={styles.name}>
                            <Dot group={id} />
                            {groupLabel(id)}
                          </span>
                          {id === "own" && (
                            <span className={styles.rowSub}>
                              Transfer antar rekening sendiri. Di luar pengeluaran.
                            </span>
                          )}
                        </span>
                        {current.group === id && (
                          <span className={styles.check}>
                            <CheckIcon />
                          </span>
                        )}
                      </button>
                    ))}
                  {sheet.remove && (
                    <button
                      className={styles.button}
                      data-quiet=""
                      disabled={saving}
                      onClick={() => onSave(current.name, null, true)}
                    >
                      Hapus kategori
                    </button>
                  )}
                </>
              )}
              {saving && (
                <p className={styles.rowSub} role="status">
                  Menyimpan kategori…
                </p>
              )}
            </div>
          ) : (
            <p className={styles.rowSub} role="status">
              {saving ? "Menyimpan kategori…" : "Ada kategori yang belum tersimpan."}
            </p>
          )}
          <SaveErrors errors={errors} onRetry={(error) => onSave(error.name, error.group, false)} />
          {!payee && (
            <button className={styles.button} onClick={onClose}>
              Selesai
            </button>
          )}
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
