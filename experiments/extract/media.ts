import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { jakartaDate } from "./dates";
import { fixtures } from "./fixtures";
import { callGemini } from "./gemini";
import { OWNERS } from "./owners";
import { DEFAULT_MODEL, mediaPrompt, type RawItem } from "./prompt";
import { resolveItem } from "./resolve";
import { expectedFor } from "./v1";

const model = process.argv[2] ?? DEFAULT_MODEL;
const dir = fileURLToPath(new URL("./out/media/", import.meta.url));
mkdirSync(dir, { recursive: true });
const jakartaIso = (ms: number) => `${new Date(ms + 7 * 3_600_000).toISOString().slice(0, 19)}+07:00`;
const have = (cmd: string) => spawnSync("sh", ["-c", `command -v ${cmd}`]).status === 0;

type Known = { amount: number; currency: string; direction: string; counterparty: string; date: string };

async function check(label: string, mimeType: string, file: string, receivedAt: number, known: Known[]) {
  const call = await callGemini(mediaPrompt(jakartaIso(receivedAt)), model, { mimeType, bytes: readFileSync(file) });
  const raws = (Array.isArray(call.items) ? call.items : []) as RawItem[];
  console.log(`\n${label} (${model}, ${mimeType}, ${call.usage.prompt} in / ${call.usage.output} out tokens, ${call.latencyMs.toFixed(0)} ms)`);
  console.log(`  known: ${known.map((k) => `${k.amount} ${k.currency} ${k.direction} "${k.counterparty}" ${k.date}`).join("\n         ")}`);
  const resolved = raws.map((raw) => {
    try {
      const item = resolveItem(raw, { receivedAt, owners: OWNERS });
      return `${item.amountMinor} ${item.currency} ${item.direction} "${item.counterparty}" ${jakartaDate(item.occurredAt)}`;
    } catch (error) {
      return `unresolved: ${(error as Error).message} (amountText ${JSON.stringify(raw.amountText)})`;
    }
  });
  console.log(`  got:   ${resolved.join("\n         ") || "no items"}`);
  for (const raw of raws) console.log(`  copied: amountText=${JSON.stringify(raw.amountText)} dateText=${JSON.stringify(raw.dateText ?? null)} parties=${JSON.stringify(raw.parties)}`);
  if (call.error) console.log(`  error: ${call.error}`);
}

const chrome = ["google-chrome-stable", "chromium", "chromium-browser", "google-chrome"].find(have);
if (!chrome) console.log("skipped images: no headless Chrome or Chromium installed");
else {
  for (const name of ["bca-id-qris-1", "apple-receipt", "klikbca-refund"]) {
    const fixture = fixtures.find((f) => f.name === name)!;
    const html = `${dir}${name}.html`;
    const png = `${dir}${name}.png`;
    writeFileSync(html, fixture.email.html!);
    const shot = spawnSync(
      chrome,
      ["--headless=new", "--no-sandbox", "--disable-gpu", "--hide-scrollbars", "--window-size=900,1300", `--user-data-dir=${dir}profile`, `--screenshot=${png}`, `file://${html}`],
      { encoding: "utf8", timeout: 60_000 },
    );
    if (shot.status !== 0) {
      console.log(`skipped ${name}: chrome exited ${shot.status}`);
      continue;
    }
    const want = expectedFor(fixture).items[0];
    await check(`image ${name}`, "image/png", png, fixture.email.receivedAt, [
      { amount: want.amountMinor, currency: want.currency, direction: want.direction, counterparty: want.counterparty, date: jakartaDate(want.occurredAt) },
    ]);
  }
}

const today = Date.parse("2026-12-21T09:00:00+07:00");
if (!have("espeak-ng")) console.log("skipped voice note: espeak-ng not installed (piper not installed either)");
else {
  const wav = `${dir}voice.wav`;
  const say = spawnSync("espeak-ng", [
    "-v", "id", "-s", "135", "-w", wav,
    "Tadi pagi aku bayar kopi di Warung Lentera dua puluh lima ribu rupiah. Terus siang tadi aku isi bensin di Pertamina seratus lima puluh ribu rupiah.",
  ]);
  if (say.status !== 0) console.log("skipped voice note: espeak-ng failed");
  else
    await check("voice note (espeak-ng, Indonesian)", "audio/wav", wav, today, [
      { amount: 2_500_000, currency: "IDR", direction: "out", counterparty: "Warung Lentera", date: "2026-12-21" },
      { amount: 15_000_000, currency: "IDR", direction: "out", counterparty: "Pertamina", date: "2026-12-21" },
    ]);
}
