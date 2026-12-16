import type { GroupId } from "./groups";
import { payeeKey } from "./payee";

const stopWords = new Set([
  "INDONESIA",
  "INDO",
  "INTERNATIONAL",
  "TBK",
  "JAKARTA",
  "BARAT",
  "TIMUR",
  "SELATAN",
  "UTARA",
  "PUSAT",
  "CENTRAL",
  "PARK",
  "MALL",
  "PLAZA",
  "STORE",
  "TOKO",
  "CABANG",
  "GROUP",
  "PAYMENT",
  "DEBIT",
  "BANK",
  "THE",
]);

const keywords: readonly { group: GroupId; words: readonly string[] }[] = [
  {
    group: "food",
    words: [
      "NASI",
      "MIE",
      "BAKSO",
      "AYAM",
      "SATE",
      "SOTO",
      "KOPI",
      "COFFEE",
      "CAFE",
      "KAFE",
      "RESTO",
      "RESTORAN",
      "WARTEG",
      "WARUNG",
      "BAKERY",
      "PIZZA",
      "BURGER",
      "KFC",
      "MCDONALDS",
      "STARBUCKS",
      "KITCHEN",
    ],
  },
  {
    group: "groceries",
    words: [
      "INDOMARET",
      "IDM",
      "ALFAMART",
      "ALFAMIDI",
      "LAWSON",
      "FAMILYMART",
      "SUPERINDO",
      "HYPERMART",
      "TRANSMART",
      "RANCH MARKET",
    ],
  },
  {
    group: "transport",
    words: [
      "GRAB",
      "GOJEK",
      "BLUE BIRD",
      "BLUEBIRD",
      "MRT",
      "KRL",
      "TRANSJAKARTA",
      "PERTAMINA",
      "SPBU",
      "SHELL",
      "PARKIR",
    ],
  },
  { group: "shopping", words: ["TOKOPEDIA", "LAZADA", "UNIQLO", "DIGIMAP", "IBOX", "ERAFONE"] },
  {
    group: "health",
    words: [
      "APOTEK",
      "APOTIK",
      "KIMIA FARMA",
      "GUARDIAN",
      "KLINIK",
      "RS",
      "RSIA",
      "RSPI",
      "HOSPITAL",
      "LABORATORIUM",
    ],
  },
  {
    group: "travel",
    words: ["TRAVELOKA", "TIKET", "AGODA", "AIRASIA", "GARUDA", "CITILINK", "HOTEL"],
  },
  { group: "bills", words: ["PLN", "PDAM", "TELKOMSEL", "INDIHOME"] },
  { group: "subscriptions", words: ["NETFLIX", "SPOTIFY", "ICLOUD", "YOUTUBE PREMIUM"] },
  { group: "personal", words: ["SALON", "BARBER", "GYM"] },
  { group: "entertainment", words: ["CINEMA", "CGV", "TIMEZONE"] },
  { group: "insurance", words: ["ASURANSI", "PRUDENTIAL", "ALLIANZ", "BPJS"] },
  { group: "gifts", words: ["ZAKAT", "DONASI", "BAZNAS"] },
  { group: "fees", words: ["PAJAK", "METERAI", "BIAYA ADMIN"] },
  {
    group: "wallets",
    words: ["GOPAY", "OVO", "DANA", "AIRPAY", "ESPAY", "LINKAJA", "CASH WITHDRAWAL"],
  },
  { group: "education", words: ["UNIVERSITAS", "SEKOLAH", "KURSUS"] },
  { group: "rent", words: ["KOST"] },
];

const keywordPatterns = keywords.flatMap(({ group, words }) =>
  words.map((word) => ({ group, pattern: new RegExp(`\\b${word.replaceAll(" ", "\\s+")}\\b`) })),
);

function matchingWords(name: string) {
  return new Set(
    (name.match(/[\p{L}\p{N}]+/gu) ?? []).filter(
      (word) => word.length >= 4 && !/\p{N}/u.test(word) && !stopWords.has(word),
    ),
  );
}

function keywordGroup(name: string) {
  let suggestion: GroupId | null = null;
  let first = Infinity;
  let ambiguous = false;
  for (const { group, pattern } of keywordPatterns) {
    const match = pattern.exec(name);
    if (!match) continue;
    if (suggestion && suggestion !== group) ambiguous = true;
    if (match.index < first) {
      suggestion = group;
      first = match.index;
    }
  }
  return { suggestion, ambiguous };
}

export type CategoryHints = {
  confirmed: ReadonlySet<string>;
  automatic: ReadonlyMap<string, GroupId>;
  // The model's unsure first choice. Offered to the Owner, never applied.
  suggested: ReadonlyMap<string, GroupId>;
};
export type GroupSuggestion = { name: string; group: GroupId };

// Build once for a single Owner's read. Each matching Payee votes once even if
// it shares multiple words with the candidate.
export function createGroupSuggester(payees: ReadonlyMap<string, GroupId>, hints?: CategoryHints) {
  const byWord = new Map<string, string[]>();
  for (const [name, group] of payees) {
    if (group === "own" || (hints && (!hints.confirmed.has(name) || group === "people"))) continue;
    for (const word of matchingWords(name)) {
      const matches = byWord.get(word);
      if (matches) matches.push(name);
      else byWord.set(word, [name]);
    }
  }

  return (name: string) => {
    if (payees.has(name)) return null;
    const voters = new Set<string>();
    for (const word of matchingWords(name)) {
      for (const other of byWord.get(word) ?? []) voters.add(other);
    }
    const votes = new Map<GroupId, number>();
    const independent = new Set<string>();
    for (const voter of voters) {
      const group = payees.get(voter)!;
      independent.add(voter);
      votes.set(group, (votes.get(group) ?? 0) + 1);
    }
    const [first, second] = [...votes].sort((a, b) => b[1] - a[1]);
    const winner = first && (!second || first[1] > second[1]) ? first[0] : null;
    const { suggestion, ambiguous } = keywordGroup(name);
    const group = winner ?? suggestion;

    // A lone shared word can be a place or surname. Keep weak matches for review.
    const consistent = !second && (!winner || !suggestion || winner === suggestion);
    const automatic = consistent && !ambiguous && (suggestion !== null || independent.size >= 2);
    const fallback = hints?.automatic.get(name);
    if (!automatic && fallback && fallback !== "own" && fallback !== "people")
      return { group: fallback, automatic: true };
    if (group !== null) return { group, automatic };
    const offered = hints?.suggested.get(name);
    return offered ? { group: offered, automatic: false } : null;
  };
}

export function suggestGroup(name: string, payees: ReadonlyMap<string, GroupId>) {
  if (payees.has(name)) return null;
  return createGroupSuggester(payees)(name)?.group ?? null;
}

export function resolveCategories(
  transactions: readonly { counterparty: string }[],
  payees: ReadonlyMap<string, GroupId>,
  hints?: CategoryHints,
) {
  const effective = new Map(payees);
  const suggestions = new Map<string, GroupId>();
  let suggest: ReturnType<typeof createGroupSuggester> | undefined;
  for (const name of new Set(transactions.map(({ counterparty }) => payeeKey(counterparty)))) {
    if (!name || payees.has(name)) continue;
    suggest ??= createGroupSuggester(payees, hints);
    const decision = suggest(name);
    if (!decision) continue;
    suggestions.set(name, decision.group);
    if (decision.automatic) effective.set(name, decision.group);
  }
  return { effective, suggestions };
}
