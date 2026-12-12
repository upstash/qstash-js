import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createApp, toWebHandler } from "h3";
import type { NextApiRequest, NextApiResponse } from "next";
import type { NextFetchEvent, NextRequest } from "next/server";
import { SignJWT } from "jose";
import { createHash } from "node:crypto";
import path from "node:path";
import { Readable } from "node:stream";
import type { RequestEvent } from "@sveltejs/kit";
import type { APIEvent } from "@solidjs/start/server";
import {
  verifySignatureAppRouter,
  verifySignatureEdge,
  verifySignature,
} from "../platforms/nextjs";
import { verifySignatureH3 } from "../platforms/h3";
import { verifySignatureSvelte } from "../platforms/svelte";
import { verifySignatureSolidjs } from "../platforms/solidjs";
import { getReceiverSigningKeys, getVerifierSigningKeys } from "./client/multi-region";
import { DEV_CREDENTIALS } from "./dev-server/constants";
import { Receiver, SignatureError } from "./receiver";

const HTTP_OK = 200;
const MS_PER_SECOND = 1000;
const SIGNATURE_TTL_SECONDS = 300;

const signRequest = async ({ url, body, key }: { url: string; body: string; key: string }) => {
  const now = Math.floor(Date.now() / MS_PER_SECOND);
  return await new SignJWT({
    iss: "Upstash",
    sub: url,
    exp: now + SIGNATURE_TTL_SECONDS,
    nbf: now,
    iat: now,
    jti: "jwt_test",
    body: createHash("sha256").update(body).digest("base64url"),
  })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .sign(new Uint8Array(Buffer.from(key, "utf8")));
};

const handler = () => Promise.resolve(new Response("ok"));
type Config = { devMode?: boolean; currentSigningKey?: string; nextSigningKey?: string };
const platforms = [
  ["Next.js App Router", (config?: Config) => verifySignatureAppRouter(handler, config)],
  ["Next.js Edge", (config?: Config) => verifySignatureEdge(handler, config)],
  ["Next.js Pages", (config?: Config) => verifySignature(handler, config)],
  ["H3", (config?: Config) => verifySignatureH3(handler, config)],
  ["Svelte", (config?: Config) => verifySignatureSvelte(handler, config)],
  ["Solid", (config?: Config) => verifySignatureSolidjs(handler, config)],
] as const;

const invokePlatform = [
  [
    "Next.js App Router",
    async (request: Request, config?: Config) => {
      let called = false;
      const wrapped = verifySignatureAppRouter(() => {
        called = true;
        return new Response("ok", { status: HTTP_OK });
      }, config);
      await wrapped(request);
      return called;
    },
  ],
  [
    "Next.js Edge",
    async (request: Request, config?: Config) => {
      let called = false;
      const wrapped = verifySignatureEdge(() => {
        called = true;
        return new Response("ok", { status: HTTP_OK });
      }, config);
      await wrapped(request as NextRequest, {} as NextFetchEvent);
      return called;
    },
  ],
  [
    "Next.js Pages",
    async (request: Request, config?: Config) => {
      let called = false;
      const wrapped = verifySignature((_request, response) => {
        called = true;
        response.status(HTTP_OK);
        response.send("ok");
        response.end();
      }, config);
      const body = await request.text();
      const nodeRequest = Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {
        headers: Object.fromEntries(request.headers.entries()),
      }) as unknown as NextApiRequest;
      const nodeResponse = {
        status: () => nodeResponse,
        send: () => nodeResponse,
        end: () => nodeResponse,
      } as unknown as NextApiResponse;
      await wrapped(nodeRequest, nodeResponse);
      return called;
    },
  ],
  [
    "H3",
    async (request: Request, config?: Config) => {
      let called = false;
      const errors: unknown[] = [];
      const app = createApp({ onError: (error) => errors.push(error.cause) });
      app.use(
        verifySignatureH3(() => {
          called = true;
          return Promise.resolve("ok");
        }, config)
      );
      const handle = toWebHandler(app);
      const response = await handle(request);
      if (errors.length > 0) {
        throw errors[0];
      }
      expect(response.status).toBe(HTTP_OK);
      return called;
    },
  ],
  [
    "Svelte",
    async (request: Request, config?: Config) => {
      let called = false;
      const wrapped = verifySignatureSvelte(() => {
        called = true;
        return new Response("ok", { status: HTTP_OK });
      }, config);
      await wrapped({ request } as RequestEvent);
      return called;
    },
  ],
  [
    "Solid",
    async (request: Request, config?: Config) => {
      let called = false;
      const wrapped = verifySignatureSolidjs(() => {
        called = true;
        return Promise.resolve(new Response("ok", { status: HTTP_OK }));
      }, config);
      await wrapped({ request } as APIEvent);
      return called;
    },
  ],
] as const;

