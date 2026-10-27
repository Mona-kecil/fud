import type { GroupId } from "./groups";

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

export function suggestGroup(name: string, payees: ReadonlyMap<string, GroupId>): GroupId | null {
  if (payees.has(name)) return null;
  const words = matchingWords(name);
  const votes = new Map<GroupId, number>();
  for (const [other, group] of payees) {
    if (group === "own" || ![...matchingWords(other)].some((word) => words.has(word))) continue;
    votes.set(group, (votes.get(group) ?? 0) + 1);
  }
  const ranked = [...votes].sort((a, b) => b[1] - a[1]);
  if (ranked.length > 0 && (ranked.length === 1 || ranked[0][1] > ranked[1][1]))
    return ranked[0][0];

  let suggestion: GroupId | null = null;
  let first = Infinity;
  for (const { group, pattern } of keywordPatterns) {
    const match = pattern.exec(name);
    if (match && match.index < first) {
      suggestion = group;
      first = match.index;
    }
  }
  return suggestion;
}
