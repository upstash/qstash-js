import * as jose from "jose";
import { subtle as uncryptoSubtle } from "uncrypto";
import { getSafeEnvironment } from "./client/utils";
import { getReceiverSigningKeys, withDevModeHint } from "./client/multi-region";

/**
 * Computes the SHA-256 hash of the given string and returns it as an unpadded
 * base64url-encoded value, using the Web Crypto API.
 *
 * `subtle` comes from `uncrypto`, which picks the implementation through
 * package `exports` conditions: edge, worker, browser, Bun and Deno builds get
 * `globalThis.crypto.subtle`, while Node.js gets `node:crypto`'s
 * `webcrypto.subtle`. That keeps Node.js 16/18 working (they have no global
 * Web Crypto) without putting a `node:` specifier in edge bundles, which
 * Vercel's edge analyzer rejects.
 *
 * `uncrypto` must stay external to our build (it is, as a regular
 * dependency). Bundling it would resolve the conditions at our build time and
 * bake one variant into every output.
 *
 * This replaces `crypto-js`, which is no longer maintained.
 */
// `uncrypto` declares its export as `Crypto["subtle"]`, which resolves to an
// untyped value without the DOM lib. Pin it to the runtime's Web Crypto type.
const subtle = uncryptoSubtle as typeof globalThis.crypto.subtle;

async function sha256Base64url(body: string): Promise<string> {
  const digest = await subtle.digest("SHA-256", new TextEncoder().encode(body));
  return jose.base64url.encode(new Uint8Array(digest));
}

/**
 * Necessary to verify the signature of a request.
 *
 * @see node_modules/@upstash/qstash/docs/examples/receiver.mdx
 */
export type ReceiverConfig = {
  /**
   * The current signing key. Get it from `https://console.upstash.com/qstash
   *
   * If not provided, value will be inferred from environment variables based on QSTASH_REGION
   * and UPSTASH_REGION header.
   */
  currentSigningKey?: string;
  /**
   * The next signing key. Get it from `https://console.upstash.com/qstash
   *
   * If not provided, value will be inferred from environment variables based on QSTASH_REGION
   * and UPSTASH_REGION header.
   */
  nextSigningKey?: string;
  /**
   * Controls the local dev server signing keys.
   * - `true`: use dev server signing keys
   * - `false`: never use dev server signing keys (ignores QSTASH_DEV env var)
   * - `undefined`: check QSTASH_DEV env var
   *
   * When devMode is true, or devMode is undefined and QSTASH_DEV is "true" or "1", the configured
   * keys are ignored and the local dev server's public keys are accepted. Dev mode is always
   * off when NODE_ENV is "production"; if your deployment does not set NODE_ENV, pass
   * devMode: false there.
   *
   * @default undefined
   */
  devMode?: boolean;
};

/**
 * @see node_modules/@upstash/qstash/docs/examples/receiver.mdx
 */
export type VerifyRequest = {
  /**
   * The signature from the `upstash-signature` header.
   */
  signature: string;

  /**
   * The raw request body.
   */
  body: string;

  /**
   * URL of the endpoint where the request was sent to.
   *
   * url must equal the URL the message was published to, query string included (QStash drops
   * upstash-* query parameters). Do not pass request.url: behind a proxy, or when the server
   * binds 0.0.0.0, it differs from the published URL and verify throws "invalid subject". Build
   * it from your configured public origin plus the path. Leaving url undefined skips the check,
   * so a signature for any other endpoint of your account is accepted; url: "" throws. A
   * signature stays valid for 5 minutes and can be replayed in that window. To reject replays,
   * store each verified Upstash-Signature value for 5 minutes (plus clockTolerance) and refuse
   * repeats; the Upstash-Message-Id header is not signed, so use it only to skip retried
   * deliveries.
   */
  url?: string;

  /**
   * Number of seconds to tolerate when checking `nbf` and `exp` claims, to deal with small clock differences among different servers
   *
   * @default 0
   */
  clockTolerance?: number;

  /**
   * The region from the `upstash-region` header.
   *
   * Used to infer which signing keys to use for verification in multi-region setups.
   */
  upstashRegion?: string;
};

