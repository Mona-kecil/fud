"use client";

import { useId, useRef, useState, type PointerEvent, type SyntheticEvent } from "react";
import { formatUnsignedAmount, netAmount } from "../money";
import { dayLabel, daysInMonth } from "../month";
import {
  emptyPaceSelection,
  paceDayAt,
  paceScale,
  paceSelectionReducer,
  type PaceSelectionEvent,
} from "../pace";
import { cx, standing } from "./context";
import { useWidth } from "./hooks";
import styles from "./nota.module.css";

const top = 20;
const bottom = 22;

export function Pace({
  month,
  current,
  everyday,
  usual,
  pending = false,
}: {
  month: string;
  current: boolean;
  everyday: number[];
  usual: number[] | null;
  pending?: boolean;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const id = useId();
  const days = daysInMonth(month);
  const shown = everyday.length;
  const [selection, setSelection] = useState(emptyPaceSelection);
  // Pointer events can arrive before React paints the selection before them.
  const selectionRef = useRef(emptyPaceSelection);
  const selected = selection.selectedDay;
  const day = selected ?? shown;
  const height = width >= 480 ? 200 : 172;
  const floor = height - bottom;
  const x = (index: number) => (index / Math.max(1, days - 1)) * width;
  const y = paceScale([...everyday, ...(usual ?? [])], top, floor);
  const base = y(0);
  const line = (values: number[]) =>
    values
      .map((value, index) => `${index ? "L" : "M"}${x(index).toFixed(1)} ${y(value).toFixed(1)}`)
      .join("");
  const area = (values: number[]) =>
    `${line(values)}L${x(values.length - 1).toFixed(1)} ${base}L0 ${base}Z`;
  const ceiling = (values: number[]) => `${line(values)}L${x(values.length - 1).toFixed(1)} 0L0 0Z`;

  const date = (day: number) => `${month}-${String(day).padStart(2, "0")}`;
  const spent = day <= shown ? everyday[day - 1] : null;
  const normal = usual?.[day - 1] ?? null;
  const against = spent === null ? null : standing(spent, normal);
  const valueText = (day: number) => {
    const spent = everyday[day - 1];
    const normal = usual?.[day - 1];
    return `${dayLabel(date(day), false)}.${spent === undefined ? " Belum ada pengeluaran." : ` Harian ${netAmount(spent)}.`} ${pending ? "Memperbarui pembanding…" : normal === undefined ? "Belum ada pembanding." : `Biasanya ${netAmount(normal)}.`}`;
  };
  const ticks = [1, 8, 15, 22, days];

  function pointerDay(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width === 0) return null;
    // Past today only the usual line has anything to say.
    const next = paceDayAt(event.clientX, box.left, box.width, days);
    return usual ? next : Math.min(next, shown);
  }

  function dispatch(action: PaceSelectionEvent, event: SyntheticEvent<HTMLDivElement>) {
    const previous = selectionRef.current;
    const next = paceSelectionReducer(previous, action);
    if (next === previous) return;
    if (action.type === "key") event.preventDefault();
    if (previous.capturedPointer === null && next.capturedPointer !== null) {
      event.currentTarget.setPointerCapture(next.capturedPointer);
    }
    selectionRef.current = next;
    setSelection(next);
    if (
      action.type === "pointer-up" &&
      previous.capturedPointer !== null &&
      event.currentTarget.hasPointerCapture(previous.capturedPointer)
    )
      event.currentTarget.releasePointerCapture(previous.capturedPointer);
  }

  return (
    <div>
      <p id={`${id}-how`} className={styles.srOnly}>
        Geser untuk membaca tiap hari, atau gunakan tombol panah. Home dan End memilih hari pertama
        dan terakhir.
      </p>
      <div className={styles.paceReadout} aria-hidden="true">
        <div className={styles.line}>
          <span className={styles.paceDay}>
            {current && day === shown ? "Hari ini, " : ""}
            {dayLabel(date(day), false)}
          </span>
          <span className={styles.leader} />
          <span
            className={cx(styles.num, styles.paceGap, styles.level)}
            data-level={against?.level ?? undefined}
          >
            {pending ? "Memperbarui pembanding…" : against === null ? "Belum ada" : against.text}
          </span>
        </div>
        <p className={styles.paceKeys}>
          <span>
            <span className={styles.keyLine} />
            Harian <b className={styles.num}>{spent === null ? "—" : netAmount(spent)}</b>
          </span>
          {normal !== null && (
            <span>
              <span className={styles.keyDash} />
              Biasanya <b className={styles.num}>{formatUnsignedAmount(normal)}</b>
            </span>
          )}
        </p>
      </div>
      <div
        ref={ref}
        className={styles.paceChart}
        style={{ height, touchAction: "pan-y" }}
        data-noswipe=""
        role="slider"
        tabIndex={0}
        aria-label={`Pengeluaran harian sampai ${valueText(shown)}`}
        aria-describedby={`${id}-how`}
        aria-valuemin={1}
        aria-valuemax={days}
        aria-valuenow={day}
        aria-valuetext={valueText(day)}
        onFocus={(event) => dispatch({ type: "focus", lastShownDay: shown }, event)}
        onBlur={(event) => dispatch({ type: "blur" }, event)}
        onKeyDown={(event) =>
          dispatch({ type: "key", key: event.key, days, lastShownDay: shown }, event)
        }
        onPointerDown={(event) =>
          dispatch(
            {
              type: "pointer-down",
              pointerId: event.pointerId,
              isPrimary: event.isPrimary,
              button: event.button,
              day: pointerDay(event),
            },
            event,
          )
        }
        onPointerMove={(event) =>
          dispatch(
            {
              type: "pointer-move",
              pointerId: event.pointerId,
              pointerType: event.pointerType,
              buttons: event.buttons,
              day: pointerDay(event),
            },
            event,
          )
        }
        onPointerUp={(event) =>
          dispatch(
            { type: "pointer-up", pointerId: event.pointerId, day: pointerDay(event) },
            event,
          )
        }
        onPointerCancel={(event) =>
          dispatch({ type: "pointer-cancel", pointerId: event.pointerId }, event)
        }
        onLostPointerCapture={(event) =>
          dispatch({ type: "lost-capture", pointerId: event.pointerId }, event)
        }
        onPointerLeave={(event) =>
          dispatch(
            { type: "pointer-leave", hasFocus: document.activeElement === event.currentTarget },
            event,
          )
        }
      >
        {width > 0 && (
          <svg width={width} height={height} aria-hidden="true">
            {usual && (
              <defs>
                <clipPath id={`${id}over`}>
                  <path d={ceiling(usual)} />
                </clipPath>
                <clipPath id={`${id}under`}>
                  <path d={ceiling(everyday)} />
                </clipPath>
              </defs>
            )}
            {[1 / 3, 2 / 3].map((level) => (
              <line
                key={level}
                className={styles.paceGrid}
                x1={0}
                x2={width}
                y1={top + (floor - top) * level}
                y2={top + (floor - top) * level}
              />
            ))}
            <line className={styles.paceBase} x1={0} x2={width} y1={base} y2={base} />
            {usual && shown > 0 && (
              <>
                {/* Red where Everyday ran above usual; a pale wash where it stayed under. */}
                <path className={styles.paceOver} d={area(everyday)} clipPath={`url(#${id}over)`} />
                <path
                  className={styles.paceUnder}
                  d={area(usual.slice(0, shown))}
                  clipPath={`url(#${id}under)`}
                />
              </>
            )}
            {usual && <path className={styles.paceUsual} d={line(usual)} />}
            {shown > 0 && <path className={styles.paceLine} d={line(everyday)} />}
            {current && shown < days && shown > 0 && (
              <g className={styles.paceToday}>
                <line x1={x(shown - 1)} x2={x(shown - 1)} y1={top - 4} y2={floor} />
                <text x={x(shown - 1)} y={10} textAnchor="middle">
                  Hari ini
                </text>
              </g>
            )}
            {selected !== null && (
              <line
                className={styles.paceCursor}
                x1={x(day - 1)}
                x2={x(day - 1)}
                y1={top - 4}
                y2={floor}
              />
            )}
            {normal !== null && (
              <circle className={styles.paceUsualDot} cx={x(day - 1)} cy={y(normal)} r={3.5} />
            )}
            {spent !== null && (
              <circle
                className={styles.paceDot}
                data-over={(against?.gap ?? 0) > 0 ? "" : undefined}
                cx={x(day - 1)}
                cy={y(spent)}
                r={4.5}
              />
            )}
            {ticks.map((tick) => (
              <text
                key={tick}
                className={styles.paceAxis}
                x={x(tick - 1)}
                y={height - 6}
                textAnchor={tick === 1 ? "start" : tick === days ? "end" : "middle"}
              >
                {tick}
              </text>
            ))}
          </svg>
        )}
      </div>
    </div>
  );
}
