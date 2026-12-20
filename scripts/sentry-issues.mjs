// Picks new Sentry errors for the auto-fix job and writes only what a fix needs:
// title, location and in-app stack frames. The Claude step never sees the Sentry token.
import { execFileSync } from "node:child_process";
import fs from "node:fs";

const { SENTRY_AUTH_TOKEN, SENTRY_ORG, SENTRY_PROJECT, GITHUB_OUTPUT } = process.env;
const host = process.env.SENTRY_HOST || "https://sentry.io";
const limit = Number(process.env.AUTOFIX_LIMIT ?? 1);
const out = process.argv[2];
if (!out) throw new Error("Usage: node scripts/sentry-issues.mjs <output.json>");

function finish(issues) {
  fs.writeFileSync(out, JSON.stringify(issues, null, 2));
  if (GITHUB_OUTPUT) fs.appendFileSync(GITHUB_OUTPUT, `count=${issues.length}\n`);
  console.log(`${issues.length} issue(s) to fix`);
}

if (!SENTRY_AUTH_TOKEN || !SENTRY_ORG || !SENTRY_PROJECT) {
  console.log("Sentry is not configured.");
  finish([]);
  process.exit(0);
}

async function sentry(path) {
  const response = await fetch(`${host}/api/0/${path}`, {
    headers: { Authorization: `Bearer ${SENTRY_AUTH_TOKEN}` },
  });
  if (!response.ok) throw new Error(`Sentry ${response.status} for ${path.split("?")[0]}`);
  return response.json();
}

// A fix branch, a skip branch, or a PR (open or closed) means Claude already tried this issue.
// Delete autofix/skipped/sentry-<id> on GitHub to let it try again.
function attempted(id) {
  const branches = execFileSync(
    "git",
    ["ls-remote", "--heads", "origin", `autofix/sentry-${id}`, `autofix/skipped/sentry-${id}`],
    { encoding: "utf8" },
  );
  if (branches.trim()) return true;
  const prs = execFileSync(
    "gh",
    ["pr", "list", "--state", "all", "--head", `autofix/sentry-${id}`, "--json", "number"],
    { encoding: "utf8" },
  );
  return JSON.parse(prs).length > 0;
}

const query = encodeURIComponent("is:unresolved level:error firstSeen:-7d");
const issues = await sentry(
  `projects/${SENTRY_ORG}/${SENTRY_PROJECT}/issues/?query=${query}&sort=freq&limit=25`,
);

const picked = [];
for (const issue of issues) {
  if (picked.length >= limit) break;
  // Parse failures need a sample email from the Owner; a fix from the report alone would guess.
  if (issue.title.startsWith("parse_failed") || attempted(issue.id)) continue;
  const event = await sentry(`organizations/${SENTRY_ORG}/issues/${issue.id}/events/latest/`);
  const exceptions = event.entries
    .filter((entry) => entry.type === "exception")
    .flatMap((entry) => entry.data.values ?? [])
    .map((value) => ({
      type: value.type,
      value: value.value,
      frames: (value.stacktrace?.frames ?? [])
        .filter((frame) => frame.inApp)
        .map((frame) => ({
          file: frame.filename,
          function: frame.function,
          line: frame.lineNo,
          column: frame.colNo,
        })),
    }));
  picked.push({
    id: issue.id,
    shortId: issue.shortId,
    title: issue.title,
    culprit: issue.culprit,
    count: Number(issue.count),
    users: issue.userCount,
    firstSeen: issue.firstSeen,
    permalink: issue.permalink,
    environment: event.tags?.find((tag) => tag.key === "environment")?.value ?? null,
    // The deployed commit when the error last happened. `git show <release>` names the code.
    release:
      event.release?.version ?? event.tags?.find((tag) => tag.key === "release")?.value ?? null,
    exceptions,
  });
}

finish(picked);
