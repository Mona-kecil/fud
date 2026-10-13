"use client";

import { ago, cx, useNota, type InboundEmail } from "./context";
import { Slip, SlipHead } from "./paper";
import styles from "./nota.module.css";

const statusLabel: Record<InboundEmail["parse"]["status"], string> = {
  parsed: "Read",
  grabReceipt: "Grab receipt",
  unrecognized: "Unknown format",
  failed: "Couldn't read",
};

export function Emails() {
  const { live } = useNota();
  const { emails, latestEmailAt, now } = live;
  const failed = emails?.filter(({ parse }) => parse.status === "failed").length ?? 0;
  const unknown = emails?.filter(({ parse }) => parse.status === "unrecognized").length ?? 0;

  return (
    <>
      <h1 className={styles.screenTitle}>Emails</h1>
      <p className={styles.lead}>
        {latestEmailAt === undefined ? (
          "Checking the inbox…"
        ) : latestEmailAt === null ? (
          "No emails yet."
        ) : (
          <>
            Last email{" "}
            <time dateTime={new Date(latestEmailAt).toISOString()}>
              <strong>{ago(now, latestEmailAt)}</strong>
            </time>
            .{" "}
            {failed > 0
              ? `${failed} could not be read.`
              : unknown > 0
                ? `${unknown} in a format fud does not know.`
                : "Every email was read."}
          </>
        )}
      </p>
      {emails === undefined ? (
        <p className={styles.lead} role="status">
          Loading bank emails…
        </p>
      ) : emails === null || emails.length === 0 ? (
        <Slip>
          <p className={styles.empty}>
            Waiting for your first email. Connect Gmail to bring your bank emails here.
          </p>
        </Slip>
      ) : (
        <Slip>
          <SlipHead title="Inbound Emails" meta="latest 50" />
          <ul className={styles.list}>
            {emails.map((email) => (
              <li key={email._id} className={styles.email}>
                <div className={styles.line}>
                  <span className={styles.name}>{email.subject || "(No subject)"}</span>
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
