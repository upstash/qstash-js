/* eslint-disable @typescript-eslint/no-empty-function */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { Mock } from "bun:test";
import { createHash } from "node:crypto";
import { SignJWT } from "jose";
import { Client } from "../client/client";
import type { HttpClient } from "../client/http";
import { Receiver } from "../receiver";
import { verifySignatureAppRouter } from "../../platforms/nextjs";
import * as binary from "./binary";
import * as health from "./health";
import { DEV_CREDENTIALS } from "./constants";
import { shouldUseDevelopmentMode, stopDevServer } from "./index";

const BASE_URL = "https://qstash.example.com";
const TOKEN = "configured-token";
const CURRENT_KEY = "configured-current-key";
const NEXT_KEY = "configured-next-key";
const BODY = "hello";

const MANAGED_KEYS = [
  "NODE_ENV",
  "NEXT_PHASE",
  "QSTASH_DEV",
  "QSTASH_DEV_PORT",
  "QSTASH_REGION",
  "QSTASH_URL",
  "QSTASH_TOKEN",
  "QSTASH_CURRENT_SIGNING_KEY",
  "QSTASH_NEXT_SIGNING_KEY",
];

const sign = (key: string) =>
  new SignJWT({ body: createHash("sha256").update(BODY).digest("base64url") })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("Upstash")
    .setSubject("https://example.com")
    .setIssuedAt()
    .setNotBefore("0s")
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(key));

const isAccepted = (verification: Promise<unknown>) =>
  verification.then(
    () => true,
    () => false
  );

const verify = async (key: string, devMode: boolean | undefined) =>
  isAccepted(new Receiver({ devMode }).verify({ signature: await sign(key), body: BODY }));

const verifyRoute = async (key: string, devMode: boolean | undefined) => {
  const route = verifySignatureAppRouter(() => new Response("ok"), { devMode });
  const headers = { "upstash-signature": await sign(key) };
  return isAccepted(
    route(new Request("https://example.com", { method: "POST", body: BODY, headers }))
  );
};

const getCredentials = (client: Client) => {
  const { baseUrl, authorization } = client.http as HttpClient;
  return { baseUrl, authorization };
};

