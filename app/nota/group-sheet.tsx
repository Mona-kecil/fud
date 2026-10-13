"use client";

import { useEffect, useRef } from "react";
import { Drawer } from "vaul";
import { groups, type GroupId } from "../../convex/groups";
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
  const { wide } = useNota();
  const heading = useRef<HTMLHeadingElement>(null);
  const current = sheet.payees[sheet.index];
  const errors = sheet.errors.filter(({ request }) => sheet.requests.includes(request));
  const pending = sheet.pending.filter(({ request }) => sheet.requests.includes(request));
  const payee = current ?? (sheet.hadFailure ? undefined : sheet.payees.at(-1));
  const saving = pending.length > 0 && (!current || sheet.remove);
  const suggestion =
    current?.group === null
      ? suggestions.find(({ name }) => name === current.name)?.group
      : undefined;

  // Each step moves focus to the next Payee's name, so a screen reader hears the new question.
  useEffect(() => {
    if (sheet.open) heading.current?.focus();
  }, [sheet.open, sheet.index, payee?.name]);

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
        >
          {!wide && <Drawer.Handle className={styles.handle} />}
          {(!payee || sheet.payees.length > 1) && (
            <p className={cx(styles.rowSub, styles.num)}>
              {payee
                ? `${Math.min(sheet.index + 1, sheet.payees.length)} of ${sheet.payees.length}`
                : "Done"}
            </p>
          )}
          <Drawer.Title ref={heading} tabIndex={-1} className={styles.sheetTitle}>
            {payee ? displayName(payee.counterparty) || "No name provided" : "Payees reviewed"}
          </Drawer.Title>
          <Drawer.Description
            className={styles.rowSub}
            style={{ whiteSpace: "normal" }}
            hidden={!payee}
          >
            The choice applies to every payment to this Payee.
          </Drawer.Description>
          {payee ? (
            <div className={styles.sheetBody}>
              <p className={styles.sheetAmount}>
                <span className={styles.num}>{netAmount(payee.amountMinor)}</span>{" "}
                <span className={styles.muted}>{period}</span>
              </p>
              {payee.otherAmounts.map(({ currency, amountMinor }) => (
                <p className={cx(styles.rowSub, styles.num)} key={currency}>
                  {netAmount(amountMinor, currency)} · not counted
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
                        {groupLabel(suggestion)} · Suggested
                      </span>
                    </button>
                  )}
                  {groups.map(({ id }) => (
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
                            Transfers between your accounts. Not in Spent.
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
                      Remove group
                    </button>
                  )}
                </>
              )}
              {saving && (
                <p className={styles.rowSub} role="status">
                  Saving groups…
                </p>
              )}
            </div>
          ) : (
            <p className={styles.rowSub} role="status">
              {saving ? "Saving groups…" : "Some groups could not be saved."}
            </p>
          )}
          <SaveErrors errors={errors} onRetry={(error) => onSave(error.name, error.group, false)} />
          {!payee && (
            <button className={styles.button} onClick={onClose}>
              Done
            </button>
          )}
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
