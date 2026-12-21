export const SEED = 20261221;
export type Half = "tune" | "test";

export function family(name: string): string {
  if (name.startsWith("apple-")) return "apple";
  const grab = /^grab-(ride|tip|food)/.exec(name);
  if (grab) return `grab-${grab[1]}`;
  return name.replace(/^bca-(?:en|id)-/, "bca-").replace(/-\d+$/, "");
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function dealAlternatingAcrossFamilies(families: readonly (readonly string[])[]): Map<string, Half> {
  const halves = new Map<string, Half>();
  let dealt = 0;
  for (const members of families) {
    for (const member of members) halves.set(member, dealt++ % 2 === 0 ? "tune" : "test");
  }
  return halves;
}

export function splitFixtures(names: readonly string[]): Map<string, Half> {
  const random = mulberry32(SEED);
  const families = new Map<string, string[]>();
  for (const name of [...names].sort()) {
    const key = family(name);
    families.set(key, [...(families.get(key) ?? []), name]);
  }
  const shuffled = [...families.keys()].sort().map((key) => {
    const members = families.get(key)!;
    for (let i = members.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [members[i], members[j]] = [members[j], members[i]];
    }
    return members;
  });
  return dealAlternatingAcrossFamilies(shuffled);
}