const MANAGED_KEYS = [
  "QSTASH_DEV",
  "QSTASH_REGION",
  "QSTASH_CURRENT_SIGNING_KEY",
  "QSTASH_NEXT_SIGNING_KEY",
  "US_EAST_1_QSTASH_CURRENT_SIGNING_KEY",
  "US_EAST_1_QSTASH_NEXT_SIGNING_KEY",
  "EU_CENTRAL_1_QSTASH_CURRENT_SIGNING_KEY",
  "EU_CENTRAL_1_QSTASH_NEXT_SIGNING_KEY",
];

const useManagedEnvironment = () => {
  const environment = process.env as Record<string, string | undefined>;
  let original: Record<string, string | undefined>;

  beforeEach(() => {
    original = Object.fromEntries(MANAGED_KEYS.map((key) => [key, environment[key]]));
    for (const key of MANAGED_KEYS) Reflect.deleteProperty(environment, key);
  });

  afterEach(() => {
    for (const key of MANAGED_KEYS) {
      if (original[key] === undefined) Reflect.deleteProperty(environment, key);
      else environment[key] = original[key];
    }
  });

  return environment;
};

describe.each(platforms)("%s signing keys", (_name, createHandler) => {
  const environment = useManagedEnvironment();

  test("throws when signing keys are missing", () => {
    expect(() => createHandler()).toThrow(/currentSigningKey and nextSigningKey are required/);
  });

  test("accepts dev mode without signing keys", () => {
    expect(() => createHandler({ devMode: true })).not.toThrow();
    environment.QSTASH_DEV = "true";
    expect(() => createHandler()).not.toThrow();
  });

  test("honors an explicit devMode false over QSTASH_DEV", () => {
    environment.QSTASH_DEV = "true";
    expect(() => createHandler({ devMode: false })).toThrow();
  });

  test("does not read process when keys are in the config", () => {
    const saved = globalThis.process;
    // @ts-expect-error simulate a runtime without `process`
    globalThis.process = undefined;
    try {
      expect(() => createHandler({ currentSigningKey: "a", nextSigningKey: "b" })).not.toThrow();
    } finally {
      globalThis.process = saved;
    }
  });

  test("throws the missing-keys error on runtimes without process", () => {
    const saved = globalThis.process;
    // @ts-expect-error simulate a runtime without `process`
    globalThis.process = undefined;
    try {
      expect(() => createHandler()).toThrow(/currentSigningKey and nextSigningKey are required/);
    } finally {
      globalThis.process = saved;
    }
  });
});

