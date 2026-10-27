"use client";

import { ago, cx, useNota, type InboundEmail } from "./context";
import { Slip, SlipHead } from "./paper";
import styles from "./nota.module.css";
import { GmailControl } from "./gmail";

const statusLabel: Record<InboundEmail["parse"]["status"], string> = {
  parsed: "Terbaca",
  grabReceipt: "Struk Grab",
  unrecognized: "Format belum dikenal",
  failed: "Gagal dibaca",
};

export function Emails() {
  const { live } = useNota();
  const { emails, latestEmailAt, now } = live;
  const failed = emails?.filter(({ parse }) => parse.status === "failed").length ?? 0;
  const unknown = emails?.filter(({ parse }) => parse.status === "unrecognized").length ?? 0;

  return (
    <>
      <h1 className={styles.screenTitle}>Email</h1>
      <GmailControl />
      <p className={styles.lead}>
        {latestEmailAt === undefined ? (
          "Memeriksa email…"
        ) : latestEmailAt === null ? (
          "Belum ada email."
        ) : (
          <>
            Email terakhir{" "}
            <time dateTime={new Date(latestEmailAt).toISOString()}>
              <strong>{ago(now, latestEmailAt)}</strong>
            </time>
            .{" "}
            {failed > 0
              ? `${failed} gagal dibaca.`
              : unknown > 0
                ? `${unknown} memakai format yang belum dikenal.`
                : "Semua email terbaca."}
          </>
        )}
      </p>
      {emails === undefined ? (
        <p className={styles.lead} role="status">
          Memuat email bank…
        </p>
      ) : emails === null || emails.length === 0 ? (
        <Slip>
          <p className={styles.empty}>
            {live.demo
              ? "This demo has no mailbox. Masuk and Gmail connection."
              : "Sambungkan Gmail untuk mengimpor email bank milikmu."}
          </p>
        </Slip>
      ) : (
        <Slip>
          <SlipHead title="Email masuk" meta="50 terbaru" />
          <ul className={styles.list}>
            {emails.map((email) => (
              <li key={email._id} className={styles.email}>
                <div className={styles.line}>
                  <span className={styles.name}>{email.subject || "(Tanpa subjek)"}</span>
                  <span className={styles.leader} />
                  <time
                    className={cx(styles.num, styles.rowSub)}
                    style={{ flexShrink: 0 }}
                    dateTime={new Date(email.receivedAt).toISOString()}
                  >
                    {ago(now, email.receivedAt)}
                  </time>
                </div>
                <p className={styles.rowSub}>
                  <span
                    className={styles.status}
                    data-failed={email.parse.status === "failed" ? "" : undefined}
                  >
                    {statusLabel[email.parse.status]}
                  </span>{" "}
                  · {email.from.replace(/\s*<.*>$/, "")}
                </p>
                {email.parse.status === "failed" && (
                  <p className={cx(styles.rowSub, styles.red, styles.wrap)}>{email.parse.reason}</p>
                )}
              </li>
            ))}
          </ul>
        </Slip>
      )}
    </>
  );
}
