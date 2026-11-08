<script lang="ts">
  import { css } from "./style";
  import { formatUnsignedAmount, netAmount } from "../../../app/money";
  import { dayLabel, daysInMonth } from "../../../app/month";
  import {
    emptyPaceSelection,
    paceDayAt,
    paceScale,
    paceSelectionReducer,
    type PaceSelectionEvent,
  } from "../../../app/pace";
  import { cx, standing } from "./context";
  import styles from "../../../app/nota/nota.module.css";

  const top = 20;
  const bottom = 22;
  let {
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
  } = $props();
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
  const id = $props.id();
  let days = $derived(daysInMonth(month));
  let shown = $derived(everyday.length);
  let selection = $state(emptyPaceSelection);

  let selected = $derived(selection.selectedDay);
  let day = $derived(selected ?? shown);
  let height = $derived(width >= 480 ? 200 : 172);
  let floor = $derived(height - bottom);
  const x = (index: number) => (index / Math.max(1, days - 1)) * width;
  let y = $derived(paceScale([...everyday, ...(usual ?? [])], top, floor));
  let base = $derived(y(0));
  const line = (values: number[]) =>
    values
      .map((value, index) => `${index ? "L" : "M"}${x(index).toFixed(1)} ${y(value).toFixed(1)}`)
      .join("");
  const area = (values: number[]) =>
    `${line(values)}L${x(values.length - 1).toFixed(1)} ${base}L0 ${base}Z`;
  const ceiling = (values: number[]) => `${line(values)}L${x(values.length - 1).toFixed(1)} 0L0 0Z`;
  const date = (day: number) => `${month}-${String(day).padStart(2, "0")}`;
  let spent = $derived(day <= shown ? everyday[day - 1] : null);
  let normal = $derived(usual?.[day - 1] ?? null);
  let against = $derived(spent === null ? null : standing(spent, normal));
  const valueText = (day: number) => {
    const spent = everyday[day - 1];
    const normal = usual?.[day - 1];
    return `${dayLabel(date(day), false)}.${spent === undefined ? " Belum ada pengeluaran." : ` Harian ${netAmount(spent)}.`} ${pending ? "Memperbarui pembanding…" : normal === undefined ? "Belum ada pembanding." : `Biasanya ${netAmount(normal)}.`}`;
  };
  let ticks = $derived([1, 8, 15, 22, days]);
  function pointerDay(event: PointerEvent & { currentTarget: HTMLDivElement }) {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width === 0) return null;
    // Past today only the usual line has anything to say.
    const next = paceDayAt(event.clientX, box.left, box.width, days);
    return usual ? next : Math.min(next, shown);
  }
  function dispatch(action: PaceSelectionEvent, event: Event & { currentTarget: HTMLDivElement }) {
    const previous = selection;
    const next = paceSelectionReducer(previous, action);
    if (next === previous) return;
    if (action.type === "key") event.preventDefault();
    if (previous.capturedPointer === null && next.capturedPointer !== null) {
      event.currentTarget.setPointerCapture(next.capturedPointer);
    }
    selection = next;
    if (
      action.type === "pointer-up" &&
      previous.capturedPointer !== null &&
      event.currentTarget.hasPointerCapture(previous.capturedPointer)
    )
      event.currentTarget.releasePointerCapture(previous.capturedPointer);
  }
</script>

