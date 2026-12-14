export type Failure = { error: string };

// expr := term (('+'|'-') term)* ; term := unary (('*'|'/'|'%') unary)* ; unary := '-' unary | power ;
// power := atom ('^' unary)? ; atom := number | '(' expr ')' | name '(' expr (',' expr)* ')'
const functions: Record<string, (...args: number[]) => number> = {
  round: (x, digits = 0) => {
    const scale = 10 ** Math.trunc(digits);
    return Math.round(x * scale) / scale;
  },
  floor: Math.floor,
  ceil: Math.ceil,
  abs: Math.abs,
  sqrt: Math.sqrt,
  min: (...a) => Math.min(...a),
  max: (...a) => Math.max(...a),
  sum: (...a) => a.reduce((total, x) => total + x, 0),
  avg: (...a) => a.reduce((total, x) => total + x, 0) / a.length,
  median: (...a) => {
    const sorted = [...a].sort((x, y) => x - y);
    return (
      (sorted[Math.floor(sorted.length / 2)] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2
    );
  },
};

// A daily series over a quarter is about 90 numbers. 3000 characters holds 200 eight-digit
// rupiah values (the query limit) with commas. A long list fails on length, not on shape,
// so the cap rose instead of adding an array literal.
export const calcLimit = 3000;
export const calcFunctions = Object.keys(functions);

class Reject extends Error {}
const reject = (message: string): never => {
  throw new Reject(message);
};

export function calc(expr: unknown): { result: number } | Failure {
  if (typeof expr !== "string" || expr.length === 0 || expr.length > calcLimit)
    return { error: `expr must be a string of 1 to ${calcLimit} characters.` };
  const s = expr.replace(/\s+/g, "");
  let i = 0;
  const number = (): number => {
    const match = /^(\d+(\.\d+)?)/.exec(s.slice(i));
    if (!match)
      return reject(
        `Unexpected "${s[i] ?? "end"}" at position ${i}. Use plain numbers without thousand separators or Rp.`,
      );
    i += match[0].length;
    return Number(match[0]);
  };
  const atom = (): number => {
    if (s[i] === "(") {
      i++;
      const value = add();
      if (s[i++] !== ")") reject("Missing ).");
      return value;
    }
    const name = /^[a-z_]+/.exec(s.slice(i));
    if (name) {
      const fn = functions[name[0]];
      if (!fn || !Object.hasOwn(functions, name[0]))
        return reject(`Unknown function "${name[0]}". Allowed: ${calcFunctions.join(", ")}.`);
      i += name[0].length;
      if (s[i++] !== "(") reject("Function needs (.");
      const args = [add()];
      while (s[i] === ",") {
        i++;
        args.push(add());
      }
      if (s[i++] !== ")") reject("Missing ).");
      return fn(...args);
    }
    return number();
  };
  const unary = (): number =>
    s[i] === "-" ? (i++, -unary()) : s[i] === "+" ? (i++, unary()) : power();
  const power = (): number => {
    const base = atom();
    if (s[i] === "^") {
      i++;
      return base ** unary();
    }
    return base;
  };
  const multiply = (): number => {
    let value = unary();
    while (s[i] === "*" || s[i] === "/" || s[i] === "%") {
      const op = s[i++];
      const right = unary();
      if (op === "*") value *= right;
      else if (right === 0) reject("Division by zero.");
      else value = op === "/" ? value / right : value % right;
    }
    return value;
  };
  const add = (): number => {
    let value = multiply();
    while (s[i] === "+" || s[i] === "-")
      value = s[i++] === "+" ? value + multiply() : value - multiply();
    return value;
  };
  try {
    const value = add();
    if (i < s.length) reject(`Unexpected "${s[i]}" at position ${i}.`);
    if (!Number.isFinite(value)) return { error: "Result is not a finite number." };
    return { result: Math.round(value * 1e6) / 1e6 };
  } catch (error) {
    // A stack overflow from deep nesting is also a failed parse.
    return { error: error instanceof Reject ? error.message : "Could not evaluate." };
  }
}
