import { withAuth } from "@workos-inc/authkit-nextjs";
import { Dashboard } from "./dashboard";
import { Providers } from "./providers";

export default async function Home() {
  const { user } = await withAuth();
  if (user) {
    return (
      <Providers>
        <Dashboard workosUserId={user.id} />
      </Providers>
    );
  }
  return (
    <main className="landing shell">
      <header className="brand">
        <span className="wordmark">
          fud<span>.</span>
        </span>
        <span>Financial Buddy</span>
      </header>
      <div className="welcome">
        <div className="paper-art" aria-hidden="true">
          <div className="paper-back" />
          <div className="paper-front">
            <span className="paper-symbol">↗</span>
            <span className="paper-line" />
            <span className="paper-line short" />
            <span className="paper-check">✓</span>
          </div>
        </div>
        <p className="eyebrow">A place for your money</p>
        <h1>
          Your money.
          <br />
          One place.
        </h1>
        <p className="pitch">See your spending and income from bank emails.</p>
        <a className="button" href="/sign-in">
          <span aria-hidden="true" className="google-g">
            G
          </span>
          Continue with Google<span aria-hidden="true">↗</span>
        </a>
      </div>
      <footer className="landing-footer">Just for you. A record of money in and money out.</footer>
    </main>
  );
}
