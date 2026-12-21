import { normalizeName } from "./resolve";
import type { RawItem } from "./prompt";

export { jakartaDate } from "./dates";

const squash = (value: string) => value.replace(/\s+/g, " ").trim();

export const appearsVerbatim = (text: string, needle: string) =>
  squash(needle) !== "" && squash(text).includes(squash(needle));

const textFields = [
  "amountText",
  "feeText",
  "totalText",
  "statedIdrText",
  "dateText",
  "timeText",
  "referenceText",
  "accountText",
] as const;

export type Grounding = { failed: string[]; passed: boolean };

export function ground(raw: RawItem, chosenParty: string | null, redactedText: string): Grounding {
  const failed: string[] = textFields.filter(
    (field) => raw[field] != null && !appearsVerbatim(redactedText, raw[field]),
  );
  if (chosenParty !== null && !appearsVerbatim(redactedText, chosenParty)) failed.push("party");
  return { failed, passed: failed.length === 0 };
}

export const printedInText = (text: string, name: string) =>
  normalizeName(text).includes(normalizeName(name));
