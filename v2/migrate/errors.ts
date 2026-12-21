/**
 * A V1 value the migration will not guess about. `rule` is safe to print. `row` and `detail`
 * can quote the Owner's data, so they go to the report file only.
 */
export class MigrationError extends Error {
  readonly rule: string;
  readonly row: string;
  readonly detail: string;

  constructor(rule: string, row: string, detail = "") {
    super(`${rule} at ${row}${detail && `: ${detail}`}`);
    this.name = "MigrationError";
    this.rule = rule;
    this.row = row;
    this.detail = detail;
  }
}
