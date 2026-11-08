import { spawnSync } from "node:child_process";
import { z } from "zod";
import { experimental_readRawConfig } from "wrangler";

const workersSchema = z.array(
  z.object({
    id: z.string(),
    name: z.string(),
    subdomain: z.object({ preview_url_suffix: z.string().optional() }).optional(),
  }),
);
const appsSchema = z.array(
  z.object({
    id: z.string(),
    type: z.string(),
    domain: z.string().nullish(),
    self_hosted_domains: z.array(z.string()).nullish(),
    destinations: z
      .array(
        z.object({
          type: z.string(),
          worker_id: z.string().optional(),
          uri: z.string().optional(),
          overrides: z
            .array(
              z.object({
                behavior: z.literal("public"),
                path_pattern: z.string(),
              }),
            )
            .default([]),
        }),
      )
      .default([]),
  }),
);
const policiesSchema = z.array(
  z.object({ decision: z.string(), include: z.array(z.unknown()).default([]) }),
);

export async function checkPreviewAccess({
  accountId,
  apiToken,
  workerName,
  fetcher = fetch,
}: {
  accountId?: string;
  apiToken?: string;
  workerName: string;
  fetcher?: (url: string, init: RequestInit) => Promise<Response>;
}) {
  if (!accountId || !apiToken)
    throw new Error(
      "Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN with Workers Scripts Read and Access Apps and Policies Read.",
    );
  const base = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}`;
  const get = async (path: string) => {
    const response = await fetcher(base + path, {
      headers: { Authorization: `Bearer ${apiToken}` },
      redirect: "error",
    });
    if (!response.ok)
      throw new Error(`Cloudflare Access preflight failed (HTTP ${response.status}).`);
    const body = z
      .object({ success: z.literal(true), result: z.unknown() })
      .passthrough()
      .parse(await response.json());
    return body;
  };
  const list = async <T>(path: string, schema: z.ZodType<T[]>) => {
    const values: T[] = [];
    let page = 1;
    let pages = 1;
    do {
      const result = z
        .object({
          result: schema,
          result_info: z
            .object({
              total_pages: z.number().int().nonnegative().optional(),
              total_count: z.number().int().nonnegative().optional(),
              per_page: z.number().int().positive().optional(),
            })
            .refine((info) => info.total_pages !== undefined || info.total_count !== undefined)
            .optional(),
        })
        .parse(await get(`${path}?page=${page}&per_page=50`));
      values.push(...result.result);
      const info = result.result_info;
      pages =
        info?.total_pages ??
        (info?.total_count !== undefined ? Math.ceil(info.total_count / (info.per_page ?? 50)) : 1);
      page += 1;
    } while (page <= pages);
    return values;
  };
  const workers = await list("/workers/workers", workersSchema);
  const worker = workers.find(({ name }) => name === workerName);
  if (!worker)
    throw new Error(`Create ${workerName} and protect its Previews with Cloudflare Access first.`);
  const suffix = worker.subdomain?.preview_url_suffix;
  if (!suffix) throw new Error("Configure the account's workers.dev Preview hostname first.");
  const matchesHostname = (uri: string) => {
    const host = new URL(uri.includes("://") ? uri : `https://${uri}`).hostname;
    if (!host.includes("*")) return host.endsWith(suffix);
    const end = host.slice(host.lastIndexOf("*") + 1);
    return suffix.endsWith(end) || end.endsWith(suffix);
  };
  type Destination = z.infer<typeof appsSchema>[number]["destinations"][number];
  const isPreview = (destination: Destination) =>
    destination.type === "all_preview_workers" ||
    (destination.type === "preview_worker" && destination.worker_id === worker.id);
  const couldOverridePreview = (destination: Destination) =>
    isPreview(destination) ||
    (destination.type === "worker" &&
      (!destination.worker_id || destination.worker_id === worker.id)) ||
    (destination.type === "preview_worker" && !destination.worker_id) ||
    (destination.type === "public" && (!destination.uri || matchesHostname(destination.uri)));
  const apps = await list("/access/apps", appsSchema);
  if (!apps.some((app) => app.type === "self_hosted" && app.destinations.some(isPreview)))
    throw new Error(
      `Protect ${workerName} Previews with a Worker-level Cloudflare Access application first.`,
    );
  const relevantApps = apps.filter(
    (app) =>
      app.type === "self_hosted" &&
      (app.destinations.some(couldOverridePreview) ||
        (app.domain && matchesHostname(app.domain)) ||
        app.self_hosted_domains?.some(matchesHostname)),
  );
  for (const app of relevantApps) {
    if (
      app.destinations.some(
        (destination) => couldOverridePreview(destination) && destination.overrides.length > 0,
      )
    )
      throw new Error("Preview Access cannot have public path overrides.");
    const policies = await list(
      `/access/apps/${encodeURIComponent(app.id)}/policies`,
      policiesSchema,
    );
    if (
      !policies.length ||
      policies.some(({ decision }) => decision === "bypass") ||
      !policies.some(({ decision, include }) => decision === "allow" && include.length > 0)
    )
      throw new Error("Preview Access must have an allow policy and no Bypass policies.");
  }
}

