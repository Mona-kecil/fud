import { groups, type GroupId } from "./groups";

export type OwnerPreferences = {
  groups: GroupId[];
  onboarded: boolean;
};

export type PreferencesInput = Pick<OwnerPreferences, "groups">;

export const defaultPreferences: OwnerPreferences = {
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
    !("groups" in value) ||
    Object.keys(value).some((key) => key !== "groups")
  )
    return null;
  const { groups: selectedGroups } = value;
  if (
    !Array.isArray(selectedGroups) ||
    selectedGroups.length === 0 ||
    selectedGroups.length > groups.length ||
    !selectedGroups.every(isGroupId) ||
    new Set(selectedGroups).size !== selectedGroups.length
  )
    return null;
  return { groups: [...selectedGroups] };
}
