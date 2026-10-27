"use client";

import { AnimatePresence, MotionConfig, motion, type PanInfo } from "motion/react";
import { usePathname, useSearchParams } from "next/navigation";
import Image from "next/image";
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Toaster, toast } from "sonner";
import type { GroupId } from "../../domain/groups";
import { formatUnsignedAmount } from "../money";
import { Settings } from "./settings";
import {
  emptySheet,
  payeeKey,
  sheetReducer,
  shiftMonth,
  transactionName,
  type GroupSave,
  type RepeatingPaymentEnd,
} from "../month";
import {
  NotaContext,
  useNota,
  views,
  type Live,
  type Nota as NotaState,
  type SheetOptions,
  type Tab,
} from "./context";
import { Emails } from "./emails";
import { GroupSheet } from "./group-sheet";
import { usePreference, useWide } from "./hooks";
import { ChevronLeft, CloseIcon, MailIcon, ReceiptIcon, TrendsIcon, SettingsIcon } from "./icons";
import {
  Answer,
  BigSlip,
  Days,
  DecisionSlip,
  MonthBar,
  PaceSlip,
  RepeatingSlip,
  TotalSlip,
} from "./month";
import { SaveErrors } from "./paper";
import { PayeeView } from "./payee";
import styles from "./nota.module.css";
import { Trends } from "./trends";
import { WhereSlip } from "./where";

const tabs: { id: Tab; label: string; path: string; Icon: () => ReactNode }[] = [
  { id: "month", label: "Bulan", path: "/", Icon: ReceiptIcon },
  { id: "trends", label: "Tren", path: "/trends", Icon: TrendsIcon },
  { id: "emails", label: "Email", path: "/emails", Icon: MailIcon },
  { id: "settings", label: "Atur Fud", path: "/settings", Icon: SettingsIcon },
];

const drawer = [0.32, 0.72, 0, 1] as const;

const tabAt = (pathname: string) => tabs.find(({ path }) => path === pathname)?.id ?? null;
const tabHref = (tab: Tab, month: string, base = "") => {
  const path = tabs.find(({ id }) => id === tab)!.path;
  return `${base && path === "/" ? base : base + path}?month=${month}`;
};

// Next keeps usePathname and useSearchParams in step with the History API, so screens
// change without a server round trip.
function go(url: string, replace = false) {
  if (replace) window.history.replaceState(null, "", url);
  else window.history.pushState(null, "", url);
}

/** A link that navigates in place, yet keeps a real href for new tabs and tests. */
function inPlace(onNavigate: () => void) {
  return (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    onNavigate();
  };
}

type EndSave = RepeatingPaymentEnd & { name: string; request: number };

const sameEnd = (a: RepeatingPaymentEnd, b: RepeatingPaymentEnd) =>
  payeeKey(a.counterparty) === payeeKey(b.counterparty) &&
  a.currency === b.currency &&
  a.lastPaidAt === b.lastPaidAt;

function useGroupSaves(setPayeeGroup: Live["setPayeeGroup"]) {
  const [sheet, dispatch] = useReducer(sheetReducer, emptySheet);
  const request = useRef(0);
  const save = useCallback(
    (payee: { name: string; counterparty: string }, group: GroupId | null, advance: boolean) => {
      const attempt: GroupSave = { ...payee, group, request: ++request.current };
      dispatch({ type: "save", save: attempt, advance });
      void Promise.resolve()
        .then(() => setPayeeGroup(payee.counterparty, group))
        .then(
          () => dispatch({ type: "settled", request: attempt.request, failed: false }),
          () => dispatch({ type: "settled", request: attempt.request, failed: true }),
        );
    },
    [setPayeeGroup],
  );
  return { sheet, dispatch, save };
}

