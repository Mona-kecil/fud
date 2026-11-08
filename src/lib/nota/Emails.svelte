<script lang="ts">
  import { css } from "./style";
  import { ago, cx, getNota, type InboundEmail } from "./context";
  import Slip from "./Slip.svelte";
  import SlipHead from "./SlipHead.svelte";
  import styles from "../../../app/nota/nota.module.css";
  import GmailControl from "./GmailControl.svelte";

  const statusLabel: Record<InboundEmail["parse"]["status"], string> = {
    parsed: "Terbaca",
    grabReceipt: "Struk Grab",
    unrecognized: "Format belum dikenal",
    failed: "Gagal dibaca",
  };
  const nota = getNota();
  let { live } = $derived(nota);
  let { emails, latestEmailAt, now } = $derived(live);
  let failed = $derived(emails?.filter(({ parse }) => parse.status === "failed").length ?? 0);
  let unknown = $derived(
    emails?.filter(({ parse }) => parse.status === "unrecognized").length ?? 0,
  );
</script>

<h1 class={styles.screenTitle}>Email</h1>
<GmailControl />
<p class={styles.lead}>
  {#if latestEmailAt === undefined}
    {"Memeriksa email…"}
  {:else if latestEmailAt === null}
    {"Belum ada email."}
  {:else}
    Email terakhir{" "}
    <time datetime={new Date(latestEmailAt).toISOString()}>
      <strong>{ago(now, latestEmailAt)}</strong>
    </time>
    .{" "}
    {failed > 0
      ? `${failed} gagal dibaca.`
      : unknown > 0
        ? `${unknown} memakai format yang belum dikenal.`
        : "Semua email terbaca."}
  {/if}
</p>

{#if emails === undefined}
  <p class={styles.lead} role="status">Memuat email bank…</p>
{:else if emails === null || emails.length === 0}
  <Slip>
    <p class={styles.empty}>
      {live.demo
        ? "This demo has no mailbox. Masuk and Gmail connection."
        : "Sambungkan Gmail untuk mengimpor email bank milikmu."}
    </p>
  </Slip>
{:else}
  <Slip>
    <SlipHead title="Email masuk" meta="50 terbaru" />
    <ul class={styles.list}>
      {#each emails as email (email._id)}
        <li class={styles.email}>
          <div class={styles.line}>
            <span class={styles.name}>{email.subject || "(Tanpa subjek)"}</span>
            <span class={styles.leader}></span>
            <time
              class={cx(styles.num, styles.rowSub)}
              style={css({ flexShrink: 0 })}
              datetime={new Date(email.receivedAt).toISOString()}
            >
              {ago(now, email.receivedAt)}
            </time>
          </div>
          <p class={styles.rowSub}>
            <span
              class={styles.status}
              data-failed={email.parse.status === "failed" ? "" : undefined}
            >
              {statusLabel[email.parse.status]}
            </span>{" "}
            · {email.from.replace(/\s*<.*>$/, "")}
          </p>

          {#if email.parse.status === "failed"}
            <p class={cx(styles.rowSub, styles.red, styles.wrap)}>
              {email.parse.reason}
            </p>
          {/if}
        </li>
      {/each}
    </ul>
  </Slip>
{/if}
