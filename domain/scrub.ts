// One scrubber for the API Worker, the web Worker and the browser. Error text from V8
// embeds input snippets (JSON.parse prints the first characters of the email it choked on),
// so a raw message can carry email content, amounts and merchant names.

type Frame = { filename?: string; abs_path?: string; vars?: unknown };
type ExceptionValue = {
  value?: string;
  mechanism?: { data?: unknown };
  stacktrace?: { frames?: Frame[] };
};

export type ScrubbableEvent = {
  message?: string;
  logentry?: { message?: string; params?: unknown };
  transaction?: string;
  exception?: { values?: ExceptionValue[] };
  breadcrumbs?: unknown;
  request?: unknown;
  extra?: unknown;
  contexts?: Record<string, unknown>;
  modules?: unknown;
  server_name?: string;
  user?: { id?: unknown };
};

// Contexts that describe the runtime and carry nothing the Owner typed or received.
const safeContexts = ["browser", "device", "os", "runtime", "cloud_resource", "culture"];

function stripQuery(text: string): string {
  return text.replace(/\?[\w%.~-]+=[^\s#]*/g, "?[query]").replace(/#[\w%.~-]+=\S*/g, "#[fragment]");
}

export function scrubText(text: string): string {
  return (
    stripQuery(text)
      // Quoted pieces, including the unterminated one V8 leaves when it cuts a snippet.
      .replace(/"[^"]*"|'[^']*'|`[^`]*`/g, "[text]")
      .replace(/["`][^"`]*$/, "[text]")
      .replace(/[^\s@<>()[\]{},;:]+@[^\s@<>()[\]{},;]+\.[^\s@<>()[\]{},;]+/g, "[email]")
      // Rupiah amounts: "Rp 4.218.500", "IDR 12000".
      .replace(/\b(?:Rp|IDR)\.?\s*\d[\d.,]*/gi, "[amount]")
      // Grouped digits such as 4.218.500 or 1,250,000.
      .replace(/\d{1,3}(?:[.,]\d{3})+/g, "[number]")
      .replace(/\d{4,}/g, "[number]")
  );
}

// Call sites set `user.id` to the pseudonymous id and nothing else. The scrubber keeps that
// id and drops every other field the SDK or a caller put on the user.
export function scrubEvent<E extends ScrubbableEvent>(event: E): E {
  const clean: ScrubbableEvent = event;
  const userId = typeof clean.user?.id === "string" ? clean.user.id : undefined;
  delete clean.request;
  delete clean.breadcrumbs;
  delete clean.extra;
  delete clean.modules;
  delete clean.server_name;
  if (userId) clean.user = { id: userId };
  else delete clean.user;
  if (clean.contexts) {
    clean.contexts = Object.fromEntries(
      Object.entries(clean.contexts).filter(([name]) => safeContexts.includes(name)),
    );
  }
  if (clean.message) clean.message = scrubText(clean.message);
  if (clean.logentry) {
    delete clean.logentry.params;
    if (clean.logentry.message) clean.logentry.message = scrubText(clean.logentry.message);
  }
  if (clean.transaction) clean.transaction = stripQuery(clean.transaction);
  for (const exception of clean.exception?.values ?? []) {
    if (exception.value) exception.value = scrubText(exception.value);
    if (exception.mechanism) delete exception.mechanism.data;
    for (const frame of exception.stacktrace?.frames ?? []) {
      delete frame.vars;
      if (frame.filename) frame.filename = stripQuery(frame.filename);
      if (frame.abs_path) frame.abs_path = stripQuery(frame.abs_path);
    }
  }
  return event;
}