function useEnds(endRepeatingPayment: Live["endRepeatingPayment"]) {
  const [pending, setPending] = useState<EndSave[]>([]);
  const [errors, setErrors] = useState<EndSave[]>([]);
  const request = useRef(0);
  const end = useCallback(
    (payment: RepeatingPaymentEnd) => {
      const { counterparty, currency, lastPaidAt } = payment;
      const attempt: EndSave = {
        name: payeeKey(counterparty),
        counterparty,
        currency,
        lastPaidAt,
        request: ++request.current,
      };
      const settle = () =>
        setPending((list) => list.filter(({ request }) => request !== attempt.request));
      setPending((list) => [...list, attempt]);
      setErrors((list) => list.filter((error) => !sameEnd(error, payment)));
      void Promise.resolve()
        .then(() => endRepeatingPayment({ counterparty, currency, lastPaidAt }))
        .then(settle, () => {
          settle();
          setErrors((list) => [...list, attempt]);
        });
    },
    [endRepeatingPayment],
  );
  return { pending, errors, end };
}

export function Nota({ live, initialView }: { live: Live; initialView?: string }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const wide = useWide();
  // Saving preferences marks the Owner onboarded before the Gmail step finishes.
  const [requiredOnboarding, setRequiredOnboarding] = useState(false);
  if (live.preferences?.onboarded === false && !requiredOnboarding) setRequiredOnboarding(true);
  const onboarding = requiredOnboarding || params.get("setup") === "1";
  const base = live.demo ? "/demo" : "";
  const routePath = base ? pathname.slice(base.length) || "/" : pathname;
  const [view, setView] = usePreference(
    base ? "demo.nota.view" : "nota.view",
    views,
    "tally",
    initialView,
  );
  const payee = routePath === "/payee" ? (params.get("name") ?? "") : null;
  const routeTab = tabAt(routePath);
  // A Payee opens over whichever tab sat beneath it.
  const [under, setUnder] = useState<Tab>(routeTab ?? "month");
  if (routeTab !== null && routeTab !== under) setUnder(routeTab);
  const tab = routeTab ?? under;
  const [filtered, setFiltered] = useState<{ month: string; group: GroupId | null }>();
  const filter = filtered?.month === live.month ? filtered.group : undefined;
  const pushedPayee = useRef(false);
  const monthScreen = useRef<HTMLDivElement>(null);
  const { month } = live;

  const { sheet, dispatch, save } = useGroupSaves(live.setPayeeGroup);
  const [sheetOptions, setSheetOptions] = useState<SheetOptions>({});
  const ends = useEnds(live.endRepeatingPayment);

  useEffect(() => {
    if (payee === null) pushedPayee.current = false;
  }, [payee]);

  const toDays = () =>
    requestAnimationFrame(() =>
      document.getElementById("nota-days")?.scrollIntoView({ block: "start", behavior: "smooth" }),
    );

  const showMonth = useCallback(
    (next: string, group?: GroupId | null) => {
      if (next !== month || tab !== "month" || payee !== null) go(tabHref("month", next, base));
      setFiltered(group === undefined ? undefined : { month: next, group });
      // A Group from Trends lands on its Transactions, so the list is the answer.
      if (group !== undefined) toDays();
      else monthScreen.current?.scrollTo({ top: 0 });
    },
    [month, tab, payee, base],
  );

  const showTab = useCallback(
    (next: Tab) => {
      if (next === tab && payee === null) {
        if (next === "month") monthScreen.current?.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }
      go(tabHref(next, month, base));
    },
    [tab, payee, month, base],
  );

  const openPayee = useCallback(
    (name: string) => {
      const url = `${base}/payee?name=${encodeURIComponent(name)}&month=${month}`;
      // Payee to Payee swaps in place, so Back still returns to the tab.
      if (payee !== null) return go(url, true);
      pushedPayee.current = true;
      go(url);
    },
    [month, payee, base],
  );

  const closePayee = useCallback(() => {
    if (pushedPayee.current) window.history.back();
    else go(tabHref(tab, month, base), true);
  }, [tab, month, base]);

  const showTransaction = useCallback(
    (id: string) => {
      if (tab !== "month" || payee !== null) go(tabHref("month", month, base));
      setFiltered(undefined);
      // The row mounts with the screen, so wait a frame before scrolling to it.
      requestAnimationFrame(() =>
        document
          .getElementById(`nota-${id}`)
          ?.scrollIntoView({ block: "center", behavior: "smooth" }),
      );
    },
    [tab, payee, month, base],
  );

  const nota = useMemo<NotaState>(
    () => ({
      live,
      wide,
      tab,
      view,
      setView,
      filter,
      showGroup: (group) => {
        setFiltered(group === undefined ? undefined : { month, group });
        if (group !== undefined) toDays();
      },
      showMonth,
      showTab,
      openPayee,
      chooseGroups: (payees, options = {}) => {
        setSheetOptions(options);
        dispatch({ type: "open", payees, remove: options.remove ?? false });
      },
      saveGroup: (payee, group) => save(payee, group, false),
      endPayment: ends.end,
      ending: (payment) => ends.pending.some((save) => sameEnd(save, payment)),
    }),
    [
      live,
      wide,
      tab,
      view,
      setView,
      filter,
      month,
      showMonth,
      showTab,
      openPayee,
      dispatch,
      save,
      ends,
    ],
  );

  // The notice opens a new Transaction without losing the selected month.
  const toasted = useRef(new Set<string>());
  useEffect(() => {
    for (const id of live.unseen) {
      if (toasted.current.has(id)) continue;
      const transaction = live.data?.transactions.find(({ _id }) => _id === id);
      if (!transaction) continue;
      toasted.current.add(id);
      toast.custom(
        (toastId) => (
          <div className={`${styles.theme} ${styles.toast}`}>
            <span className={styles.mark} aria-hidden="true" />
            <span className={styles.toastText}>
              <strong className={styles.num}>
                {formatUnsignedAmount(transaction.amountMinor, transaction.currency)}
              </strong>
              {transactionName(transaction)}
            </span>
            <button
              className={styles.button}
              data-quiet=""
              style={{ minHeight: 36 }}
              onClick={() => {
                toast.dismiss(toastId);
                showTransaction(id);
              }}
            >
              Lihat
            </button>
          </div>
        ),
        { duration: 5000 },
      );
    }
  }, [live.unseen, live.data, showTransaction]);

  const counterpartyOf = (name: string) =>
    sheet.payees.find((payee) => payee.name === name)?.counterparty ??
    sheet.errors.find((error) => error.name === name)?.counterparty ??
    name;

  const shell = { tab, payee, closePayee, monthScreen };
  return (
    <NotaContext.Provider value={nota}>
      <div className={`${styles.theme} ${styles.root}`}>
        {onboarding ? (
          <main className={styles.onboarding}>
            <p className={styles.wordmark}>fud</p>
            <Settings
              onboarding
              onDone={() => {
                setRequiredOnboarding(false);
                go(tabHref("month", live.month, live.demo ? "/demo" : ""), true);
              }}
            />
          </main>
        ) : wide ? (
          <Wide {...shell} />
        ) : (
          <Phone {...shell} />
        )}
        <div className={styles.notices}>
          {!sheet.open && (
            <SaveErrors
              errors={sheet.errors}
              onRetry={(error) => save(error, error.group, false)}
            />
          )}
          <SaveErrors
            errors={ends.errors}
            onRetry={ends.end}
            action="mengakhiri pembayaran rutin ke"
          />
        </div>
        <GroupSheet
          sheet={sheet}
          suggestions={sheetOptions.suggestions ?? []}
          period={sheetOptions.period ?? "bulan ini"}
          onClose={() => dispatch({ type: "close" })}
          onSave={(name, group, advance) =>
            save({ name, counterparty: counterpartyOf(name) }, group, advance)
          }
        />
        <Toaster
          containerAriaLabel="Notifikasi"
          toastOptions={{
            style: {
              fontFamily: "var(--nota-sans), sans-serif",
              background: "var(--paper)",
              color: "var(--ink)",
              borderColor: "var(--rule)",
              borderRadius: 12,
            },
          }}
          position="top-center"
          offset={wide ? 24 : 72}
          mobileOffset={{ top: 72, left: 12, right: 12 }}
          gap={8}
        />
      </div>
    </NotaContext.Provider>
  );
}

