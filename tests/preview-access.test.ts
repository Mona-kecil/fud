import { expect, test, vi } from "vitest";
import { checkPreviewAccess } from "../scripts/preview-web";

const app = {
  id: "preview-app",
  type: "self_hosted",
  destinations: [{ type: "preview_worker", worker_id: "web-tag" }],
};
const allow = { decision: "allow", include: [{ email: { email: "reviewer@example.test" } }] };
const settings = { accountId: "fixture-account", apiToken: "fixture-token", workerName: "fud-web" };

function api({
  apps = [app],
  policies = [allow],
  paginatedBypass = false,
  bypassApp,
}: {
  apps?: unknown[];
  policies?: unknown[];
  paginatedBypass?: boolean;
  bypassApp?: string;
} = {}) {
  return vi.fn(async (input: string, init: RequestInit) => {
    const url = new URL(input);
    expect(url.origin).toBe("https://api.cloudflare.com");
    expect(init.headers).toEqual({ Authorization: "Bearer fixture-token" });
    expect(init.redirect).toBe("error");
    expect(init.method ?? "GET").toBe("GET");
    if (url.pathname.endsWith("/workers/workers"))
      return Response.json({
        success: true,
        result: [
          {
            name: "fud-web",
            id: "web-tag",
            subdomain: { preview_url_suffix: "-fud-web.fixture.workers.dev" },
          },
        ],
        result_info: { total_count: 1, per_page: 50 },
      });
    if (url.pathname.endsWith("/access/apps"))
      return Response.json({
        success: true,
        result: apps,
        result_info: { total_pages: apps.length ? 1 : 0 },
      });
    if (url.pathname.endsWith("/policies"))
      return Response.json({
        success: true,
        result:
          url.searchParams.get("page") === "2" || url.pathname.includes(`/${bypassApp}/`)
            ? [{ decision: "bypass", include: [] }]
            : policies,
        result_info: { total_pages: paginatedBypass ? 2 : 1 },
      });
    throw new Error("Unexpected fixture request");
  });
}

test("a Worker-level Access allow policy admits a protected preview deployment", async () => {
  await expect(checkPreviewAccess({ ...settings, fetcher: api() })).resolves.toBeUndefined();
});

test("Cloudflare total_count pagination finds a Worker on the next page", async () => {
  const other = api();
  const fetcher = vi.fn(async (input: string, init: RequestInit) => {
    const url = new URL(input);
    if (!url.pathname.endsWith("/workers/workers")) return other(input, init);
    const result =
      url.searchParams.get("page") === "1"
        ? Array.from({ length: 50 }, (_, index) => ({ name: `other-${index}`, id: `tag-${index}` }))
        : [
            {
              name: "fud-web",
              id: "web-tag",
              subdomain: { preview_url_suffix: "-fud-web.fixture.workers.dev" },
            },
          ];
    return Response.json({ success: true, result, result_info: { total_count: 51, per_page: 50 } });
  });
  await expect(checkPreviewAccess({ ...settings, fetcher })).resolves.toBeUndefined();
  expect(
    fetcher.mock.calls.some(([input]) => new URL(input).searchParams.get("page") === "2"),
  ).toBe(true);
});

test("missing credentials stop before any Cloudflare request", async () => {
  const fetcher = api();
  await expect(checkPreviewAccess({ ...settings, apiToken: undefined, fetcher })).rejects.toThrow(
    "Set CLOUDFLARE_ACCOUNT_ID",
  );
  expect(fetcher).not.toHaveBeenCalled();
});

test("another Worker's Access application cannot admit this preview", async () => {
  const fetcher = api({
    apps: [{ ...app, destinations: [{ type: "preview_worker", worker_id: "other-tag" }] }],
  });
  await expect(checkPreviewAccess({ ...settings, fetcher })).rejects.toThrow(
    "Protect fud-web Previews",
  );
});

test("a Bypass policy on a later page stops deployment", async () => {
  await expect(
    checkPreviewAccess({ ...settings, fetcher: api({ paginatedBypass: true }) }),
  ).rejects.toThrow("no Bypass policies");
});

