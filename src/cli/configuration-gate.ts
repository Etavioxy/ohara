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
import { configuredTrustedClientOriginsOf } from "./host-settings.js";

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
  // A document-level value outside its declared range is a startup failure of the same kind as a parse
  // error: `docs/views/app-configuration.md` §Configuration file — "A value outside its declared range
  // is rejected rather than clamped." An enrolment that is not an origin enrols nothing, so a host that
  // started on it would refuse every client and never say why.
  const enrolment = configuredTrustedClientOriginsOf(document.value);
  if (enrolment !== undefined) {
    return { code: "configuration_invalid", message: `${document.path}: ${enrolment}` };
  }
}

/**
 * Why a named profile in this document cannot be launched, or `undefined` when it can.
 *
 * Separate from `startupConfigurationFailure` because the two questions are asked at different times: the
 * host starts before any launch has named a profile, and `docs/pi-integration.md` §Which profile a launch
 * resolves makes the name the launch's own input. A gate that judged a profile would have to pick one,
 * which is the document-level selection this contract removed.
 */
export async function profileLaunchFailure(
  documents: { value: { [key: string]: unknown }; path: string },
  profileId: string,
  environment: Record<string, string | undefined>,
): Promise<ConfigurationFailure | undefined> {
  const refusal = await profileRefusalOf(documents.value, profileId, environment);
  return refusal === undefined
    ? undefined
    : { code: "configuration_invalid", message: `${documents.path}: ${refusal}` };
}
