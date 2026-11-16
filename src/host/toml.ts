/**
 * The TOML subset the configuration file uses, with positions on every error.
 *
 * `docs/views/app-configuration.md` §Raw file editing: "A parse error is reported
 * with its position and the file is not saved until it parses." And §Configuration
 * file: "Unknown keys are rejected with the key named, not ignored."
 *
 * This is a parser for the document O'Hara writes, not a general TOML
 * implementation: tables, dotted keys, strings, integers, floats, booleans, inline
 * tables and arrays. A construct outside that subset is reported as unsupported at
 * its position rather than accepted and kept as text — the file is the authority for
 * settings, so a value nothing understands must not look like a value that was read.
 */

export interface TomlError {
  line: number;
  column: number;
  message: string;
}

export type TomlValue =
  | string
  | number
  | boolean
  | TomlValue[]
  | { [key: string]: TomlValue };

export interface TomlDocument {
  value: { [key: string]: TomlValue };
  errors: TomlError[];
}

class ParseFailure extends Error {
  readonly line: number;
  readonly column: number;

  constructor(message: string, line: number, column: number) {
    super(message);
    this.line = line;
    this.column = column;
  }
}

/** One key/value line, with the table it belongs to. */
interface Assignment {
  path: string[];
  value: TomlValue;
  line: number;
  column: number;
}

const INTEGER = /^[+-]?\d[\d_]*$/;
const FLOAT = /^[+-]?(?:\d[\d_]*)?\.\d[\d_]*(?:[eE][+-]?\d+)?$/;

export function parseToml(text: string): TomlDocument {
  const errors: TomlError[] = [];
  const root: { [key: string]: TomlValue } = {};
  const assignments: Assignment[] = [];
  let table: string[] = [];

  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const raw = lines[index]!;
    const line = stripComment(raw).trim();
    if (line.length === 0) continue;
    const column = raw.search(/\S/) + 1;

    try {
      if (line.startsWith("[")) {
        if (line.startsWith("[[")) {
          throw new ParseFailure("array-of-tables is not supported", lineNumber, column);
        }
        if (!line.endsWith("]")) throw new ParseFailure("unterminated table header", lineNumber, column);
        const name = line.slice(1, -1).trim();
        table = parseKeyPath(name, lineNumber, column);
        // A table header states a section; repeating one is a mistake in a document
        // this size, and accepting it would make "the last one wins" the rule.
        if (lookup(root, table) !== undefined) {
          throw new ParseFailure(`table ${table.join(".")} is already declared`, lineNumber, column);
        }
        define(root, table, {}, lineNumber, column);
        continue;
      }

      const equals = line.indexOf("=");
      if (equals === -1) throw new ParseFailure("expected key = value", lineNumber, column);
      const keyText = line.slice(0, equals).trim();
      const valueText = line.slice(equals + 1).trim();
      if (keyText.length === 0) throw new ParseFailure("expected a key before =", lineNumber, column);
      if (valueText.length === 0) throw new ParseFailure("expected a value after =", lineNumber, column);

      const key = parseKeyPath(keyText, lineNumber, column);
      const value = parseValue(valueText, lineNumber, column + equals + 1);
      assignments.push({ path: [...table, ...key], value, line: lineNumber, column });
    } catch (error) {
      if (!(error instanceof ParseFailure)) throw error;
      errors.push({ line: error.line, column: error.column, message: error.message });
    }
  }

  // Assigned after the whole file is read, so a table declared below an assignment
  // still receives it: `[profiles.default]` may come before or after the key that
  // names it, and the order in the file is not the order of the document.
  for (const assignment of assignments) {
    try {
      if (lookup(root, assignment.path) !== undefined) {
        throw new ParseFailure(`${assignment.path.join(".")} is already defined`, assignment.line, assignment.column);
      }
      define(root, assignment.path, assignment.value, assignment.line, assignment.column);
    } catch (error) {
      if (!(error instanceof ParseFailure)) throw error;
      errors.push({ line: error.line, column: error.column, message: error.message });
    }
  }

  return { value: root, errors };
}

/** Removes a trailing `#` comment, honouring `#` inside a quoted string. */
function stripComment(line: string): string {
  let quote: '"' | "'" | undefined;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index]!;
    if (quote !== undefined) {
      if (character === "\\" && quote === '"') index += 1;
      else if (character === quote) quote = undefined;
      continue;
    }
    if (character === '"' || character === "'") quote = character;
    else if (character === "#") return line.slice(0, index);
  }
  return line;
}

function parseKeyPath(text: string, line: number, column: number): string[] {
  const parts: string[] = [];
  for (const piece of text.split(".")) {
    const part = piece.trim();
    if (part.length === 0) throw new ParseFailure("empty key", line, column);
    if (part.startsWith('"') && part.endsWith('"') && part.length >= 2) {
      parts.push(unescape(part.slice(1, -1), line, column));
    } else if (part.startsWith('"') || part.endsWith('"')) {
      throw new ParseFailure("unterminated quoted key", line, column);
    } else {
      if (!/^[A-Za-z0-9_-]+$/.test(part)) {
        throw new ParseFailure(`key ${part} is not a bare key`, line, column);
      }
      parts.push(part);
    }
  }
  return parts;
}