test.each(["preview_worker", "all_preview_workers"])(
  "%s public path overrides cannot admit a private Preview",
  async (type) => {
    const destination = {
      type,
      ...(type === "preview_worker" ? { worker_id: "web-tag" } : {}),
      overrides: [{ behavior: "public", path_pattern: "/demo*" }],
    };
    const fetcher = api({ apps: [{ ...app, destinations: [destination] }] });
    await expect(checkPreviewAccess({ ...settings, fetcher })).rejects.toThrow(
      "public path overrides",
    );
  },
);

test("an Access application without an allow policy cannot admit deployment", async () => {
  await expect(checkPreviewAccess({ ...settings, fetcher: api({ policies: [] }) })).rejects.toThrow(
    "allow policy",
  );
});

test("Service Auth alone cannot admit a preview intended for human reviewers", async () => {
  const fetcher = api({
    policies: [{ decision: "non_identity", include: [{ any_valid_service_token: {} }] }],
  });
  await expect(checkPreviewAccess({ ...settings, fetcher })).rejects.toThrow("allow policy");
});

test("Cloudflare authorization errors stop deployment without exposing credentials", async () => {
  const fetcher = vi.fn(async () => new Response("fixture-provider-error", { status: 403 }));
  await expect(checkPreviewAccess({ ...settings, fetcher })).rejects.toThrow("HTTP 403");
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test("a Worker Bypass cannot override an account-wide Preview allow", async () => {
  const fetcher = api({
    apps: [
      { ...app, destinations: [{ type: "all_preview_workers" }] },
      { ...app, id: "worker-bypass", destinations: [{ type: "worker", worker_id: "web-tag" }] },
    ],
    bypassApp: "worker-bypass",
  });
  await expect(checkPreviewAccess({ ...settings, fetcher })).rejects.toThrow("no Bypass policies");
});

test("a hostname Bypass cannot override the Worker's Preview allow", async () => {
  const fetcher = api({
    apps: [
      app,
      {
        ...app,
        id: "hostname-bypass",
        destinations: [{ type: "public", uri: "*.fixture.workers.dev/demo" }],
      },
    ],
    bypassApp: "hostname-bypass",
  });
  await expect(checkPreviewAccess({ ...settings, fetcher })).rejects.toThrow("no Bypass policies");
});

test.each([
  "branch-fud-web.fixture.workers.dev/demo",
  "*.workers.dev",
  "branch-fud-web.*.workers.dev",
])("a potentially matching %s hostname Bypass stops upload", async (uri) => {
  const fetcher = api({
    apps: [app, { ...app, id: "hostname-bypass", destinations: [{ type: "public", uri }] }],
    bypassApp: "hostname-bypass",
  });
  await expect(checkPreviewAccess({ ...settings, fetcher })).rejects.toThrow("no Bypass policies");
});

test("an unrelated hostname policy does not stop protected previews", async () => {
  const fetcher = api({
    apps: [
      app,
      { ...app, id: "other-app", destinations: [{ type: "public", uri: "other.example.test" }] },
    ],
    bypassApp: "other-app",
  });
  await expect(checkPreviewAccess({ ...settings, fetcher })).resolves.toBeUndefined();
});

test("an empty Access application list with zero pages refuses upload", async () => {
  await expect(checkPreviewAccess({ ...settings, fetcher: api({ apps: [] }) })).rejects.toThrow(
    "Protect fud-web Previews",
  );
});

test.each(["domain", "self_hosted_domains"])(
  "a legacy %s hostname Bypass stops upload",
  async (field) => {
    const host = "*.fixture.workers.dev/demo";
    const fetcher = api({
      apps: [
        app,
        {
          ...app,
          id: "legacy-bypass",
          destinations: [],
          [field]: field === "domain" ? host : [host],
        },
      ],
      bypassApp: "legacy-bypass",
    });
    await expect(checkPreviewAccess({ ...settings, fetcher })).rejects.toThrow(
      "no Bypass policies",
    );
  },
);
