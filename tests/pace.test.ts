import { expect, test } from "vitest";
import {
  emptyPaceSelection,
  paceSelectionReducer,
  spendingBars,
  type PaceSelectionEvent,
  type PaceSelectionState,
} from "../app/pace";

test("daily and monthly spending bars share a zero line with refunds below it", () => {
  const bars = spendingBars([-20, -5, 0, 80]);
  expect(bars.bottom(80)).toBe("20%");
  expect(bars.height(80)).toBe("80%");
  expect(bars.bottom(-5)).toBe("15%");
  expect(bars.height(-5)).toBe("5%");
  expect(bars.position(-10)).toBe(0.1);
  expect(spendingBars([-20, -10]).position(0)).toBe(1);
  expect(spendingBars([0, 0]).height(0)).toBe("0%");
});

const down = (pointerId = 1, day = 9): Extract<PaceSelectionEvent, { type: "pointer-down" }> => ({
  type: "pointer-down",
  pointerId,
  day,
  isPrimary: true,
  button: 0,
});
const move = (
  pointerType: string,
  pointerId = 1,
  day = 12,
  buttons = 0,
): Extract<PaceSelectionEvent, { type: "pointer-move" }> => ({
  type: "pointer-move",
  pointerType,
  pointerId,
  day,
  buttons,
});
const captured = (): PaceSelectionState => paceSelectionReducer(emptyPaceSelection, down());

test("an idle mouse hover scrubs without capturing", () => {
  expect(paceSelectionReducer(emptyPaceSelection, move("mouse"))).toEqual({
    selectedDay: 12,
    capturedPointer: null,
  });
});

test("a mouse move with buttons pressed cannot start scrubbing", () => {
  expect(paceSelectionReducer(emptyPaceSelection, move("mouse", 1, 12, 1))).toBe(
    emptyPaceSelection,
  );
});

test.each(["touch", "pen"])("a %s move before pointer down does nothing", (pointerType) => {
  expect(paceSelectionReducer(emptyPaceSelection, move(pointerType))).toBe(emptyPaceSelection);
});

test("primary pointer down captures its id and selects its day", () => {
  expect(captured()).toEqual({ selectedDay: 9, capturedPointer: 1 });
});

test("a non-primary pointer cannot start scrubbing", () => {
  expect(paceSelectionReducer(emptyPaceSelection, { ...down(), isPrimary: false })).toBe(
    emptyPaceSelection,
  );
});

test("a secondary button cannot start scrubbing", () => {
  expect(paceSelectionReducer(emptyPaceSelection, { ...down(), button: 2 })).toBe(
    emptyPaceSelection,
  );
});

test.each(["touch", "pen", "mouse"])("a captured %s scrubs with its own id", (pointerType) => {
  expect(paceSelectionReducer(captured(), move(pointerType, 1, 12, 1))).toEqual({
    selectedDay: 12,
    capturedPointer: 1,
  });
});

test("a second pointer down is ignored even when marked primary", () => {
  const state = captured();
  expect(paceSelectionReducer(state, down(2, 20))).toBe(state);
});

test.each(["touch", "pen", "mouse"])(
  "a second %s move is ignored while one pointer is captured",
  (pointerType) => {
    const state = captured();
    expect(paceSelectionReducer(state, move(pointerType, 2, 20))).toBe(state);
  },
);

test("pointer up selects its final day, releases capture, and retains the selection", () => {
  const moved = paceSelectionReducer(captured(), move("touch", 1, 12, 1));
  const released = paceSelectionReducer(moved, { type: "pointer-up", pointerId: 1, day: 14 });
  expect(released).toEqual({ selectedDay: 14, capturedPointer: null });
  expect(paceSelectionReducer(released, move("touch", 1, 20))).toBe(released);
});

test("pointer up without a measurable day keeps the preceding selection", () => {
  expect(paceSelectionReducer(captured(), { type: "pointer-up", pointerId: 1, day: null })).toEqual(
    {
      selectedDay: 9,
      capturedPointer: null,
    },
  );
});