function parseValue(text: string, line: number, column: number): TomlValue {
  const value = text.trim();
  if (value.startsWith('"') || value.startsWith("'")) {
    return parseString(value, line, column);
  }
  if (value === "true") return true;
  if (value === "false") return false;
  if (value.startsWith("{")) return parseInlineTable(value, line, column);
  if (value.startsWith("[")) return parseArray(value, line, column);
  if (INTEGER.test(value)) return Number(value.replaceAll("_", ""));
  if (FLOAT.test(value)) return Number(value.replaceAll("_", ""));
  throw new ParseFailure(`value ${value} is not a string, number, boolean, table or array`, line, column);
}

function parseString(text: string, line: number, column: number): string {
  const quote = text[0]!;
  if (text.length < 2 || !text.endsWith(quote)) {
    throw new ParseFailure("unterminated string", line, column);
  }
  if (text.startsWith('"""') || text.startsWith("'''")) {
    throw new ParseFailure("multi-line strings are not supported", line, column);
  }
  const body = text.slice(1, -1);
  if (quote === "'") return body;
  const failure = checkEscapes(body);
  if (failure !== undefined) throw new ParseFailure(failure, line, column);
  return unescape(body, line, column);
}

/** Reports an escape this parser cannot honour, rather than passing it through. */
function checkEscapes(body: string): string | undefined {
  for (let index = 0; index < body.length; index += 1) {
    if (body[index] !== "\\") continue;
    const next = body[index + 1];
    if (next === undefined) return "trailing backslash in string";
    if (!'"\\bfnrtu'.includes(next)) return `unknown escape \\${next}`;
    index += 1;
  }
  return undefined;
}

function unescape(body: string, line: number, column: number): string {
  let result = "";
  for (let index = 0; index < body.length; index += 1) {
    const character = body[index]!;
    if (character !== "\\") {
      result += character;
      continue;
    }
    const next = body[index + 1];
    index += 1;
    switch (next) {
      case "n": result += "\n"; break;
      case "t": result += "\t"; break;
      case "r": result += "\r"; break;
      case "b": result += "\b"; break;
      case "f": result += "\f"; break;
      case '"': result += '"'; break;
      case "\\": result += "\\"; break;
      case "u": {
        const hex = body.slice(index + 1, index + 5);
        if (!/^[0-9A-Fa-f]{4}$/.test(hex)) {
          throw new ParseFailure("\\u needs four hex digits", line, column);
        }
        result += String.fromCharCode(Number.parseInt(hex, 16));
        index += 4;
        break;
      }
      default:
        throw new ParseFailure(`unknown escape \\${next ?? ""}`, line, column);
    }
  }
  return result;
}

function splitTopLevel(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | undefined;
  let start = 0;
  for (let index = 0; index < body.length; index += 1) {
    const character = body[index]!;
    if (quote !== undefined) {
      if (character === "\\" && quote === '"') index += 1;
      else if (character === quote) quote = undefined;
      continue;
    }
    if (character === '"' || character === "'") quote = character;
    else if (character === "{" || character === "[") depth += 1;
    else if (character === "}" || character === "]") depth -= 1;
    else if (character === "," && depth === 0) {
      parts.push(body.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(body.slice(start));
  return parts.map((part) => part.trim()).filter((part) => part.length > 0);
}

function parseArray(text: string, line: number, column: number): TomlValue[] {
  if (!text.endsWith("]")) throw new ParseFailure("unterminated array", line, column);
  return splitTopLevel(text.slice(1, -1)).map((part) => parseValue(part, line, column));
}

function parseInlineTable(text: string, line: number, column: number): { [key: string]: TomlValue } {
  if (!text.endsWith("}")) throw new ParseFailure("unterminated inline table", line, column);
  const table: { [key: string]: TomlValue } = {};
  for (const entry of splitTopLevel(text.slice(1, -1))) {
    const equals = entry.indexOf("=");
    if (equals === -1) throw new ParseFailure("expected key = value in inline table", line, column);
    const key = parseKeyPath(entry.slice(0, equals).trim(), line, column);
    const value = parseValue(entry.slice(equals + 1).trim(), line, column);
    if (lookup(table, key) !== undefined) {
      throw new ParseFailure(`${key.join(".")} is already defined`, line, column);
    }
    define(table, key, value, line, column);
  }
  return table;
}

function lookup(root: { [key: string]: TomlValue }, path: readonly string[]): TomlValue | undefined {
  let current: TomlValue = root;
  for (const key of path) {
    if (typeof current !== "object" || current === null || Array.isArray(current)) return undefined;
    current = current[key]!;
    if (current === undefined) return undefined;
  }
  return current;
}

function define(
  root: { [key: string]: TomlValue },
  path: readonly string[],
  value: TomlValue,
  line: number,
  column: number,
): void {
  let current = root;
  for (const key of path.slice(0, -1)) {
    const next = current[key];
    if (next === undefined) {
      const created: { [key: string]: TomlValue } = {};
      current[key] = created;
      current = created;
      continue;
    }
    if (typeof next !== "object" || next === null || Array.isArray(next)) {
      throw new ParseFailure(`${key} is not a table`, line, column);
    }
    current = next as { [key: string]: TomlValue };
  }
  current[path[path.length - 1]!] = value;
}
