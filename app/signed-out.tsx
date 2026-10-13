import { Slip } from "./nota/paper";
import styles from "./nota/nota.module.css";

export function SignedOutView() {
  return (
    <main className={`${styles.theme} ${styles.root}`}>
      <div className={styles.gate}>
        <p className={styles.wordmark}>fud</p>
        <Slip>
          <h1 className={styles.screenTitle} style={{ margin: "0 0 8px" }}>
            Your money.
            <br />
            One place.
          </h1>
          <p className={styles.empty} style={{ margin: "0 0 18px" }}>
            fud reads your bank emails and prints each month on one slip.
          </p>
          <a className={styles.button} href="/sign-in">
            Continue with Google
          </a>
        </Slip>
        <p className={styles.rowSub} style={{ margin: "0 4px" }}>
          Just for you. A record of money in and money out.
        </p>
      </div>
    </main>
  );
}
