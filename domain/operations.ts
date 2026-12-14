export const apiEndpoints = [
  "home",
  "changes",
  "dashboard",
  "gmail",
  "history",
  "chat",
  "chats",
] as const;
export type ApiEndpoint = (typeof apiEndpoints)[number];

export const backgroundJobs = ["gmail", "merchant", "alert", "maintenance"] as const;
export type BackgroundJob = (typeof backgroundJobs)[number];

export const aiFeatures = ["ask", "category", "receipt"] as const;

export function operationsHours(value: string | null) {
  return value === "168" ? 168 : 24;
}
