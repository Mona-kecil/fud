// @vitest-environment happy-dom

import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";
import { getFunctionName } from "convex/server";
import { Dashboard } from "../app/dashboard";
import { OwnerPage } from "../app/owner-page";
import Home from "../app/page";
import Trends from "../app/trends/page";
import Payee from "../app/payee/page";
import Emails from "../app/emails/page";
import { SignedOutView } from "../app/signed-out";
import { api } from "../convex/_generated/api";
import { payeeData } from "./fixtures/payee";
import { monthData } from "./fixtures/nota";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  query: vi.fn(),
  withAuth: vi.fn(),
  cookies: vi.fn(),
  params: "month=2026-08",
  pathname: "/",
}));
vi.mock("convex/react", () => ({
  useConvexAuth: mocks.auth,
  useQuery: mocks.query,
  useMutation: () => vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(mocks.params),
  usePathname: () => mocks.pathname,
}));
vi.mock("@workos-inc/authkit-nextjs", () => ({ withAuth: mocks.withAuth }));
vi.mock("next/headers", () => ({ cookies: mocks.cookies }));
vi.mock("../app/providers", () => ({
  Providers: ({ children }: { children: ReactNode }) => children,
}));

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  mocks.params = "month=2026-08";
  mocks.pathname = "/";
});

const routes = [
  { pathname: "/", Page: Home },
  { pathname: "/trends", Page: Trends },
  { pathname: "/payee", Page: Payee },
  { pathname: "/emails", Page: Emails },
];

const renderDashboard = () =>
  renderToStaticMarkup(createElement(Dashboard, { workosUserId: "user_owner" }));

function ownerQueries() {
  mocks.auth.mockReturnValue({ isAuthenticated: true, isLoading: false });
  mocks.query.mockImplementation((query) => {
    switch (getFunctionName(query)) {
      case "owner:get":
        return { isOwner: true };
      case "spending:month":
        return monthData();
      case "spending:trends":
        return { today: "2026-10-09", months: [], groups: [] };
      case "spending:payee":
        return payeeData();
      case "inboundEmails:recent":
        return [];
      case "inboundEmails:latestReceivedAt":
        return null;
    }
  });
}

test.each([
  {
    auth: { isAuthenticated: false, isLoading: true },
    owner: undefined,
    text: "Opening your record…",
  },
  {
    auth: { isAuthenticated: true, isLoading: false },
    owner: undefined,
    text: "Opening your record…",
  },
  {
    auth: { isAuthenticated: false, isLoading: false },
    owner: undefined,
    text: "We couldn&#x27;t check your sign-in.",
  },
  {
    auth: { isAuthenticated: true, isLoading: false },
    owner: null,
    text: "This fud belongs to someone else.",
  },
])("every route shares the gate state: $text", ({ auth, owner, text }) => {
  mocks.auth.mockReturnValue(auth);
  mocks.query.mockReturnValue(owner);
  const html = routes.map(({ pathname }) => {
    mocks.pathname = pathname;
    return renderDashboard();
  });
  for (const screen of html) {
    expect(screen).toBe(html[0]);
    expect(screen).toContain(text);
    if (owner === null) expect(screen).toContain("user_owner");
  }
  expect(mocks.query).toHaveBeenCalledWith(api.owner.get, auth.isAuthenticated ? {} : "skip");
});

test("the Owner opens a Payee with Jakarta's date and retains the return month", () => {
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-08T17:00:00Z"));
  mocks.pathname = "/payee";
  mocks.params = "name=GRAB&month=2026-08";
  ownerQueries();
  const html = renderDashboard();
  expect(html).toMatch(/<h1[^>]*>Grab<\/h1>/);
  expect(html).toContain('href="/?month=2026-08"');
  expect(mocks.query).toHaveBeenCalledWith(api.spending.payee, {
    name: "GRAB",
    today: "2026-10-09",
  });
});

test.each(["month=2026-08", "name=&month=2026-08", "name=%20%09", `name=${"X".repeat(201)}`])(
  "an empty or invalid Payee URL %s skips its query",
  (params) => {
    mocks.pathname = "/payee";
    mocks.params = params;
    ownerQueries();
    expect(renderDashboard()).toContain("This record is unavailable.");
    expect(mocks.query).toHaveBeenCalledWith(api.spending.payee, "skip");
    const payeeCalls = mocks.query.mock.calls.filter(
      ([query]) => getFunctionName(query) === "spending:payee",
    );
    expect(payeeCalls).toHaveLength(1);
    expect(payeeCalls[0][1]).toBe("skip");
  },
);

test("the Owner sees Trends through the route and retains the month", () => {
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-08T17:00:00Z"));
  mocks.pathname = "/trends";
  ownerQueries();
  const html = renderDashboard();
  expect(html).toMatch(/<h1[^>]*>Trends<\/h1>/);
  expect(html).toContain('href="/?month=2026-08"');
  expect(html).toContain("No Transactions yet.");
  expect(mocks.query).toHaveBeenCalledWith(api.spending.trends, { today: "2026-10-09" });
});

test.each(routes)("$pathname renders the shared OwnerPage", ({ Page }) => {
  expect(Page().type).toBe(OwnerPage);
});

test.each(routes)("$pathname uses OwnerPage's signed-out screen", async ({ Page }) => {
  expect(Page().type).toBe(OwnerPage);
  mocks.withAuth.mockResolvedValue({ user: null });
  const html = renderToStaticMarkup(await OwnerPage());
  expect(html).toBe(renderToStaticMarkup(createElement(SignedOutView)));
  expect(html).toContain('href="/sign-in"');
  expect(html).toContain("Continue with Google");
  expect(mocks.cookies).not.toHaveBeenCalled();
});

test("OwnerPage passes the Owner id and stored Groups view to Dashboard", async () => {
  mocks.withAuth.mockResolvedValue({ user: { id: "user_owner" } });
  mocks.cookies.mockResolvedValue({ get: () => ({ value: "blocks" }) });
  const page = await OwnerPage();
  expect(page.props.children.type).toBe(Dashboard);
  expect(page.props.children.props).toEqual({ workosUserId: "user_owner", initialView: "blocks" });
});
