import { groups, type GroupId } from "./groups";

export type OwnerPreferences = {
  bigThresholdMinor: number;
  groups: GroupId[];
  onboarded: boolean;
};

export type PreferencesInput = Pick<OwnerPreferences, "bigThresholdMinor" | "groups">;

export const defaultPreferences: OwnerPreferences = {
  bigThresholdMinor: 80_000_000,
  groups: groups.map(({ id }) => id),
  onboarded: false,
};

function isGroupId(value: unknown): value is GroupId {
  return groups.some(({ id }) => id === value);
}

export function readPreferencesInput(value: unknown): PreferencesInput | null {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    !("bigThresholdMinor" in value) ||
    !("groups" in value) ||
    Object.keys(value).some((key) => key !== "bigThresholdMinor" && key !== "groups")
  )
    return null;
  const { bigThresholdMinor, groups: selectedGroups } = value;
  if (
    typeof bigThresholdMinor !== "number" ||
    !Number.isSafeInteger(bigThresholdMinor) ||
    bigThresholdMinor <= 0 ||
    !Array.isArray(selectedGroups) ||
    selectedGroups.length === 0 ||
    selectedGroups.length > groups.length ||
    !selectedGroups.every(isGroupId) ||
    new Set(selectedGroups).size !== selectedGroups.length
  )
    return null;
  return { bigThresholdMinor, groups: [...selectedGroups] };
}