describe("dev mode and NODE_ENV", () => {
  const environment = process.env as Record<string, string | undefined>;
  let original: Record<string, string | undefined>;
  // Keep the client from looking for or downloading the dev server.
  let runningSpy: Mock<typeof health.isDevServerRunning>;
  let binarySpy: Mock<typeof binary.ensureBinary>;
  let warnSpy: Mock<typeof console.warn>;

  beforeEach(() => {
    original = Object.fromEntries(MANAGED_KEYS.map((key) => [key, environment[key]]));
    for (const key of MANAGED_KEYS) Reflect.deleteProperty(environment, key);
    environment.QSTASH_URL = BASE_URL;
    environment.QSTASH_TOKEN = TOKEN;
    environment.QSTASH_CURRENT_SIGNING_KEY = CURRENT_KEY;
    environment.QSTASH_NEXT_SIGNING_KEY = NEXT_KEY;

    stopDevServer();
    runningSpy = spyOn(health, "isDevServerRunning").mockResolvedValue(true);
    binarySpy = spyOn(binary, "ensureBinary").mockRejectedValue(new Error("not expected"));
    warnSpy = spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    stopDevServer();
    runningSpy.mockRestore();
    binarySpy.mockRestore();
    warnSpy.mockRestore();
    for (const key of MANAGED_KEYS) {
      if (original[key] === undefined) Reflect.deleteProperty(environment, key);
      else environment[key] = original[key];
    }
  });

  describe.each([
    ["QSTASH_DEV=true", undefined],
    ["devMode: true", true],
  ] as const)("%s", (_name, devMode) => {
    beforeEach(() => {
      if (devMode === undefined) environment.QSTASH_DEV = "true";
    });

    describe("NODE_ENV=production", () => {
      beforeEach(() => {
        environment.NODE_ENV = "production";
      });

      test("receiver uses the configured keys", async () => {
        expect(await verify(CURRENT_KEY, devMode)).toBe(true);
        expect(await verify(NEXT_KEY, devMode)).toBe(true);
        expect(await verify(DEV_CREDENTIALS.currentSigningKey, devMode)).toBe(false);
        expect(await verify(DEV_CREDENTIALS.nextSigningKey, devMode)).toBe(false);
      });

      test("verifySignature uses the configured keys", async () => {
        expect(await verifyRoute(CURRENT_KEY, devMode)).toBe(true);
        expect(await verifyRoute(DEV_CREDENTIALS.currentSigningKey, devMode)).toBe(false);
      });

      test("verifySignature requires signing keys", () => {
        delete environment.QSTASH_CURRENT_SIGNING_KEY;
        delete environment.QSTASH_NEXT_SIGNING_KEY;
        expect(() => verifySignatureAppRouter(() => new Response("ok"), { devMode })).toThrow(
          /currentSigningKey and nextSigningKey are required/
        );
      });

      test("client uses the configured url and token", () => {
        for (const client of [new Client({ devMode }), Client.fromEnv({ devMode })]) {
          expect(getCredentials(client)).toEqual({
            baseUrl: BASE_URL,
            authorization: `Bearer ${TOKEN}`,
          });
        }
        expect(runningSpy).not.toHaveBeenCalled();
      });

      test("warns once that dev mode is ignored", async () => {
        new Client({ devMode });
        await verify(CURRENT_KEY, devMode);
        await verify(CURRENT_KEY, devMode);

        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy.mock.calls[0][0]).toContain("Dev mode is ignored");
      });
    });

    test.each([undefined, "development", "test"])(
      "dev mode stays on when NODE_ENV is %s",
      async (nodeEnvironment) => {
        if (nodeEnvironment) environment.NODE_ENV = nodeEnvironment;

        expect(await verify(DEV_CREDENTIALS.currentSigningKey, devMode)).toBe(true);
        expect(await verify(CURRENT_KEY, devMode)).toBe(false);
        expect(await verifyRoute(DEV_CREDENTIALS.currentSigningKey, devMode)).toBe(true);

        expect(getCredentials(new Client({ devMode }))).toEqual({
          baseUrl: "http://127.0.0.1:8080",
          authorization: `Bearer ${DEV_CREDENTIALS.token}`,
        });
      }
    );
  });

  test("reads NODE_ENV from the passed environment first", () => {
    expect(shouldUseDevelopmentMode(true, { NODE_ENV: "production" })).toBe(false);
    environment.NODE_ENV = "production";
    expect(shouldUseDevelopmentMode(true, { NODE_ENV: "development" })).toBe(true);
    expect(shouldUseDevelopmentMode(true, {})).toBe(false);
  });

  test("does not warn in production when dev mode is off", () => {
    environment.NODE_ENV = "production";
    expect(shouldUseDevelopmentMode(undefined, {})).toBe(false);
    expect(shouldUseDevelopmentMode(undefined, { QSTASH_DEV: "false" })).toBe(false);
    expect(shouldUseDevelopmentMode(false, { QSTASH_DEV: "true" })).toBe(false);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  test("ignores a malformed QSTASH_DEV in production", () => {
    expect(
      shouldUseDevelopmentMode(undefined, { NODE_ENV: "production", QSTASH_DEV: "invalid" })
    ).toBe(false);
  });

  test("does not throw on runtimes without process", () => {
    const saved = globalThis.process;
    // @ts-expect-error simulate a runtime without `process`
    globalThis.process = undefined;
    try {
      expect(shouldUseDevelopmentMode(true, {})).toBe(true);
      expect(shouldUseDevelopmentMode(true, { NODE_ENV: "production" })).toBe(false);
      expect(shouldUseDevelopmentMode(undefined, {})).toBe(false);
    } finally {
      globalThis.process = saved;
    }
  });
});
