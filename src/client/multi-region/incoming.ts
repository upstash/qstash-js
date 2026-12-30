import type { QStashRegion } from "./utils";
import {
  getRegionFromEnvironment,
  normalizeRegionHeader,
  readReceiverEnvironmentVariables,
  withDevModeHint,
} from "./utils";
import { shouldUseDevelopmentMode, getDevelopmentCredentials, DEV_PREFIX } from "../../dev-server";
import { getSafeEnvironment } from "../utils";

type SigningKeys = {
  currentSigningKey?: string;
  nextSigningKey?: string;
};

type ReceiverCredentialConfig = {
  environment: Record<string, string | undefined>;
  regionFromHeader?: string;
  config?: SigningKeys;
  devMode?: boolean;
  allowBundledDefaults?: boolean;
};

type CredentialsWithRegion = Required<SigningKeys> & {
  region?: QStashRegion;
};

/** Runs a literal `process.env.X` read, returning undefined on runtimes without `process`. */
const readEnv = (read: () => string | undefined): string | undefined => {
  try {
    return read();
  } catch {
    return undefined;
  }
};

/**
 * Resolve signing keys for incoming request verification.
 * Handles all logic for inferring keys from config and environment variables.
 *
 * Priority order:
 * 1. Keys passed in config (currentSigningKey, nextSigningKey)
 * 2. Region-specific keys based on upstashRegion header (e.g., US_EAST_1_QSTASH_CURRENT_SIGNING_KEY)
 * 3. Default keys (QSTASH_CURRENT_SIGNING_KEY, QSTASH_NEXT_SIGNING_KEY)
 *
 * @param config - Optional signing keys from config
 * @param regionFromHeader - The UPSTASH_REGION header value from the request
 * @returns Resolved signing keys
 * @throws Error if no valid signing keys can be found
 */
export const getReceiverSigningKeys = ({
  environment,
  regionFromHeader,
  config,
  devMode,
  allowBundledDefaults = false,
}: ReceiverCredentialConfig): CredentialsWithRegion | undefined => {
  // 0. Dev mode takes highest priority
  if (shouldUseDevelopmentMode(devMode, environment)) {
    if (config?.currentSigningKey || config?.nextSigningKey) {
      console.warn(
        `${DEV_PREFIX} Dev mode is active. Ignoring signing keys from config. ` +
          "Set devMode: false to use your own keys."
      );
    }
    const developmentCreds = getDevelopmentCredentials(environment);
    return {
      currentSigningKey: developmentCreds.currentSigningKey,
      nextSigningKey: developmentCreds.nextSigningKey,
    };
  }

  // 1. Check for config overrides
  if (config?.currentSigningKey && config.nextSigningKey) {
    return {
      currentSigningKey: config.currentSigningKey,
      nextSigningKey: config.nextSigningKey,
    };
  }

  // 2. Check for region-specific credentials if QSTASH_REGION is set
  const regionEnvironment = getRegionFromEnvironment(environment);
  if (regionEnvironment) {
    const regionHeader = normalizeRegionHeader(regionFromHeader);

    if (regionHeader) {
      const regionCreds = readReceiverEnvironmentVariables(environment, regionHeader);

      if (regionCreds.QSTASH_CURRENT_SIGNING_KEY && regionCreds.QSTASH_NEXT_SIGNING_KEY) {
        return {
          currentSigningKey: regionCreds.QSTASH_CURRENT_SIGNING_KEY,
          nextSigningKey: regionCreds.QSTASH_NEXT_SIGNING_KEY,
          region: regionHeader,
        };
      } else {
        console.warn(
          `[Upstash QStash] Signing keys not found for region "${regionHeader}". Falling back to default signing keys.`
        );
      }
    } else {
      console.warn(
        `[Upstash QStash] Invalid UPSTASH_REGION header value: "${regionFromHeader}". Expected one of: EU-CENTRAL-1, US-EAST-1. Falling back to default signing keys.`
      );
    }
  }

  // 3. Use default credentials
  const defaultCreds = readReceiverEnvironmentVariables(environment);
  const currentSigningKey =
    defaultCreds.QSTASH_CURRENT_SIGNING_KEY ??
    (allowBundledDefaults ? readEnv(() => process.env.QSTASH_CURRENT_SIGNING_KEY) : undefined);
  const nextSigningKey =
    defaultCreds.QSTASH_NEXT_SIGNING_KEY ??
    (allowBundledDefaults ? readEnv(() => process.env.QSTASH_NEXT_SIGNING_KEY) : undefined);
  if (currentSigningKey && nextSigningKey) {
    return {
      currentSigningKey,
      nextSigningKey,
    };
  }
};

/**
 * Signing keys for the platform `verifySignature*` wrappers, checked when the
 * handler is built so a route without keys fails at startup.
 * Dev mode and multi-region keys are resolved per request by the Receiver.
 */
export const getVerifierSigningKeys = (
  config: (SigningKeys & { devMode?: boolean }) | undefined
): SigningKeys => {
  if (config?.currentSigningKey && config.nextSigningKey) {
    return {
      currentSigningKey: config.currentSigningKey,
      nextSigningKey: config.nextSigningKey,
    };
  }

  // Read dev mode and multi-region from the same runtime env object Receiver uses
  // (not literal `process.env.X` reads that bundlers can inline while runtime
  // `process` is absent), so getVerifierSigningKeys and Receiver never disagree.
  const runtimeEnvironment = getSafeEnvironment();
  if (shouldUseDevelopmentMode(config?.devMode, runtimeEnvironment)) {
    return {
      currentSigningKey: config?.currentSigningKey,
      nextSigningKey: config?.nextSigningKey,
    };
  }

  if (
    !config?.currentSigningKey &&
    !config?.nextSigningKey &&
    getRegionFromEnvironment(runtimeEnvironment)
  ) {
    return {};
  }

  // Literal `process.env.X` reads so keys inlined by bundlers still resolve.
  const currentSigningKey =
    config?.currentSigningKey ?? readEnv(() => process.env.QSTASH_CURRENT_SIGNING_KEY);
  const nextSigningKey =
    config?.nextSigningKey ?? readEnv(() => process.env.QSTASH_NEXT_SIGNING_KEY);

  if (!currentSigningKey && !nextSigningKey) {
    throw new Error(
      withDevModeHint(
        "currentSigningKey and nextSigningKey are required, either in the config or as env variables (QSTASH_CURRENT_SIGNING_KEY and QSTASH_NEXT_SIGNING_KEY)",
        { NODE_ENV: readEnv(() => process.env.NODE_ENV) }
      )
    );
  }

  return { currentSigningKey, nextSigningKey };
};