type ShellProps = {
  tab: Tab;
  payee: string | null;
  closePayee: () => void;
  monthScreen: RefObject<HTMLDivElement | null>;
};

function MonthSwipe({ children }: { children: ReactNode }) {
  const { live, showMonth } = useNota();
  const earliest = live.data?.earliestMonth ?? null;
  const onDragEnd = (_: unknown, info: PanInfo) => {
    const swipe = Math.abs(info.offset.x) > 80 || Math.abs(info.velocity.x) > 500;
    if (!swipe) return;
    // Pulling right opens the earlier month.
    const back = info.offset.x > 0;
    const next = shiftMonth(live.month, back ? -1 : 1);
    if (back ? earliest !== null && next >= earliest : next <= live.currentMonth) showMonth(next);
  };
  return (
    <motion.div
      drag="x"
      dragDirectionLock
      dragConstraints={{ left: 0, right: 0 }}
      dragElastic={0.18}
      dragSnapToOrigin
      onDragEnd={onDragEnd}
      style={{ touchAction: "pan-y" }}
    >
      {children}
    </motion.div>
  );
}

function MonthStatus() {
  const { live } = useNota();
  if (live.data === null)
    return <p className={styles.lead}>Catatan belum dapat dimuat. Coba muat ulang.</p>;
  return (
    <p className={styles.lead} role="status">
      Memuat bulan ini…
    </p>
  );
}

