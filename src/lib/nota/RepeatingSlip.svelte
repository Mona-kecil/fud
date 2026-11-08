<script lang="ts">
  import { css } from "./style";

  import { formatUnsignedAmount } from "../../../app/money";
  import { dayLabel, displayName } from "../../../app/month";
  import { cx, daysUntil, getNota } from "./context";

  import Dot from "./Dot.svelte";

  import Slip from "./Slip.svelte";
  import SlipHead from "./SlipHead.svelte";
  import styles from "../../../app/nota/nota.module.css";
  import EndButton from "./EndButton.svelte";

  const nota = getNota();
  let { live, wide, openPayee, ending, historyPending } = $derived(nota);
  let repeating = $derived(nota.live.data!.repeating.filter((payment) => !ending(payment)));
  let monthly = $derived(
    repeating.reduce(
      (sum, { currency, amountMinor }) => sum + (currency === "IDR" ? amountMinor : 0),
      0,
    ),
  );
</script>

{#if !wide || (live.month === live.currentMonth && (historyPending || repeating.length > 0))}
  <Slip>
    <SlipHead title="Pembayaran rutin">
      {#snippet meta()}
        <span
          aria-hidden={historyPending}
          style={css({ visibility: historyPending ? "hidden" : undefined })}
        >
          {formatUnsignedAmount(monthly)}/bulan
        </span>
      {/snippet}
    </SlipHead>
    <div style={css({ position: "relative" })} aria-busy={historyPending}>
      {#if historyPending}
        <p class={styles.empty} role="status" style={css({ position: "absolute", inset: 0 })}>
          Memperbarui pembayaran rutin…
        </p>
      {/if}

      <div
        inert={historyPending}
        style={css({ visibility: historyPending ? "hidden" : undefined })}
      >
        {#if repeating.length === 0}
          <p class={styles.empty}>Belum ada pembayaran rutin bulan ini.</p>
        {/if}

        {#each repeating as payment (`${payment.name}-${payment.currency}`)}
          {@const days = daysUntil(live.today, payment.nextDate)}
          {@const soon = days >= 0 && days <= 7}

          <div class={cx(styles.line, styles.repeatingRow)} style={css({ alignItems: "center" })}>
            <button
              class={styles.row}
              style={css({ flex: 1, width: "auto" })}
              onclick={() => openPayee(payment.name)}
            >
              <span class={styles.rowText}>
                <span class={styles.line}>
                  <span class={styles.name}>
                    <Dot group={payment.group} />
                    {displayName(payment.counterparty) || "Tanpa nama"}
                  </span>
                  <span class={styles.leader}></span>
                  <span class={cx(styles.num, styles.amount)}>
                    {formatUnsignedAmount(payment.amountMinor, payment.currency)}
                  </span>
                </span>
                <span class={cx(styles.rowSub, soon && styles.red)}>
                  {payment.nextDate < live.today ? "Perkiraan" : "Berikutnya"}{" "}
                  {dayLabel(payment.nextDate, false)}
                  {soon ? ` · ${days} hari lagi` : ""}
                </span>
              </span>
            </button>
            <EndButton {payment} />
          </div>
        {/each}
      </div>
    </div>
    <p class={styles.rowSub}>Penerima dan jumlah sama, berselang sekitar sebulan.</p>
  </Slip>
{/if}
