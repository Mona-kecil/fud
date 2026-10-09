import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";
import { Dashboard } from "../app/dashboard";
import { SignedOutView } from "../app/signed-out";
import { api } from "../convex/_generated/api";
import { payeeData } from "./fixtures/payee";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), query: vi.fn(), params: "month=2026-08" }));
vi.mock("convex/react", () => ({
  useConvexAuth: mocks.auth,
  useQuery: mocks.query,
  useMutation: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(mocks.params) }));
afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  mocks.params = "month=2026-08";
});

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
])("month, Trends, and Payee share the auth state: $text", ({ auth, owner, text }) => {
  mocks.auth.mockReturnValue(auth);
  mocks.query.mockReturnValue(owner);
  const render = (view: "month" | "trends" | "payee") =>
    renderToStaticMarkup(createElement(Dashboard, { workosUserId: "user_other", view }));
  expect(render("trends")).toBe(render("month"));
  expect(render("payee")).toBe(render("month"));
  expect(render("trends")).toContain(text);
  if (owner === null) expect(render("trends")).toContain("user_other");
});

test("the Owner sees the Payee with the Jakarta date and retained return month", () => {
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-08T17:00:00Z"));
  mocks.params = "name=GRAB&month=2026-08";
  mocks.auth.mockReturnValue({ isAuthenticated: true, isLoading: false });
  mocks.query.mockReturnValueOnce({ isOwner: true }).mockReturnValueOnce(payeeData());
  const html = renderToStaticMarkup(
    createElement(Dashboard, { workosUserId: "user_owner", view: "payee" }),
  );
  expect(html).toContain("<h1>Grab</h1>");
  expect(html).toContain('href="/?month=2026-08"');
  expect(mocks.query).toHaveBeenCalledWith(api.spending.payee, {
    name: "GRAB",
    today: "2026-10-09",
  });
});

test.each(["month=2026-08", "name=&month=2026-08", `name=${"X".repeat(201)}`])(
  "an invalid Payee URL %s skips its query and offers the month link",
  (params) => {
    mocks.params = params;
    mocks.auth.mockReturnValue({ isAuthenticated: true, isLoading: false });
    mocks.query.mockReturnValueOnce({ isOwner: true });
    const html = renderToStaticMarkup(
      createElement(Dashboard, { workosUserId: "user_owner", view: "payee" }),
    );
    expect(html).toContain("This record is unavailable.");
    expect(mocks.query).toHaveBeenCalledWith(api.spending.payee, "skip");
  },
);

test("the Owner sees Trends and the retained return month", () => {
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-08T17:00:00Z"));
  mocks.auth.mockReturnValue({ isAuthenticated: true, isLoading: false });
  mocks.query
    .mockReturnValueOnce({ isOwner: true })
    .mockReturnValueOnce({ today: "2026-10-09", months: [], groups: [] });
  const html = renderToStaticMarkup(
    createElement(Dashboard, { workosUserId: "user_owner", view: "trends" }),
  );
  expect(html).toContain("<h1>Trends</h1>");
  expect(html).toContain('href="/?month=2026-08"');
  expect(html).toContain("No transactions yet.");
  expect(html).toContain('href="/sign-out"');
  expect(mocks.query).toHaveBeenCalledWith(api.spending.trends, { today: "2026-10-09" });
});

test("the shared signed-out screen offers Google sign-in", () => {
  const html = renderToStaticMarkup(createElement(SignedOutView));
  expect(html).toContain('href="/sign-in"');
  expect(html).toContain("Continue with Google");
});
