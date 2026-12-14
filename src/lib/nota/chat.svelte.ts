import { CallLimitError, ChatError } from "../../../app/data";
import type { ChatStep, ChatSummary, ChatTurn } from "../../../domain/ask";
import type { Live } from "../record-types";

export function createChat(live: () => Live) {
  let turns = $state<ChatTurn[]>([]);
  let threads = $state<ChatSummary[]>([]);
  let thread = $state<string | null>(null);
  let draft = $state("");
  let latest = $state<number>();
  let pending = $state("");
  let steps = $state<ChatStep[]>([]);
  let failure = $state("");
  let historyError = $state("");
  let loading = $state(false);
  let listing = $state(false);
  let days = $state<number>();
  let more = $state(false);
  let earlier = $state(false);
  let listRequest = 0;
  let request = 0;

  async function list(append = false) {
    const api = live().ask?.conversations;
    if (!api) return;
    const version = ++listRequest;
    listing = true;
    historyError = "";
    try {
      const result = await api.list(append ? threads.at(-1)?.last : undefined);
      if (version !== listRequest) return;
      days = result.days;
      threads = append
        ? [...threads, ...result.threads.filter((t) => !threads.some((s) => s.thread === t.thread))]
        : result.threads;
      more = result.more;
    } catch {
      if (version === listRequest) historyError = "Riwayat belum termuat.";
    } finally {
      if (version === listRequest) listing = false;
    }
  }

  function fresh() {
    if (pending) return;
    request++;
    latest = undefined;
    loading = false;
    thread = null;
    turns = [];
    steps = [];
    failure = "";
    draft = "";
    earlier = false;
  }

  async function open(id: string, prepend = false) {
    const api = live().ask?.conversations;
    if (!api || pending || loading) return;
    const version = ++request;
    loading = true;
    historyError = "";
    try {
      const page = await api.page(id, prepend ? turns[0]?.id : undefined);
      if (version !== request) return;
      if (!prepend) {
        latest = undefined;
        turns = [];
        thread = page.turns.length ? id : null;
        failure = thread ? "" : "Obrolan ini sudah berakhir.";
        draft = "";
      }
      turns = [...page.turns, ...turns];
      earlier = page.more;
    } catch {
      if (version === request) historyError = "Obrolan belum termuat.";
    } finally {
      if (version === request) loading = false;
    }
  }

  async function remove() {
    const api = live().ask?.conversations;
    if (!api || pending || loading || !thread) return;
    const id = thread;
    const version = ++request;
    loading = true;
    try {
      await api.remove(id);
      if (version !== request) return;
      fresh();
      threads = threads.filter((t) => t.thread !== id);
      void list();
    } catch {
      if (version === request) historyError = "Obrolan belum terhapus.";
    } finally {
      if (version === request) loading = false;
    }
  }

  async function send(question = draft.trim()) {
    const api = live().ask;

    if (!question || pending || loading || !api || api.mode === "off") return;
    const version = ++request;
    failure = "";
    pending = question;
    steps = [];
    draft = "";
    try {
      const response = await api.send(question, thread, (step) => {
        if (version === request) steps.push(step);
      });
      if (version !== request) return;
      const { thread: id, turn } = response;
      latest = turn.id;
      turns.push(turn);
      if (id) {
        thread = id;
        const previous = threads.find((t) => t.thread === id);
        const first = turns.find((t) => t.expiresAt > turn.createdAt) ?? turn;
        const keep = previous && previous.titleExpiresAt > turn.createdAt;
        threads = [
          {
            thread: id,
            title: keep ? previous.title : first.question.slice(0, 80),
            titleExpiresAt: keep ? previous.titleExpiresAt : first.expiresAt,
            updatedAt: turn.createdAt,
            last: turn.id,
          },
          ...threads.filter((t) => t.thread !== id),
        ];
        if (listing) void list();
      }
      if (turn.result.changes.length) void live().refresh?.();
    } catch (error) {
      if (version !== request) return;
      if (!draft) draft = question;
      if (error instanceof ChatError && error.status === 404) {
        turns = [];
        thread = null;
        earlier = false;
        void list();
      }
      failure =
        error instanceof CallLimitError
          ? "Batas AI tercapai. Coba lagi setelah kuota diperbarui."
          : error instanceof ChatError && error.status === 404
            ? "Obrolan ini sudah berakhir. Kirim lagi untuk memulai obrolan baru."
            : error instanceof ChatError && [403, 409].includes(error.status)
              ? "Akses atau obrolan berubah. Muat ulang Fud."
              : "Fud belum bisa menjawab. Coba lagi.";
    } finally {
      if (version === request) pending = "";
    }
  }
  return {
    get draft() {
      return draft;
    },
    set draft(value: string) {
      draft = value;
    },
    get latest() {
      return latest;
    },
    get pending() {
      return pending;
    },
    get steps() {
      return steps;
    },
    get failure() {
      return failure;
    },
    get turns() {
      return turns;
    },
    get thread() {
      return thread;
    },
    get threads() {
      return threads;
    },
    get loading() {
      return loading;
    },
    get listing() {
      return listing;
    },
    get days() {
      return days;
    },
    get more() {
      return more;
    },
    get earlier() {
      return earlier;
    },
    get historyError() {
      return historyError;
    },
    send,
    open,
    list,
    remove,
    fresh,
    dispose() {
      request++;
      listRequest++;
    },
  };
}
export type Chat = ReturnType<typeof createChat>;
