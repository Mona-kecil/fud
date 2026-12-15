// Pace selection: which day the readout shows while a pointer or key moves across the chart.

/** The day under a pointer: the chart spans day 1 at its left edge to the last day at its right. */
export function paceDayAt(clientX: number, left: number, chartWidth: number, days: number) {
  const ratio = Math.min(1, Math.max(0, (clientX - left) / chartWidth));
  return Math.round(ratio * (days - 1)) + 1;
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

// Both charts anchor bars at zero, even when refunds outweigh all spending.
export function spendingBars(values: number[]) {
  const low = Math.min(0, ...values);
  const range = Math.max(0, ...values) - low || 1;
  const position = (value: number) => (value - low) / range;
  return {
    position,
    bottom: (value: number) => `${position(Math.min(0, value)) * 100}%`,
    height: (value: number) => `${(Math.abs(value) / range) * 100}%`,
  };
}

// Keep both lines on the same scale with headroom for the dots.
export function paceScale(values: number[], top: number, floor: number) {
  const max = Math.max(0, ...values) * 1.06 || 1;
  const min = Math.min(0, ...values);
  return (amount: number) => floor - ((amount - min) / (max - min)) * (floor - top);
}