function MonthPhone() {
  const { live } = useNota();
  return (
    <>
      <MonthSwipe>
        <MonthBar />
        {live.data && (
          <div key={live.month} className={styles.reveal}>
            <TotalSlip />
            <Answer />
          </div>
        )}
      </MonthSwipe>
      {live.data ? (
        <>
          <PaceSlip />
          <WhereSlip />
          <DecisionSlip />
          <RepeatingSlip />
          <BigSlip />
          <Days />
        </>
      ) : (
        <MonthStatus />
      )}
    </>
  );
}

function TabLinks({ className }: { className: string }) {
  const { live, tab, showTab } = useNota();
  return tabs.map(({ id, label, Icon }) => (
    <a
      key={id}
      href={tabHref(id, live.month, live.demo ? "/demo" : "")}
      className={className}
      aria-current={tab === id ? "page" : undefined}
      onClick={inPlace(() => showTab(id))}
    >
      <Icon />
      {label}
      {id === "month" && live.unseen.size > 0 && (
        <span className={styles.badge} role="img" aria-label="Transaksi baru" />
      )}
    </a>
  ));
}

function Phone({ tab, payee, closePayee, monthScreen }: ShellProps) {
  const { live } = useNota();
  const base = live.demo ? "/demo" : "";
  const onBack = (_: unknown, info: PanInfo) => {
    if (info.offset.x > 100 || info.velocity.x > 500) closePayee();
  };
  return (
    <div className={styles.stage}>
      <div className={styles.base} data-pushed={payee !== null ? "" : undefined}>
        <main ref={monthScreen} className={styles.screen} hidden={tab !== "month"}>
          {tab === "month" && (
            <>
              <RecordControls />
              <MonthPhone />
            </>
          )}
        </main>
        <main className={styles.screen} hidden={tab !== "trends"}>
          {tab === "trends" && (
            <>
              <RecordControls />
              <Trends />
            </>
          )}
        </main>
        <main className={styles.screen} hidden={tab !== "emails"}>
          {tab === "emails" && (
            <>
              <RecordControls />
              <Emails />
            </>
          )}
        </main>
        <main className={styles.screen} hidden={tab !== "settings"}>
          {tab === "settings" && (
            <>
              <RecordControls />
              <Settings onStart={() => go(`${tabHref("settings", live.month, base)}&setup=1`)} />
            </>
          )}
        </main>
        <nav className={styles.tabbar} aria-label="Navigasi Fud">
          <TabLinks className={styles.tab} />
        </nav>
      </div>
      {/* The CSS reduced-motion rule cannot reach Motion's JavaScript animations. */}
      <MotionConfig reducedMotion="user">
        <AnimatePresence>
          {payee !== null && (
            <motion.div
              key="payee"
              className={styles.pushed}
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={{ duration: 0.34, ease: drawer }}
              drag="x"
              dragDirectionLock
              dragConstraints={{ left: 0, right: 0 }}
              dragElastic={{ left: 0, right: 1 }}
              dragSnapToOrigin
              onDragEnd={onBack}
            >
              <main className={styles.screen}>
                <div className={styles.backBar}>
                  <button className={styles.iconButton} aria-label="Kembali" onClick={closePayee}>
                    <ChevronLeft />
                  </button>
                  {tabs.find(({ id }) => id === tab)?.label}
                </div>
                <RecordControls />
                <PayeeView key={payee} name={payee} />
              </main>
            </motion.div>
          )}
        </AnimatePresence>
      </MotionConfig>
    </div>
  );
}

