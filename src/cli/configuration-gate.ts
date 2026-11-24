/**
 * Whether the host may start on the configuration document it finds.
 *
 * `docs/views/app-configuration.md` §Configuration file gives two startup failures and they are the
 * same failure to the reader: a document this host cannot use. "a file that fails to parse is reported
 * rather than replaced with defaults" — serving defaults silently is the same silent substitution as
 * clamping — and a model name the catalog does not serve "is an explicit startup failure".
 * `docs/pi-integration.md` §Model profile resolution adds that "Nothing exempts a default".
 *
 * The document is read once here. Reading it again to judge the profile would let the two checks see
 * different files if the user is editing while the host starts, and the second check would discard the
 * parse result the first one established.
 */

import { ConfigurationFileService } from "../host/configuration-service.js";
import { profileRefusalOf } from "./configured-profile.js";

export interface ConfigurationFailure {
  code: "configuration_invalid";
  /** Names the file and what to change, so the reader does not have to find it. */
  message: string;
}

/**
 * The reason this host must not start, or `undefined` when it may.
 *
 * Both branches report `configuration_invalid`: a host that started on either would serve a data root
 * whose first Run fails somewhere else, and the point of reporting at startup is that the message can
 * name the file.
 *
 * The environment is a parameter rather than `process.env` because the profile is judged against the
 * provider declarations in it, and a check of this must be able to state them without mutating the
 * process it runs in.
 */
export async function startupConfigurationFailure(
  dataRoot: string,
  environment: Record<string, string | undefined>,
): Promise<ConfigurationFailure | undefined> {
  const document = new ConfigurationFileService(dataRoot).read();
  // A document this host cannot read is not an empty document. Serving compiled defaults over one the
  // user wrote is the silent substitution `docs/views/app-configuration.md` §Configuration file forbids
  // — "a file that fails to parse is reported rather than replaced with defaults" is the same rule with
  // one more way to fail.
  if (document.unreadable !== undefined) {
    return {
      code: "configuration_invalid",
      message: `${document.path}: ${document.unreadable}`,
    };
  }
  const firstParseError = document.parseErrors[0];
  if (firstParseError !== undefined) {
    return {
      code: "configuration_invalid",
      message: `${document.path}:${firstParseError.line}:${firstParseError.column}: ${firstParseError.message}`,
    };
  }
  // The second startup failure, and only that one. Every other profile fault belongs to the launch
  // lane, where the contract puts it and where the sentence can name what actually failed: a section
  // that is not a profile, and a provider declaration that does not read, are both that kind.
  const refusal = await profileRefusalOf(document.value, environment);
  return refusal === undefined
    ? undefined
    : { code: "configuration_invalid", message: `${document.path}: ${refusal}` };
}
