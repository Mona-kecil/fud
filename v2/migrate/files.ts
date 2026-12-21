// Files that hold the Owner's record: outside every git repository, readable by one user.
import { closeSync, existsSync, fchmodSync, openSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { MigrationError } from "./errors.ts";

/** The real path of `path`, or a refusal when a git work tree holds it. */
export function privatePath(path: string): string {
  const directory = realpathSync(dirname(resolve(path)));
  const full = join(directory, basename(path));
  // A link at the path could point back into a repository.
  const target = existsSync(full) ? realpathSync(full) : full;
  for (let at = dirname(target); ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) throw new MigrationError("path.insideGit", path);
    if (at === dirname(at)) return target;
  }
}

/** `wx` refuses an existing file. `w` replaces a report of ours. */
export function writePrivate(path: string, text: string, flag: "wx" | "w" = "w") {
  const file = openSync(path, flag, 0o600);
  try {
    // The mode above applies only to a new file.
    fchmodSync(file, 0o600);
    writeFileSync(file, text);
  } finally {
    closeSync(file);
  }
}
