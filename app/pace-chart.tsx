"use client";

import { useId, useRef, useState, type PointerEvent, type SyntheticEvent } from "react";
import { netAmount } from "./money";
import { dayLabel, daysInMonth, type MonthData } from "./month";

const width = 360;
const height = 144;
const inset = 12;

export function paceDayAt(clientX: number, left: number, chartWidth: number, days: number) {
  const x = ((clientX - left) / chartWidth) * width;
  return Math.max(
    1,
    Math.min(days, Math.round(((x - inset) / (width - 2 * inset)) * (days - 1)) + 1),
  );
}

export function paceDayForKey(key: string, day: number, days: number) {
  if (key === "Home") return 1;
  if (key === "End") return days;
  if (key === "ArrowLeft" || key === "ArrowDown") return Math.max(1, day - 1);
  if (key === "ArrowRight" || key === "ArrowUp") return Math.min(days, day + 1);
  return null;
}

export type PaceSelectionState = {
  selectedDay: number | null;
  capturedPointer: number | null;
};

export type PaceSelectionEvent =
  | {
      type: "pointer-down";
      pointerId: number;
      isPrimary: boolean;
      button: number;
      day: number | null;
    }
  | {
      type: "pointer-move";
      pointerId: number;
      pointerType: string;
      buttons: number;
      day: number | null;
    }
  | { type: "pointer-up"; pointerId: number; day: number | null }
  | { type: "pointer-cancel"; pointerId: number }
  | { type: "pointer-leave"; hasFocus: boolean }
  | { type: "lost-capture"; pointerId: number }
  | { type: "key"; key: string; days: number; lastShownDay: number }
  | { type: "focus"; lastShownDay: number }
  | { type: "blur" };

export const emptyPaceSelection: PaceSelectionState = {
  selectedDay: null,
  capturedPointer: null,
};

export function paceSelectionReducer(
  state: PaceSelectionState,
  event: PaceSelectionEvent,
): PaceSelectionState {
  switch (event.type) {
    case "pointer-down":
      if (!event.isPrimary || event.button !== 0 || state.capturedPointer !== null) return state;
      return { selectedDay: event.day ?? state.selectedDay, capturedPointer: event.pointerId };
    case "pointer-move":
      if (
        event.day === null ||
        (state.capturedPointer !== event.pointerId &&
          !(state.capturedPointer === null && event.pointerType === "mouse" && event.buttons === 0))
      )
        return state;
      return { ...state, selectedDay: event.day };
    case "pointer-up":
      if (state.capturedPointer !== event.pointerId) return state;
      return { selectedDay: event.day ?? state.selectedDay, capturedPointer: null };
    case "pointer-cancel":
      return state.capturedPointer === event.pointerId ? emptyPaceSelection : state;
    case "pointer-leave":
      return state.capturedPointer !== null || event.hasFocus
        ? state
        : { ...state, selectedDay: null };
    case "lost-capture":
      return state.capturedPointer === event.pointerId
        ? { ...state, capturedPointer: null }
        : state;
    case "key": {
      const day = paceDayForKey(event.key, state.selectedDay ?? event.lastShownDay, event.days);
      return day === null ? state : { ...state, selectedDay: day };
    }
    case "focus":
      return { ...state, selectedDay: event.lastShownDay };
    case "blur":
      return { ...state, selectedDay: null };
  }
}

export function paceScale(pace: MonthData["pace"]) {
  const values = [...pace.everydayMinor, ...(pace.normalMinor ?? []), 0];
  const min = Math.min(...values);
  const max = Math.max(...values);
  return (amount: number) =>
    max === min
      ? height - inset
      : height - inset - ((amount - min) / (max - min)) * (height - 2 * inset);
}

export function PaceReadout({
  date,
  everydayMinor,
  normalMinor,
}: {
  date: string | null;
  everydayMinor: number | undefined;
  normalMinor: number | null;
}) {
  return (
    <div className="pace-readout" aria-hidden="true">
      {date === null ? (
        normalMinor !== null && (
          <>
            <span>
              <span className="pace-key" />
              Everyday
            </span>
            <span>
              <span className="pace-key pace-normal" />
              Normal everyday
            </span>
          </>
        )
      ) : (
        <>
          <time dateTime={date}>{dayLabel(date, false)}</time>
          {everydayMinor !== undefined && (
            <span>
              <span className="pace-key" />
              <strong>{netAmount(everydayMinor)}</strong>
            </span>
          )}
          {normalMinor !== null && (
            <span>
              <span className="pace-key pace-normal" />
              <strong>{netAmount(normalMinor)}</strong>
            </span>
          )}
        </>
      )}
    </div>
  );
}

