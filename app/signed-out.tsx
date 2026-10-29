"use client";

import Image from "next/image";
import styles from "./nota/nota.module.css";
import Link from "next/link";
import { useEffect } from "react";
import { clearSnapshots } from "./snapshot";

export function SignedOutView() {
  useEffect(() => {
    void clearSnapshots().catch(() => {});
  }, []);
  return (
    <main className={`${styles.theme} ${styles.root}`}>
      <div className={styles.gate}>
        <h1 className={styles.screenTitle} style={{ margin: "0 0 28px" }}>
          <Image
            className={styles.logo}
            src="/logo.png"
            alt="Fud"
            width={180}
            height={90}
            priority
          />
        </h1>
        <a className={styles.button} href="/sign-in">
          Masuk dengan Google
        </a>
        <Link className={styles.chip} href="/demo" style={{ marginTop: 12 }}>
          Coba demo
        </Link>
      </div>
    </main>
  );
}