test("pointer cancel clears the selection and capture", () => {
  expect(paceSelectionReducer(captured(), { type: "pointer-cancel", pointerId: 1 })).toEqual(
    emptyPaceSelection,
  );
});

test.each(["pointer-up", "pointer-cancel", "lost-capture"] as const)(
  "a second pointer's %s cannot change the capture or selection",
  (type) => {
    const state = captured();
    const event = type === "pointer-up" ? { type, pointerId: 2, day: 20 } : { type, pointerId: 2 };
    expect(paceSelectionReducer(state, event)).toBe(state);
  },
);

test("lost capture releases the pointer and keeps the selected day", () => {
  const state = paceSelectionReducer(captured(), { type: "lost-capture", pointerId: 1 });
  expect(state).toEqual({ selectedDay: 9, capturedPointer: null });
  expect(paceSelectionReducer(state, move("touch"))).toBe(state);
  expect(paceSelectionReducer(state, down(2, 20))).toEqual({
    selectedDay: 20,
    capturedPointer: 2,
  });
});

test("leave clears an unfocused hover selection", () => {
  const state = paceSelectionReducer(emptyPaceSelection, move("mouse"));
  expect(paceSelectionReducer(state, { type: "pointer-leave", hasFocus: false })).toEqual(
    emptyPaceSelection,
  );
});

test("leave keeps the selection while the chart has focus", () => {
  const state = { selectedDay: 9, capturedPointer: null };
  expect(paceSelectionReducer(state, { type: "pointer-leave", hasFocus: true })).toBe(state);
});

test("leave keeps a captured pointer's selection even without focus", () => {
  const state = captured();
  expect(paceSelectionReducer(state, { type: "pointer-leave", hasFocus: false })).toBe(state);
});

test("focus selects the last shown day rather than a preceding hover day", () => {
  const state = paceSelectionReducer(emptyPaceSelection, move("mouse"));
  expect(paceSelectionReducer(state, { type: "focus", lastShownDay: 2 })).toEqual({
    selectedDay: 2,
    capturedPointer: null,
  });
});

test("blur clears the selected day", () => {
  const state = paceSelectionReducer(emptyPaceSelection, { type: "focus", lastShownDay: 2 });
  expect(paceSelectionReducer(state, { type: "blur" })).toEqual(emptyPaceSelection);
});

test.each([
  ["Home", 16, 1],
  ["End", 16, 31],
  ["ArrowLeft", 16, 15],
  ["ArrowDown", 16, 15],
  ["ArrowRight", 16, 17],
  ["ArrowUp", 16, 17],
  ["ArrowLeft", 1, 1],
  ["ArrowDown", 1, 1],
  ["ArrowRight", 31, 31],
  ["ArrowUp", 31, 31],
] as const)("%s from day %i selects day %i", (key, selectedDay, expected) => {
  expect(
    paceSelectionReducer(
      { selectedDay, capturedPointer: null },
      { type: "key", key, days: 31, lastShownDay: 2 },
    ),
  ).toEqual({ selectedDay: expected, capturedPointer: null });
});

test("keys start from the last shown day when there is no selection", () => {
  expect(
    paceSelectionReducer(emptyPaceSelection, {
      type: "key",
      key: "ArrowRight",
      days: 31,
      lastShownDay: 2,
    }),
  ).toEqual({ selectedDay: 3, capturedPointer: null });
});

test("unhandled keys leave the selection and capture unchanged", () => {
  const state = captured();
  expect(paceSelectionReducer(state, { type: "key", key: "Tab", days: 31, lastShownDay: 2 })).toBe(
    state,
  );
});

test("a move without a measurable day keeps the selection", () => {
  const state = captured();
  expect(paceSelectionReducer(state, { ...move("touch"), day: null })).toBe(state);
});
