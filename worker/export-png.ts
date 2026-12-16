import { initWasm, Resvg } from "@resvg/resvg-wasm";
import wasm from "@resvg/resvg-wasm/index_bg.wasm";
import { formatSvgCard, type PeriodReport } from "../domain/export";
import { fonts } from "./export-fonts";

let ready: Promise<void> | undefined;

// initWasm throws on a second call, so each isolate compiles the module once.
function init() {
  ready ??= initWasm(wasm).catch((error: unknown) => {
    ready = undefined;
    throw error;
  });
  return ready;
}

export async function formatPngCard(report: PeriodReport): Promise<Uint8Array> {
  await init();
  const resvg = new Resvg(formatSvgCard(report), {
    font: {
      fontBuffers: [fonts.regular, fonts.bold],
      defaultFontFamily: "Inter",
      sansSerifFamily: "Inter",
    },
  });
  try {
    return resvg.render().asPng();
  } finally {
    resvg.free();
  }
}