describe("getVerifierSigningKeys multi-region and dev mode precedence", () => {
  const environment = useManagedEnvironment();

  test("does not promote env fallback keys into config overrides when QSTASH_REGION is set", () => {
    environment.QSTASH_REGION = "US_EAST_1";
    environment.QSTASH_CURRENT_SIGNING_KEY = "default-current";
    environment.QSTASH_NEXT_SIGNING_KEY = "default-next";

    expect(getVerifierSigningKeys({})).toEqual({});

    environment.QSTASH_REGION = "us-east-1";
    expect(getVerifierSigningKeys({})).toEqual({});
  });

  test("does not promote env keys into config overrides when dev mode is active", () => {
    environment.QSTASH_CURRENT_SIGNING_KEY = "env-current";
    environment.QSTASH_NEXT_SIGNING_KEY = "env-next";

    expect(getVerifierSigningKeys({ devMode: true })).toEqual({
      currentSigningKey: undefined,
      nextSigningKey: undefined,
    });

    environment.QSTASH_DEV = "true";
    expect(getVerifierSigningKeys({})).toEqual({
      currentSigningKey: undefined,
      nextSigningKey: undefined,
    });
  });

  test("preserves partial config signing key overrides when QSTASH_REGION is set", async () => {
    environment.QSTASH_REGION = "US_EAST_1";
    environment.QSTASH_CURRENT_SIGNING_KEY = "default-current";
    environment.QSTASH_NEXT_SIGNING_KEY = "default-next";
    environment.US_EAST_1_QSTASH_CURRENT_SIGNING_KEY = "us-current";
    environment.US_EAST_1_QSTASH_NEXT_SIGNING_KEY = "us-next";

    expect(getVerifierSigningKeys({ currentSigningKey: "custom-current" })).toEqual({
      currentSigningKey: "custom-current",
      nextSigningKey: "default-next",
    });
    expect(getVerifierSigningKeys({ nextSigningKey: "custom-next" })).toEqual({
      currentSigningKey: "default-current",
      nextSigningKey: "custom-next",
    });

    const requestUrl = "https://example.com/api/qstash";
    const body = JSON.stringify({ partial: true });

    const currentSignature = await signRequest({
      url: requestUrl,
      body,
      key: "custom-current",
    });
    const currentWrapped = verifySignatureAppRouter(() => new Response("ok", { status: HTTP_OK }), {
      currentSigningKey: "custom-current",
    });
    const currentResponse = await currentWrapped(
      new Request(requestUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "upstash-region": "US-EAST-1",
          "upstash-signature": currentSignature,
        },
        body,
      })
    );
    expect(currentResponse.status).toBe(HTTP_OK);

    const nextSignature = await signRequest({
      url: requestUrl,
      body,
      key: "custom-next",
    });
    const nextWrapped = verifySignatureAppRouter(() => new Response("ok", { status: HTTP_OK }), {
      nextSigningKey: "custom-next",
    });
    const nextResponse = await nextWrapped(
      new Request(requestUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "upstash-region": "US-EAST-1",
          "upstash-signature": nextSignature,
        },
        body,
      })
    );
    expect(nextResponse.status).toBe(HTTP_OK);
  });

  test("resolves bundler-inlined fallback keys when runtime process is absent even if QSTASH_REGION or QSTASH_DEV were defined at build time", async () => {
    const buildResult = await Bun.build({
      entrypoints: [path.resolve(import.meta.dir, "client/multi-region/incoming.ts")],
      format: "esm",
      define: {
        "process.env.QSTASH_REGION": JSON.stringify("US_EAST_1"),
        "process.env.QSTASH_DEV": JSON.stringify("true"),
        "process.env.QSTASH_CURRENT_SIGNING_KEY": JSON.stringify("inlined-current"),
        "process.env.QSTASH_NEXT_SIGNING_KEY": JSON.stringify("inlined-next"),
      },
    });
    expect(buildResult.success).toBe(true);
    const bundledCode = await buildResult.outputs[0].text();
    const moduleUrl = `data:text/javascript;base64,${Buffer.from(bundledCode, "utf8").toString("base64")}`;
    const bundled = (await import(moduleUrl)) as {
      getVerifierSigningKeys: typeof getVerifierSigningKeys;
    };

    const requestUrl = "https://example.com/api/qstash";
    const body = JSON.stringify({ bundled: true });
    const signature = await signRequest({
      url: requestUrl,
      body,
      key: "inlined-current",
    });

    const saved = globalThis.process;
    // @ts-expect-error simulate an edge runtime without `process`
    globalThis.process = undefined;
    try {
      const keys = bundled.getVerifierSigningKeys({});
      expect(keys).toEqual({
        currentSigningKey: "inlined-current",
        nextSigningKey: "inlined-next",
      });

      const receiver = new Receiver(keys);
      const valid = await receiver.verify({ signature, body, url: requestUrl });
      expect(valid).toBe(true);
    } finally {
      globalThis.process = saved;
    }
  });

  test("falls back to bundler-inlined default keys when runtime QSTASH_REGION is set and region keys are absent or header is missing", async () => {
    const define = {
      "process.env.QSTASH_CURRENT_SIGNING_KEY": JSON.stringify("inlined-current"),
      "process.env.QSTASH_NEXT_SIGNING_KEY": JSON.stringify("inlined-next"),
    };
    const [incomingBuild, receiverBuild] = await Promise.all([
      Bun.build({
        entrypoints: [path.resolve(import.meta.dir, "client/multi-region/incoming.ts")],
        format: "esm",
        define,
      }),
      Bun.build({
        entrypoints: [path.resolve(import.meta.dir, "receiver.ts")],
        external: ["jose", "uncrypto"],
        format: "esm",
        define,
      }),
    ]);
    expect(incomingBuild.success).toBe(true);
    expect(receiverBuild.success).toBe(true);
    const incomingUrl = `data:text/javascript;base64,${Buffer.from(await incomingBuild.outputs[0].text(), "utf8").toString("base64")}`;
    const receiverUrl = `data:text/javascript;base64,${Buffer.from(await receiverBuild.outputs[0].text(), "utf8").toString("base64")}`;
    const bundledIncoming = (await import(incomingUrl)) as {
      getReceiverSigningKeys: typeof getReceiverSigningKeys;
      getVerifierSigningKeys: typeof getVerifierSigningKeys;
    };
    const bundledReceiver = (await import(receiverUrl)) as {
      Receiver: typeof Receiver;
    };

    // Runtime env has QSTASH_REGION and US_EAST_1 keys, but default keys exist ONLY as build-time defines
    environment.QSTASH_REGION = "US-EAST-1";
    environment.US_EAST_1_QSTASH_CURRENT_SIGNING_KEY = "us-current";
    environment.US_EAST_1_QSTASH_NEXT_SIGNING_KEY = "us-next";

    const requestUrl = "https://example.com/api/qstash";
    const body = JSON.stringify({ mixed: true });
    const inlinedSignature = await signRequest({
      url: requestUrl,
      body,
      key: "inlined-current",
    });
    const usSignature = await signRequest({
      url: requestUrl,
      body,
      key: "us-current",
    });

    // Direct calls to getReceiverSigningKeys keep allowBundledDefaults = false so isolated envs do not leak defines
    expect(bundledIncoming.getReceiverSigningKeys({ environment: {} })).toBeUndefined();

    // Platform wrappers pass `{}` from getVerifierSigningKeys() into new Receiver(...)
    const verifierKeys = bundledIncoming.getVerifierSigningKeys({});
    expect(verifierKeys).toEqual({});
    const receiver = new bundledReceiver.Receiver(verifierKeys);

    const warnSpy = spyOn(console, "warn").mockImplementation(() => {
      // suppress expected fallback warnings
    });
    try {
      // 1. Missing upstash-region header -> falls back to bundler-inlined defaults
      expect(
        await receiver.verify({
          signature: inlinedSignature,
          body,
          url: requestUrl,
        })
      ).toBe(true);

      // 2. EU-CENTRAL-1 without configured region keys -> falls back to bundler-inlined defaults
      expect(
        await receiver.verify({
          signature: inlinedSignature,
          body,
          url: requestUrl,
          upstashRegion: "EU-CENTRAL-1",
        })
      ).toBe(true);

      // 3. US-EAST-1 with configured region keys -> uses region keys and rejects bundled defaults
      expect(
        await receiver.verify({
          signature: usSignature,
          body,
          url: requestUrl,
          upstashRegion: "US-EAST-1",
        })
      ).toBe(true);

      let caughtError: unknown;
      try {
        await receiver.verify({
          signature: inlinedSignature,
          body,
          url: requestUrl,
          upstashRegion: "US-EAST-1",
        });
      } catch (error) {
        caughtError = error;
      }
      expect(caughtError).toBeInstanceOf(Error);
      expect((caughtError as Error).name).toBe("SignatureError");
    } finally {
      warnSpy.mockRestore();
    }
  });

  test("does not leak host process.env defaults into getReceiverSigningKeys when allowBundledDefaults is omitted", () => {
    environment.QSTASH_CURRENT_SIGNING_KEY = "host-current";
    environment.QSTASH_NEXT_SIGNING_KEY = "host-next";

    expect(getReceiverSigningKeys({ environment: {} })).toBeUndefined();
  });

  test("rejects an invalid QSTASH_REGION when no fallback signing keys are configured", () => {
    environment.QSTASH_REGION = "INVALID_REGION";
    const warnSpy = spyOn(console, "warn").mockImplementation(() => {
      // suppress expected invalid-region warning
    });
    try {
      expect(() => getVerifierSigningKeys({})).toThrow(
        /currentSigningKey and nextSigningKey are required/
      );
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe.each(invokePlatform)("%s multi-region and dev mode verification", (_name, invoke) => {
  const environment = useManagedEnvironment();
  const requestUrl = "https://example.com/api/qstash";
  const body = JSON.stringify({ hello: "multi-region" });

  test("verifies region-signed requests when default fallback keys are also in env", async () => {
    environment.QSTASH_REGION = "US_EAST_1";
    environment.QSTASH_CURRENT_SIGNING_KEY = "default-current";
    environment.QSTASH_NEXT_SIGNING_KEY = "default-next";
    environment.US_EAST_1_QSTASH_CURRENT_SIGNING_KEY = "us-current";
    environment.US_EAST_1_QSTASH_NEXT_SIGNING_KEY = "us-next";
    environment.EU_CENTRAL_1_QSTASH_CURRENT_SIGNING_KEY = "eu-current";
    environment.EU_CENTRAL_1_QSTASH_NEXT_SIGNING_KEY = "eu-next";

    const usSignature = await signRequest({
      url: requestUrl,
      body,
      key: "us-current",
    });
    const euSignature = await signRequest({
      url: requestUrl,
      body,
      key: "eu-current",
    });
    const defaultSignature = await signRequest({
      url: requestUrl,
      body,
      key: "default-current",
    });

    const usCalled = await invoke(
      new Request(requestUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "upstash-region": "US-EAST-1",
          "upstash-signature": usSignature,
        },
        body,
      })
    );
    expect(usCalled).toBe(true);

    const euCalled = await invoke(
      new Request(requestUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "upstash-region": "EU-CENTRAL-1",
          "upstash-signature": euSignature,
        },
        body,
      })
    );
    expect(euCalled).toBe(true);

    // Without an upstash-region header, Receiver still falls back to default env keys
    const warnSpy = spyOn(console, "warn").mockImplementation(() => {
      // suppress expected missing-region fallback warning
    });
    try {
      const defaultCalled = await invoke(
        new Request(requestUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "upstash-signature": defaultSignature,
          },
          body,
        })
      );
      expect(defaultCalled).toBe(true);
    } finally {
      warnSpy.mockRestore();
    }
  });

  test("rejects a default-key signature when upstash-region selects a region with its own keys", async () => {
    environment.QSTASH_REGION = "US_EAST_1";
    environment.QSTASH_CURRENT_SIGNING_KEY = "default-current";
    environment.QSTASH_NEXT_SIGNING_KEY = "default-next";
    environment.US_EAST_1_QSTASH_CURRENT_SIGNING_KEY = "us-current";
    environment.US_EAST_1_QSTASH_NEXT_SIGNING_KEY = "us-next";

    const defaultSignature = await signRequest({
      url: requestUrl,
      body,
      key: "default-current",
    });

    let caughtError: unknown;
    try {
      await invoke(
        new Request(requestUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "upstash-region": "US-EAST-1",
            "upstash-signature": defaultSignature,
          },
          body,
        })
      );
    } catch (error) {
      caughtError = error;
    }

    expect(caughtError).toBeInstanceOf(SignatureError);
  });

  test("does not warn about config signing keys in dev mode when keys come only from env", async () => {
    environment.QSTASH_DEV = "true";
    environment.QSTASH_CURRENT_SIGNING_KEY = "env-current";
    environment.QSTASH_NEXT_SIGNING_KEY = "env-next";

    const devSignature = await signRequest({
      url: requestUrl,
      body,
      key: DEV_CREDENTIALS.currentSigningKey,
    });

    const warnings: string[] = [];
    const warnSpy = spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    });

    try {
      const called = await invoke(
        new Request(requestUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "upstash-signature": devSignature,
          },
          body,
        })
      );
      expect(called).toBe(true);
    } finally {
      warnSpy.mockRestore();
    }

    expect(warnings.some((message) => message.includes("Ignoring signing keys from config"))).toBe(
      false
    );
  });
});
