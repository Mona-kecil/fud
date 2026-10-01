import { httpRouter } from "convex/server";
import { internal } from "./_generated/api";
import { httpAction } from "./_generated/server";
import { isEmailPayload } from "./emailPayload";

const MAX_BODY_BYTES = 256 * 1024;

function secretsMatch(actual: string, expected: string) {
  const encoder = new TextEncoder();
  const a = encoder.encode(actual);
  const b = encoder.encode(expected);
  let mismatch = a.length ^ b.length;
  // Inspect every byte so a matching prefix does not shorten the comparison.
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    mismatch |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return mismatch === 0;
}

const receiveEmail = httpAction(async (ctx, request) => {
  const secret = process.env.INBOUND_EMAIL_SECRET;
  const authorization = request.headers.get("authorization") ?? "";
  if (!secret || !secretsMatch(authorization, `Bearer ${secret}`)) {
    return new Response("Unauthorized", { status: 401 });
  }
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) {
    return new Response("Body too large", { status: 413 });
  }
  const reader = request.body?.getReader();
  if (!reader) return new Response("Missing body", { status: 400 });
  const chunks: Uint8Array[] = [];
  let size = 0;
  let email: unknown;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        return new Response("Body too large", { status: 413 });
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    email = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  } finally {
    reader.releaseLock();
  }
  if (!isEmailPayload(email)) return new Response("Invalid email", { status: 400 });
  await ctx.runMutation(internal.inboundEmails.receive, { email });
  return new Response(null, { status: 202 });
});

const http = httpRouter();
http.route({ path: "/inbound/email", method: "POST", handler: receiveEmail });
export default http;