export function PaceChart({
  pace,
  month,
  today,
}: {
  pace: MonthData["pace"];
  month: string;
  today: string;
}) {
  const [selection, setSelection] = useState(emptyPaceSelection);
  // Pointer events can arrive before React paints the preceding selection.
  const selectionRef = useRef(emptyPaceSelection);
  const selected = selection.selectedDay;
  const id = useId();
  const days = daysInMonth(month);
  const lastShownDay = pace.everydayMinor.length;
  const day = selected ?? lastShownDay;
  const date = (day: number) => `${month}-${String(day).padStart(2, "0")}`;
  const x = (day: number) => inset + ((day - 1) / (days - 1)) * (width - 2 * inset);
  const percentX = (day: number) => `${(x(day) / width) * 100}%`;
  const y = paceScale(pace);
  const points = (amounts: number[]) =>
    amounts.map((amount, index) => `${x(index + 1)},${y(amount)}`).join(" ");
  const valueText = (day: number) => {
    const everyday = pace.everydayMinor[day - 1];
    const normal = pace.normalMinor?.[day - 1];
    return `${dayLabel(date(day), false)}.${everyday === undefined ? "" : ` Everyday ${netAmount(everyday)}.`} ${normal === undefined ? "Normal everyday unavailable." : `Normal everyday ${netAmount(normal)}.`}`;
  };
  const todayDay = month === today.slice(0, 7) ? Number(today.slice(8, 10)) : null;

  function pointerDay(event: PointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    return bounds.width > 0 ? paceDayAt(event.clientX, bounds.left, bounds.width, days) : null;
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
    <div className="pace">
      <p id={`${id}-instructions`} className="sr-only">
        Drag to read each day, or use the arrow keys. Home and End select the first and last day.
      </p>
      <PaceReadout
        date={selected === null ? null : date(day)}
        everydayMinor={pace.everydayMinor[day - 1]}
        normalMinor={pace.normalMinor?.[day - 1] ?? null}
      />
      <div
        className="pace-chart"
        role="slider"
        tabIndex={0}
        aria-label={`Everyday pace through ${valueText(lastShownDay)}`}
        aria-describedby={`${id}-instructions`}
        aria-valuemin={1}
        aria-valuemax={days}
        aria-valuenow={day}
        aria-valuetext={valueText(day)}
        style={{ touchAction: "pan-y" }}
        onFocus={(event) => dispatch({ type: "focus", lastShownDay }, event)}
        onBlur={(event) => dispatch({ type: "blur" }, event)}
        onKeyDown={(event) => dispatch({ type: "key", key: event.key, days, lastShownDay }, event)}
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
        <svg width="100%" height={height} aria-hidden="true">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            width="100%"
            height={height}
            preserveAspectRatio="none"
          >
            <line className="pace-baseline" x1={inset} x2={width - inset} y1={y(0)} y2={y(0)} />
            {pace.normalMinor !== null && (
              <polyline
                className="pace-line pace-normal"
                points={points(pace.normalMinor)}
                fill="none"
                stroke="var(--muted)"
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            )}
            <polyline
              className="pace-line pace-spent"
              points={points(pace.everydayMinor)}
              fill="none"
              stroke="var(--accent)"
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          {selected !== null && (
            <line
              className="pace-hairline"
              x1={percentX(day)}
              x2={percentX(day)}
              y1={inset}
              y2={height - inset}
            />
          )}
          {todayDay !== null && pace.everydayMinor[todayDay - 1] !== undefined && (
            <svg
              x={percentX(todayDay)}
              y={y(pace.everydayMinor[todayDay - 1])}
              width={1}
              height={1}
              overflow="visible"
            >
              <circle className="pace-today-ring" r={6} fill="var(--surface)" />
              <circle className="pace-today" r={4} fill="var(--accent)" />
            </svg>
          )}
        </svg>
        <div className="pace-axis" aria-hidden="true">
          <span>{dayLabel(date(1), false)}</span>
          <span>{dayLabel(date(days), false)}</span>
        </div>
      </div>
      <table className="sr-only">
        <caption>Daily Everyday pace for {month}</caption>
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">Everyday</th>
            <th scope="col">Normal everyday</th>
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: days }, (_, index) => (
            <tr key={index}>
              <th scope="row">{dayLabel(date(index + 1), false)}</th>
              <td>
                {pace.everydayMinor[index] === undefined
                  ? ""
                  : netAmount(pace.everydayMinor[index])}
              </td>
              <td>
                {pace.normalMinor === null ? "Unavailable" : netAmount(pace.normalMinor[index])}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
