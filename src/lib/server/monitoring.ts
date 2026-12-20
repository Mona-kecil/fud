const limit = 200 * 1024;
const noBody = (status: number) => new Response(null, { status });

async function readCapped(request: Request): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(request.headers.get("Content-Length")) > limit) return null;
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

// The Sentry region lives in the DSN host, so the target comes from the DSN and nowhere else.
function envelopeUrl(dsn: string) {
  try {
    const { host, pathname } = new URL(dsn);
    const project = pathname.split("/").filter(Boolean).at(-1);
    return project && /^\d+$/.test(project) ? `https://${host}/api/${project}/envelope/` : null;
  } catch {
    return null;
  }
}

function envelopeDsn(bytes: Uint8Array): unknown {
  const end = bytes.indexOf(10);
  try {
    const header: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(end === -1 ? bytes : bytes.subarray(0, end)),
    );
    return typeof header === "object" && header !== null && "dsn" in header
      ? header.dsn
      : undefined;
  } catch {
    return undefined;
  }
}

// Browser reports travel through our own origin so ad blockers do not drop them. Only an
// envelope for our own project passes, so the route is no open relay. It forwards no header
// of the request, so the visitor's address stays out of Sentry's hands.
export async function relayEnvelope(
  request: Request,
  dsn: string | undefined,
  forward: typeof fetch = fetch,
): Promise<Response> {
  const target = dsn ? envelopeUrl(dsn) : null;
  if (!dsn || !target) return noBody(404);
  if (request.method !== "POST") return noBody(405);
  const body = await readCapped(request);
  if (body === null) return noBody(413);
  if (envelopeDsn(body) !== dsn) return noBody(403);
  try {
    const upstream = await forward(target, {
      method: "POST",
      headers: { "Content-Type": "application/x-sentry-envelope" },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    });
    return noBody(upstream.status);
  } catch {
    return noBody(502);
  }
}
