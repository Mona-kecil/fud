const accountHoldersInFixtures = ["ALEX EXAMPLE", "NARA CONTOH", "Nora Vale", "JAMIE SAMPLE"];
const excludedBecauseV1Beneficiary = ["JAMIE SAMPLE"];

export const OWNERS = accountHoldersInFixtures.filter((name) => !excludedBecauseV1Beneficiary.includes(name));