export class SignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SignatureError";
  }
}
/**
 * Receiver offers a simple way to verify the signature of a request.
 *
 * When devMode is true, or devMode is undefined and QSTASH_DEV is "true" or "1", the configured
 * keys are ignored and the local dev server's public keys are accepted. Dev mode is always
 * off when NODE_ENV is "production"; if your deployment does not set NODE_ENV, pass
 * devMode: false there.
 *
 * @see node_modules/@upstash/qstash/docs/examples/receiver.mdx
 */
export class Receiver {
  private readonly currentSigningKey?: string;
  private readonly nextSigningKey?: string;
  private readonly devMode?: boolean;

  constructor(config?: ReceiverConfig) {
    this.currentSigningKey = config?.currentSigningKey;
    this.nextSigningKey = config?.nextSigningKey;
    this.devMode = config?.devMode;
  }

  /**
   * Verify the signature of a request.
   *
   * Tries to verify the signature with the current signing key.
   * If that fails, maybe because you have rotated the keys recently, it will
   * try to verify the signature with the next signing key.
   *
   * If that fails, the signature is invalid and a `SignatureError` is thrown.
   *
   * Resolves to true or throws; it never returns false. Without signing keys it throws a plain
   * `Error`, not a `SignatureError`.
   *
   * url must equal the URL the message was published to, query string included (QStash drops
   * upstash-* query parameters). Do not pass request.url: behind a proxy, or when the server
   * binds 0.0.0.0, it differs from the published URL and verify throws "invalid subject". Build
   * it from your configured public origin plus the path. Leaving url undefined skips the check,
   * so a signature for any other endpoint of your account is accepted; url: "" throws. A
   * signature stays valid for 5 minutes and can be replayed in that window. To reject replays,
   * store each verified Upstash-Signature value for 5 minutes (plus clockTolerance) and refuse
   * repeats; the Upstash-Message-Id header is not signed, so use it only to skip retried
   * deliveries.
   *
   * @see node_modules/@upstash/qstash/docs/examples/receiver.mdx
   */
  public async verify(request: VerifyRequest): Promise<boolean> {
    const environment = getSafeEnvironment();
    // Resolve signing keys using multi-region logic
    const signingKeys = getReceiverSigningKeys({
      environment,
      regionFromHeader: request.upstashRegion,
      config: {
        currentSigningKey: this.currentSigningKey,
        nextSigningKey: this.nextSigningKey,
      },
      devMode: this.devMode,
      allowBundledDefaults: true,
    });

    if (!signingKeys) {
      throw new Error(
        withDevModeHint(
          "[Upstash QStash] No signing keys available for verification. Either pass currentSigningKey and nextSigningKey, or set QSTASH_CURRENT_SIGNING_KEY and QSTASH_NEXT_SIGNING_KEY env variables.",
          environment
        )
      );
    }

    let payload: jose.JWTPayload;
    try {
      payload = await this.verifyWithKey(signingKeys.currentSigningKey, request);
    } catch {
      payload = await this.verifyWithKey(signingKeys.nextSigningKey, request);
    }
    await this.verifyBodyAndUrl(payload, request);
    return true;
  }

  /**
   * Verify signature with a specific signing key
   */
  private async verifyWithKey(key: string, request: VerifyRequest): Promise<jose.JWTPayload> {
    const jwt = await jose
      .jwtVerify(request.signature, new TextEncoder().encode(key), {
        issuer: "Upstash",
        clockTolerance: request.clockTolerance,
      })
      .catch((error: unknown) => {
        throw new SignatureError((error as Error).message);
      });

    return jwt.payload;
  }

  private async verifyBodyAndUrl(payload: jose.JWTPayload, request: VerifyRequest) {
    const p = payload as {
      iss: string;
      sub: string;
      exp: number;
      nbf: number;
      iat: number;
      jti: string;
      body: string;
    };

    if (request.url !== undefined && (request.url === "" || p.sub !== request.url)) {
      throw new SignatureError(`invalid subject: ${p.sub}, want: ${request.url}`);
    }

    if (typeof p.body !== "string") {
      throw new SignatureError("invalid body claim: expected string");
    }

    const bodyHash = await sha256Base64url(request.body);

    const padding = new RegExp(/=+$/);

    if (p.body.replace(padding, "") !== bodyHash.replace(padding, "")) {
      throw new SignatureError(`body hash does not match, want: ${p.body}, got: ${bodyHash}`);
    }
  }
}
