import { endpointFor, responseSchema } from "./prompt";

export type Usage = { prompt: number; output: number; thoughts: number; total: number };
export type GeminiCall = {
  rawText: string;
  items: unknown;
  usage: Usage;
  latencyMs: number;
  attempts: number;
  error?: string;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export type Media = { mimeType: string; bytes: Uint8Array };

export async function callGemini(prompt: string, model: string, media?: Media): Promise<GeminiCall> {
  const endpoint = endpointFor(model);
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY is not set. Run through `deadbolt run`.");
  const parts: unknown[] = [{ text: prompt }];
  if (media) {
    parts.push({
      inlineData: { mimeType: media.mimeType, data: Buffer.from(media.bytes).toString("base64") },
    });
  }
  const body = JSON.stringify({
    contents: [{ role: "user", parts }],
    generationConfig: {
      temperature: 0,
      // V1 uses MINIMAL on Flash-Lite. gemini-3.8-flash answers 400 to MINIMAL, so the other models get LOW.
      thinkingConfig: { thinkingLevel: model.includes("lite") ? "MINIMAL" : "LOW" },
      responseMimeType: "application/json",
      responseSchema,
    },
  });
  let attempts = 0;
  for (;;) {
    attempts += 1;
    const callStarted = performance.now();
    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body,
      });
    } catch (error) {
      if (attempts < 5) {
        await sleep(1000 * attempts);
        continue;
      }
      throw new Error(`network: ${(error as Error).message}`);
    }
    if (!response.ok) {
      const detail = await response.text();
      const status = /"status":\s*"([A-Z_]+)"/.exec(detail)?.[1] ?? "unknown";
      if ([429, 500, 502, 503, 504].includes(response.status) && attempts < 6) {
        await sleep(2000 * attempts);
        continue;
      }
      throw new Error(`gemini http ${response.status} ${status}: ${detail.slice(0, 300)}`);
    }
    const json = (await response.json()) as {
      candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        thoughtsTokenCount?: number;
        totalTokenCount?: number;
      };
    };
    const latencyMs = performance.now() - callStarted;
    const u = json.usageMetadata ?? {};
    const usage = {
      prompt: u.promptTokenCount ?? 0,
      output: u.candidatesTokenCount ?? 0,
      thoughts: u.thoughtsTokenCount ?? 0,
      total: u.totalTokenCount ?? 0,
    };
    const rawText = (json.candidates?.[0]?.content?.parts ?? [])
      .map((part) => part.text ?? "")
      .join("")
      .trim();
    try {
      const parsed = JSON.parse(rawText) as { items?: unknown };
      return { rawText, items: parsed.items, usage, latencyMs, attempts };
    } catch {
      const finish = json.candidates?.[0]?.finishReason ?? "none";
      return { rawText, items: undefined, usage, latencyMs, attempts, error: `unparseable (${finish})` };
    }
  }
}
