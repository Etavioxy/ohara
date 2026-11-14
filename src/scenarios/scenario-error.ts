/**
 * The error a scenario module raises for a rejected command.
 *
 * The development surface maps a rejection to an HTTP status by its code, so a
 * module that throws a bare `Error` loses that code and the surface reports an
 * internal failure for what is a rejected command. Every scenario module raises
 * this type instead, and the code is the contract the surface reads.
 */
export class ScenarioError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "ScenarioError";
    this.code = code;
  }
}