function wrangler(args: string[], env: NodeJS.ProcessEnv = process.env) {
  const result = spawnSync(
    "pnpm",
    ["exec", "wrangler", ...args, "--config", "wrangler.web.jsonc"],
    {
      stdio: ["inherit", "pipe", "inherit"],
      encoding: "utf8",
      env,
    },
  );
  if (result.error) throw new Error("Wrangler could not start.");
  process.stdout.write(result.stdout);
  if (result.status !== 0) throw new Error(`wrangler ${args[0]} failed.`);
  return result.stdout;
}

// Version commands leave custom domains alone, so the Workers Builds token needs no zone
// permissions. Apply domain changes with `wrangler triggers deploy` from a DNS-capable login.
function publish(args: string[], env?: NodeJS.ProcessEnv) {
  const branch = process.env.WORKERS_CI_BRANCH;
  const upload = wrangler(
    ["versions", "upload", ...args, ...(branch ? ["--message", branch] : [])],
    env,
  );
  const version = /Worker Version ID: ([0-9a-f-]{36})/.exec(upload)?.[1];
  if (!version) throw new Error("Wrangler did not report the uploaded version.");
  wrangler(["versions", "deploy", `${version}@100`, ...args, "--yes"], env);
}

if (import.meta.main) {
  try {
    const [mode, ...extra] = process.argv.slice(2);
    if (extra.length || (mode && mode !== "--check-only" && mode !== "--production"))
      throw new Error("Use preview:web, deploy:web, or check:preview-access.");
    const { rawConfig } = experimental_readRawConfig({ config: "wrangler.web.jsonc" });
    if (!rawConfig.name) throw new Error("The web Worker needs a name in wrangler.web.jsonc.");
    if (
      rawConfig.routes?.some(
        (route: unknown) =>
          typeof route === "object" &&
          route !== null &&
          "previews_enabled" in route &&
          route.previews_enabled,
      )
    )
      throw new Error(
        "The Preview Access check supports workers.dev hosts. Review custom Preview domains before enabling them.",
      );
    await checkPreviewAccess({
      accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
      apiToken: process.env.CLOUDFLARE_API_TOKEN,
      workerName: rawConfig.name,
    });
    console.log("Cloudflare Access protects this Worker's Previews.");
    if (mode === "--production") publish([]);
    else if (!mode) {
      wrangler(["preview"]);
      // Workers Builds pins Wrangler to fud-web. The public demo host is its own Worker, so those
      // pins must not apply.
      const {
        WRANGLER_CI_OVERRIDE_NAME: _name,
        WRANGLER_CI_MATCH_TAG: _tag,
        WRANGLER_CI_GENERATE_PREVIEW_ALIAS: _alias,
        ...hostEnv
      } = process.env;
      publish(["--env", "preview"], hostEnv);
    }
  } catch (error) {
    console.error(
      error instanceof z.ZodError
        ? "Cloudflare returned an unsupported Access response."
        : error instanceof Error
          ? error.message
          : "Web publishing failed.",
    );
    process.exitCode = 1;
  }
}
