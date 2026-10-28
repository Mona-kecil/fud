import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { expect, test, vi } from "vitest";
import { config } from "../proxy";

vi.mock("@workos-inc/authkit-nextjs", () => ({ authkitProxy: vi.fn() }));

test("public app images bypass AuthKit while private pages and similar paths stay protected", () => {
  const matches = (url: string) => unstable_doesMiddlewareMatch({ config, nextConfig: {}, url });
  const publicPaths = [
    "/icon.png?icon=fixture",
    "/mascot-hug-v1.png",
    "/mascot-sorting-v1.png",
    "/mascot-welcome-v1.png",
    "/apple-icon.png",
    "/icons/icon-192.png",
    "/icons/icon-512.png",
    "/manifest.webmanifest",
    "/sw.js",
    "/_next/static/chunks/app.js",
    "/_next/image?url=%2Fmascot-hug-v1.png&w=96&q=75",
    "/demo?month=2026-10",
    "/demo/payee?name=fixture",
  ];
  const privatePaths = [
    "/",
    "/settings",
    "/payee?name=fixture",
    "/trends",
    "/api/fud/dashboard?month=2026-10",
    "/api/fud/payee-group",
    "/api/fud/mascot-hug-v1.png",
    "/mascot-hug-v1.png/private",
    "/mascot-hug-v1Xpng",
    "/mascot-new.png",
    "/icon.png/private",
    "/iconXpng",
    "/democracy",
  ];
  expect(publicPaths.filter(matches)).toEqual([]);
  expect(privatePaths.filter((path) => !matches(path))).toEqual([]);
});
