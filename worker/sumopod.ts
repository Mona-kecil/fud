import { reserveCall } from "./ai-usage";
import { z } from "zod";
import { boundedJson } from "./bounded-json";
import type { Env } from "./env";

export function agentConfig(env: Env, owner: string) {
  const key = env.SUMOPOD_API_KEY?.trim();
  const model = env.SUMOPOD_MODEL?.trim();
  if (
    !key ||
    !model ||
    !/^(?:deepseek\/)?deepseek[-.]/i.test(model) ||
    env.FUD_AGENT_OWNER_ID !== owner
  )
    return null;
  return {
    key,
    model,
    reserve: (feature: "ask" | "receipt") => reserveCall(env, owner, feature),
  };
}

export function modelJson(content: string): unknown {
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(content.trim());
  return JSON.parse(fenced?.[1] ?? content);
}

const responseSchema = z.object({
  choices: z
    .array(
      z
        .object({
          finish_reason: z.enum(["tool_calls", "stop"]),
          message: z.object({
            content: z.string().max(4000).nullish(),
            reasoning_content: z.string().nullish(),
            tool_calls: z
              .array(
                z.object({
                  id: z.string().min(1).max(200),
                  type: z.literal("function"),
                  function: z.object({ name: z.string().max(64), arguments: z.string().max(4096) }),
                }),
              )
              .max(6)
              .nullish(),
          }),
        })
        .or(z.object({ finish_reason: z.literal("length") })),
    )
    .length(1),
});

type Config = NonNullable<ReturnType<typeof agentConfig>>;

export async function complete(
  config: Config,
  messages: object[],
  signal: AbortSignal,
  tools?: readonly object[],
  maxTokens = 4096,
  feature: "ask" | "receipt" = "ask",
) {
  const body = JSON.stringify({ model: config.model, messages, tools, max_tokens: maxTokens });
  if (new TextEncoder().encode(body).length > 256 * 1024)
    throw new Error("Model context too large.");
  signal.throwIfAborted();
  const settle = await config.reserve(feature);
  let usage: unknown;
  let cost: string | null = null;
  let completed = false;
  let status: number | undefined;
  const started = Date.now();
  try {
    const response = await fetch("https://ai.sumopod.com/v1/chat/completions", {
      method: "POST",
      redirect: "manual",
      headers: {
        Authorization: `Bearer ${config.key}`,
        "Content-Type": "application/json",
      },
      body,
      signal,
    });
    status = response.status;
    cost = response.headers.get("x-litellm-response-cost");
    if (!response.ok) throw new Error("Provider unavailable.");
    const result = await boundedJson(response, 64 * 1024);
    if (typeof result === "object" && result && "usage" in result) usage = result.usage;
    const choice = responseSchema.parse(result).choices[0];
    completed = true;
    return choice;
  } catch (error) {
    console.warn({
      event: "fud_provider_failed",
      provider: "deepseek",
      feature,
      status,
      outcome: signal.aborted
        ? "timeout"
        : status === undefined
          ? "transport"
          : status >= 200 && status < 300
            ? "invalid_response"
            : "http",
      durationMs: Date.now() - started,
    });
    throw error;
  } finally {
    // Missing usage remains unknown. Never release a reservation after dispatch.
    await settle(completed, usage, cost).catch(() => console.error("fud_usage_unsettled"));
  }
}