<div>
  <p id={`${id}-how`} class={styles.srOnly}>
    Geser untuk membaca tiap hari, atau gunakan tombol panah. Home dan End memilih hari pertama dan
    terakhir.
  </p>
  <div class={styles.paceReadout} aria-hidden="true">
    <div class={styles.line}>
      <span class={styles.paceDay}>
        {current && day === shown ? "Hari ini, " : ""}
        {dayLabel(date(day), false)}
      </span>
      <span class={styles.leader}></span>
      <span
        class={cx(styles.num, styles.paceGap, styles.level)}
        data-level={against?.level ?? undefined}
      >
        {pending ? "Memperbarui pembanding…" : against === null ? "Belum ada" : against.text}
      </span>
    </div>
    <p class={styles.paceKeys}>
      <span>
        <span class={styles.keyLine}></span>
        Harian <b class={styles.num}>{spent === null ? "—" : netAmount(spent)}</b>
      </span>

      {#if normal !== null}
        <span>
          <span class={styles.keyDash}></span>
          Biasanya <b class={styles.num}>{formatUnsignedAmount(normal)}</b>
        </span>
      {/if}
    </p>
  </div>
  <div
    bind:this={ref}
    class={styles.paceChart}
    style={css({ height, touchAction: "pan-y" })}
    data-noswipe=""
    role="slider"
    tabindex={0}
    aria-label={`Pengeluaran harian sampai ${valueText(shown)}`}
    aria-describedby={`${id}-how`}
    aria-valuemin={1}
    aria-valuemax={days}
    aria-valuenow={day}
    aria-valuetext={valueText(day)}
    onfocus={(event) => dispatch({ type: "focus", lastShownDay: shown }, event)}
    onblur={(event) => dispatch({ type: "blur" }, event)}
    onkeydown={(event) =>
      dispatch({ type: "key", key: event.key, days, lastShownDay: shown }, event)}
    onpointerdown={(event) =>
      dispatch(
        {
          type: "pointer-down",
          pointerId: event.pointerId,
          isPrimary: event.isPrimary,
          button: event.button,
          day: pointerDay(event),
        },
        event,
      )}
    onpointermove={(event) =>
      dispatch(
        {
          type: "pointer-move",
          pointerId: event.pointerId,
          pointerType: event.pointerType,
          buttons: event.buttons,
          day: pointerDay(event),
        },
        event,
      )}
    onpointerup={(event) =>
      dispatch({ type: "pointer-up", pointerId: event.pointerId, day: pointerDay(event) }, event)}
    onpointercancel={(event) =>
      dispatch({ type: "pointer-cancel", pointerId: event.pointerId }, event)}
    onlostpointercapture={(event) =>
      dispatch({ type: "lost-capture", pointerId: event.pointerId }, event)}
    onpointerleave={(event) =>
      dispatch(
        { type: "pointer-leave", hasFocus: document.activeElement === event.currentTarget },
        event,
      )}
  >
    {#if width > 0}
      <svg {width} {height} aria-hidden="true">
        {#if usual}
          <defs>
            <clipPath id={`${id}over`}>
              <path d={ceiling(usual)} />
            </clipPath>
            <clipPath id={`${id}under`}>
              <path d={ceiling(everyday)} />
            </clipPath>
          </defs>
        {/if}

        {#each [1 / 3, 2 / 3] as level (level)}
          <line
            class={styles.paceGrid}
            x1={0}
            x2={width}
            y1={top + (floor - top) * level}
            y2={top + (floor - top) * level}
          />
        {/each}

        <line class={styles.paceBase} x1={0} x2={width} y1={base} y2={base} />

        {#if usual && shown > 0}
          <path class={styles.paceOver} d={area(everyday)} clip-path={`url(#${id}over)`} />
          <path
            class={styles.paceUnder}
            d={area(usual.slice(0, shown))}
            clip-path={`url(#${id}under)`}
          />
        {/if}

        {#if usual}
          <path class={styles.paceUsual} d={line(usual)} />
        {/if}

        {#if shown > 0}
          <path class={styles.paceLine} d={line(everyday)} />
        {/if}

        {#if current && shown < days && shown > 0}
          <g class={styles.paceToday}>
            <line x1={x(shown - 1)} x2={x(shown - 1)} y1={top - 4} y2={floor} />
            <text x={x(shown - 1)} y={10} text-anchor="middle"> Hari ini </text>
          </g>
        {/if}

        {#if selected !== null}
          <line class={styles.paceCursor} x1={x(day - 1)} x2={x(day - 1)} y1={top - 4} y2={floor} />
        {/if}

        {#if normal !== null}
          <circle class={styles.paceUsualDot} cx={x(day - 1)} cy={y(normal)} r={3.5} />
        {/if}

        {#if spent !== null}
          <circle
            class={styles.paceDot}
            data-over={(against?.gap ?? 0) > 0 ? "" : undefined}
            cx={x(day - 1)}
            cy={y(spent)}
            r={4.5}
          />
        {/if}

        {#each ticks as tick (tick)}
          <text
            class={styles.paceAxis}
            x={x(tick - 1)}
            y={height - 6}
            text-anchor={tick === 1 ? "start" : tick === days ? "end" : "middle"}
          >
            {tick}
          </text>
        {/each}
      </svg>
    {/if}
  </div>
</div>
