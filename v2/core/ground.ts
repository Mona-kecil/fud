import { ExtractedItem } from "./model.ts";

const squash = (value: string) => value.replace(/\s+/g, " ").trim();

export const appearsVerbatim = (text: string, needle: string) =>
  squash(needle) !== "" && squash(text).includes(squash(needle));

type TextField = Extract<keyof ExtractedItem, `${string}Text`>;

export const groundedFields = (
  Object.keys(ExtractedItem.fields) as Array<keyof ExtractedItem>
).filter((name): name is TextField => name.endsWith("Text"));

export type Grounding = { failed: ReadonlyArray<TextField | "party">; passed: boolean };

export function ground(
  item: ExtractedItem,
  chosenParty: string | null,
  source: { text: string; subject?: string; sender?: string },
): Grounding {
  const parts = [source.text, source.subject, source.sender].filter((part) => part !== undefined);
  const found = (needle: string) => parts.some((part) => appearsVerbatim(part, needle));
  const failed: Array<TextField | "party"> = groundedFields.filter(
    (field) => item[field] !== null && !found(item[field]),
  );
  if (chosenParty !== null && !found(chosenParty)) failed.push("party");
  return { failed, passed: failed.length === 0 };
}
