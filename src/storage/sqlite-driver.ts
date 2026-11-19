/**
 * The SQLite driver seam.
 *
 * The host runs under Node and the standalone binary runs under Bun, and the two
 * runtimes each provide a SQLite driver that the other lacks: `node:sqlite` is a
 * Node built-in and `bun:sqlite` is a Bun built-in. [build-and-distribution]
 * (../docs/build-and-distribution.md) states why neither is replaced by a native
 * addon: an addon has to be compiled on the machine that installs the package,
 * and it cannot be embedded in a compiled archive.
 *
 * This module is the only place a driver is named. Two properties of the drivers
 * do not agree and are settled here rather than in a caller:
 *
 * - `node:sqlite` takes `readOnly` and ignores an unknown `readonly`; `bun:sqlite`
 *   takes `readonly` and rejects the misspelling. A read-only handle that
 *   accepted a write would turn a backup export into a writer, so the open states
 *   the spelling its driver needs instead of relying on a default.
 * - `bun:sqlite` rejects an empty options object outright with `flags must include
 *   SQLITE_OPEN_READONLY or SQLITE_OPEN_READWRITE`, so an absent option is
 *   expressed by passing no object rather than an empty one.
 *
 * Neither driver offers `pragma` as a method, so the store reads a pragma through
 * a query and writes it through `exec`. Neither offers a transaction method that
 * both accept, so the store uses savepoints, which nest: an inner failure rolls
 * back only the inner work.
 */

import { createRequire } from "node:module";

/** What a write reports; both drivers agree on this shape. */
export interface DriverRunResult {
  changes: number;
  lastInsertRowid: number;
}

/** A prepared statement as the store uses it; both drivers agree on this shape. */
export interface DriverStatement {
  all(...parameters: unknown[]): unknown[];
  get(...parameters: unknown[]): unknown;
  run(...parameters: unknown[]): DriverRunResult;
}

/**
 * Normalizes the argument list a caller passes.
 *
 * `better-sqlite3` accepted a single array as the whole binding list, and callers
 * written against it pass `run(sql, [a, b])`. `bun:sqlite` reads that form as one
 * parameter and `node:sqlite` rejects it with `Unknown named parameter '0'`, so the
 * array is spread here rather than at every call site.
 */
function bind(parameters: unknown[]): unknown[] {
  return parameters.length === 1 && Array.isArray(parameters[0]) ? (parameters[0] as unknown[]) : parameters;
}

/**
 * Reports a statement that matched no row as `undefined`.
 *
 * `bun:sqlite` returns `null` and `node:sqlite` returns `undefined`, and every
 * caller compares against `undefined`. Reading `null` as a row is not a
 * difference in taste: a guard written as `row === undefined` passed under Bun,
 * and the property it then read threw. The drivers are therefore normalized to
 * the shape the callers were written for, once, here.
 */
function noMatch(value: unknown): unknown {
  return value === null ? undefined : value;
}

/** The connection as the store uses it. */
export interface DriverDatabase {
  exec(sql: string): void;
  prepare(sql: string): DriverStatement;
  close(): void;
}

export interface OpenOptions {
  readOnly?: boolean;
}

/**
 * `bun:sqlite` ships no type declarations, so this module declares the little
 * shape it uses. Narrow rather than complete on purpose: the store reaches the
 * driver only through the operations below, and a wider declaration would have
 * to track a runtime surface this project does not depend on.
 */
interface BunSqliteModule {
  Database: new (path: string, options?: { readonly?: boolean; create?: boolean }) => DriverDatabase;
}

interface NodeSqliteModule {
  Database: new (path: string, options?: { readOnly?: boolean }) => DriverDatabase;
}

const requireDriver = createRequire(import.meta.url);

function runningUnderBun(): boolean {
  return typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
}

/**
 * Opens a database with the driver this runtime provides.
 *
 * `createRequire` is used rather than a computed `import` so the module stays
 * synchronous: `ExecutionStore.openForReader` and `openReadOnly` return a store,
 * not a promise. A literal specifier is still visible to a bundler, which is
 * what lets the compiled archive carry the branch it needs.
 */
export function openDriver(path: string, options: OpenOptions = {}): DriverDatabase {
  const bun = runningUnderBun();
  const module = requireDriver(bun ? "bun:sqlite" : "node:sqlite");
  const database = bun
    ? options.readOnly === true
      // This driver rejects an empty options object, so an option the caller did not
      // ask for is passed as no object at all. `create` is not a read/write flag but
      // a permission to make a missing file: a caller that reaches this opener has
      // already made the data root, and the writable handle is the one that may
      // create the database file inside it.
      ? new (module as BunSqliteModule).Database(path, { readonly: true })
      : new (module as BunSqliteModule).Database(path, { create: true })
    : new (module as NodeSqliteModule).Database(path, options.readOnly === true ? { readOnly: true } : {});
  return wrap(database);
}

/** Applies the binding and no-match rules to every statement this connection produces. */
function wrap(database: DriverDatabase): DriverDatabase {
  return {
    exec: (sql) => database.exec(sql),
    close: () => database.close(),
    prepare: (sql) => {
      const statement = database.prepare(sql);
      return {
        all: (...parameters) => statement.all(...bind(parameters)),
        get: (...parameters) => noMatch(statement.get(...bind(parameters))),
        run: (...parameters) => statement.run(...bind(parameters)),
      };
    },
  };
}