function Brand() {
  return (
    <span className={styles.brand} role="img" aria-label="Fud">
      <span className={styles.brandText} aria-hidden="true">
        fud
      </span>
      <Image
        src="/mascot-hug-v1.png"
        alt=""
        width={68}
        height={74}
        sizes="68px"
        loading="eager"
        className={styles.brandMascot}
      />
    </span>
  );
}

function RecordControls() {
  const { live, wide } = useNota();
  return (
    <div className={styles.recordControls}>
      {!wide && <Brand />}
      <div className={styles.recordActions}>
        {live.demo ? (
          <>
            <span>Demo · data contoh</span>
            <button className={styles.chip} onClick={live.demo.reset}>
              Atur ulang demo
            </button>
            <a className={styles.chip} href="/sign-in">
              Masuk
            </a>
          </>
        ) : (
          <>
            <button
              className={styles.chip}
              disabled={live.refreshing}
              onClick={() => void live.refresh?.()}
            >
              {live.refreshing ? "Memuat…" : "Muat ulang"}
            </button>
            {live.refreshError && (
              <span role="alert">Catatan belum dapat dimuat. Pilih Muat ulang.</span>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function SignOut() {
  const { live } = useNota();
  if (live.demo) return null;
  return (
    <div className={styles.signOut}>
      <a className={styles.chip} href="/sign-out">
        Keluar
      </a>
    </div>
  );
}

function Wide({ tab, payee, closePayee, monthScreen }: ShellProps) {
  const { live } = useNota();
  const panel =
    payee !== null ? (
      <>
        <div className={styles.line} style={{ alignItems: "center", margin: "-8px 0 8px -4px" }}>
          <button className={styles.iconButton} aria-label="Tutup penerima" onClick={closePayee}>
            <CloseIcon />
          </button>
          <span className={styles.rowSub}>Penerima</span>
        </div>
        <PayeeView key={payee} name={payee} />
      </>
    ) : tab === "month" && live.data ? (
      <>
        <PaceSlip />
        <WhereSlip />
        <DecisionSlip />
        <RepeatingSlip />
        <BigSlip />
      </>
    ) : null;

  return (
    <div className={styles.wide} data-single={panel === null ? "" : undefined}>
      <nav className={styles.rail} aria-label="Navigasi Fud">
        <Brand />
        <TabLinks className={styles.railItem} />
        <div className={styles.railFoot}>
          <SignOut />
        </div>
      </nav>
      <main ref={monthScreen} className={styles.column}>
        <RecordControls />
        {tab === "month" && (
          <>
            <MonthBar />
            {live.data ? (
              <>
                <div key={live.month} className={styles.reveal}>
                  <TotalSlip />
                  <Answer />
                </div>
                <Days />
              </>
            ) : (
              <MonthStatus />
            )}
          </>
        )}
        {tab === "trends" && <Trends />}
        {tab === "emails" && <Emails />}
        {tab === "settings" && (
          <Settings
            onStart={() =>
              go(`${tabHref("settings", live.month, live.demo ? "/demo" : "")}&setup=1`)
            }
          />
        )}
      </main>
      {panel !== null && (
        <aside className={styles.panel} aria-label={payee !== null ? "Penerima" : "Bulan ini"}>
          {panel}
        </aside>
      )}
    </div>
  );
}
