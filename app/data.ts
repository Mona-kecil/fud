import type { ChatEvent, ChatStep, ChatList, ChatPage } from "../domain/ask";
import type { GmailSettings, GmailDisconnectResult } from "../domain/gmail";
import type { OwnerPreferences, PreferencesInput } from "../domain/preferences";
import type { GroupId, RepeatingPaymentEnd } from "./month";
import type { PushSettings } from "../src/lib/record-types";

export class CallLimitError extends Error {}
export class ReadTransportError extends Error {}
export class ReadAuthError extends Error {}
export class ReadServerError extends Error {}

export async function read<T>(path: string): Promise<T> {
  const response = await fetch(`/api/fud/${path}`, { cache: "no-store" }).catch(() => {
    throw new ReadTransportError("Couldn’t reach your record. Try Refresh.");
  });
  if (response.status === 401 || response.status === 403)
    throw new ReadAuthError("Couldn’t load your record. Try Refresh.");
  if (response.status >= 500) throw new ReadServerError("Couldn’t load your record. Try Refresh.");
  if (!response.ok) throw new Error("Couldn’t load your record. Try Refresh.");
  return response.json();
}

async function write<T = unknown>(path: string, body: unknown): Promise<T | undefined> {
  const response = await fetch(`/api/fud/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  if (response.status === 429) throw new CallLimitError();
  if (!response.ok) throw new Error("Couldn’t complete the request. Try again.");
  return response.status === 204 ? undefined : response.json();
}

export const setPayeeGroup = (counterparty: string, group: GroupId | null, onlyUnassigned?: true) =>
  write<{ id: string | null }>("payee-group", { counterparty, group, onlyUnassigned });
export const undoCorrection = (id: string) => write("ai/undo", { id });
export const endRepeatingPayment = (payment: RepeatingPaymentEnd) =>
  write("repeating-end", payment);
export const subscribe: PushSettings["subscribe"] = (subscription) =>
  write("push/subscribe", subscription);
export const unsubscribe: PushSettings["unsubscribe"] = (subscription) =>
  write("push/unsubscribe", subscription);
export const ownsPushSubscription = async (endpoint: string): Promise<boolean> => {
  const result = await write<{ active: boolean }>("push/status", { endpoint });
  if (!result) throw new Error("Couldn’t check notifications. Try again.");
  return result.active;
};
export const connectGmail = async (settings: GmailSettings) => {
  const result = await write<{ url: string }>("gmail/connect", settings);
  if (!result) throw new Error("Couldn’t connect Gmail.");
  return result;
};
export const setReceiptAi = (revision: string, shareMaskedLayout: boolean) =>
  write("gmail/receipt-ai", { revision, shareMaskedLayout });
export const syncGmail = () => write<{ queued: boolean }>("gmail/sync", {});
export const importGmail = () => write("gmail/import", {});
export const disconnectGmail = async () => {
  const result = await write<GmailDisconnectResult>("gmail/disconnect", {});
  if (!result) throw new Error("Couldn’t disconnect Gmail.");
  return result;
};

export const savePreferences = async (input: PreferencesInput) => {
  const result = await write<OwnerPreferences>("preferences", input);
  if (!result) throw new Error("Pengaturan belum tersimpan. Coba lagi.");
  return result;
};

export class ChatError extends Error {
  constructor(public status: number) {
    super("Chat unavailable.");
  }
}

export const conversations = {
  list: (before?: number) => read<ChatList>("ai/chats" + (before ? "?before=" + before : "")),
  page: (thread: string, before?: number) =>
    read<ChatPage>(
      "ai/chats?thread=" + encodeURIComponent(thread) + (before ? "&before=" + before : ""),
    ),
  remove: (thread: string) => write("ai/chat-delete", { thread }),
};

export async function ask(
  question: string,
  thread: string | null,
  progress: (step: ChatStep) => void,
) {
  const response = await fetch("/api/fud/ai/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ question, thread }),
    cache: "no-store",
  });
  if (response.status === 429) throw new CallLimitError();
  if (!response.ok || !response.body) throw new ChatError(response.status);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) throw new ChatError(502);
      buffer += decoder.decode(chunk.value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop()!;
      for (const line of lines) {
        const event = JSON.parse(line) as ChatEvent;
        if (event.type === "done") return event;
        if (event.type === "error") {
          if (event.status === 429) throw new CallLimitError();
          throw new ChatError(event.status);
        }
        progress(event.step);
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export async function suggestCategory(payeeKey: string) {
  const result = await write<{ groupId: GroupId | null }>("ai/suggest", {
    payeeKey,
    shareBusinessName: true,
  });
  if (!result) throw new Error("Saran belum tersedia.");
  return result.groupId;
}
