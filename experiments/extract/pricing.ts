// USD per 1M tokens, Standard tier, paid. Output includes thinking tokens.
// The page has no gemini-3.5-flash section.
export const pricingSource = "https://aistudio.google.com/docs/pricing";
export const pricingCheckedOn = "2026-12-21";

export type Price = { input: number; output: number };
type PriceWindow = Price & { from?: string; until?: string };

const introductory: PriceWindow = { until: "2026-12-31", input: 0.75, output: 3.75 };
const standard: PriceWindow = { from: "2027-01-01", input: 1.5, output: 7.5 };

const schedules: Record<string, PriceWindow[] | undefined> = {
  "gemini-3.5-flash-lite": [{ input: 0.3, output: 2.5 }],
  "gemini-3.6-flash": [introductory, standard],
  "gemini-3.8-flash": [introductory, standard],
};

export function priceOn(model: string, isoDate: string): Price | undefined {
  const window = schedules[model]?.find(
    ({ from, until }) => (!from || from <= isoDate) && (!until || isoDate <= until),
  );
  return window && { input: window.input, output: window.output };
}
