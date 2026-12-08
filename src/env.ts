import type { EnvironmentDetails } from "./schema";

export interface EnvironmentOptions {
  env?: string;
  envKeys?: string[];
  environmentDetails?: Record<string, string>;
  redactPattern?: RegExp;
}

/** Copied when set. 1.x copied these automatically, so they stay the default. */
export const DEFAULT_ENV_KEYS = [
  "BASE_URL", "ORG_ID", "ORG_NAME", "APP_ID", "ORG_ID_PROFILE_APP",
  "LOCALIZATION_INPUT_DATE_FORMAT", "LOCALIZATION_TIME_FORMAT",
];

export function collectEnvironment(options: EnvironmentOptions, source: NodeJS.ProcessEnv = process.env): EnvironmentDetails {
  const details: EnvironmentDetails = { ENV: options.env || source.TEST_ENV || source.ENV || "dev" };
  for (const key of options.envKeys ?? DEFAULT_ENV_KEYS) {
    if (source[key] !== undefined) details[key] = source[key];
  }
  Object.assign(details, options.environmentDetails);
  const pattern = options.redactPattern ?? /SECRET|TOKEN|PASSWORD|PASSWD|KEY|CREDENTIAL|COOKIE/i;
  for (const [key, value] of Object.entries(details)) {
    pattern.lastIndex = 0;
    if (pattern.test(key) || /^(?:MONGO(?:DB)?_(?:URI|URL)|DATABASE_URL)$/i.test(key) ||
        /^mongodb(?:\+srv)?:\/\//i.test(value ?? "")) details[key] = "***";
  }
  return details;
}
