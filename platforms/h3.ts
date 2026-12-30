import type { H3Event } from "h3";
import { defineEventHandler, getHeader, readRawBody } from "h3";
import { Receiver } from "../src";
import { getVerifierSigningKeys } from "../src/client/multi-region";

import type { RouteFunction, WorkflowServeOptions } from "../src/client/workflow";
import { serve as serveBase } from "../src/client/workflow";
import type { IncomingHttpHeaders } from "node:http";

type VerifySignatureConfig = {
  currentSigningKey?: string;
  nextSigningKey?: string;
  clockTolerance?: number;

  /**
   * Controls the local dev server signing keys.
   * - `true`: use dev server signing keys
   * - `false`: never use dev server signing keys (ignores QSTASH_DEV env var)
   * - `undefined`: check QSTASH_DEV env var
   *
   * Always off when NODE_ENV is "production".
   *
   * @default undefined
   */
  devMode?: boolean;
};

/**
 * Reads the whole request body as text.
 *
 * h3 leaves the request stream untouched when the headers don't announce a body, so the
 * stream is read here in that case. The handler then gets the same body that was verified.
 */
const readRequestBody = async (event: H3Event): Promise<string | undefined> => {
  const body = await readRawBody(event);
  if (body !== undefined) {
    return body;
  }

  const request = event.node.req;
  if (!request.readable || request.readableEnded) {
    return undefined;
  }

  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of request) {
    text +=
      typeof chunk === "string" ? chunk : decoder.decode(chunk as Uint8Array, { stream: true });
  }
  text += decoder.decode();

  if (text.length === 0) {
    // the stream is consumed now, tell h3 not to wait for it when the handler reads the body
    (request as { rawBody?: undefined }).rawBody = undefined;
    return undefined;
  }
  return text;
};

/**
 * Verifies the `Upstash-Signature` header with `Receiver` before calling the handler.
 *
 * It does not check the URL the message was signed for, so a signature for any other endpoint
 * of your account is accepted. To check it, call `Receiver.verify` with `url`.
 *
 * @see node_modules/@upstash/qstash/docs/examples/receiver.mdx
 */
export const verifySignatureH3 = (
  handler: (event: H3Event) => Promise<unknown>,
  config?: VerifySignatureConfig
) => {
  const { currentSigningKey, nextSigningKey } = getVerifierSigningKeys(config);

  const receiver = new Receiver({
    currentSigningKey,
    nextSigningKey,
    devMode: config?.devMode,
  });

  return defineEventHandler(async (event: H3Event) => {
    const signature = getHeader(event, "upstash-signature");
    if (!signature) {
      return { status: 403, body: "`Upstash-Signature` header is missing" };
    }
    if (typeof signature !== "string") {
      throw new TypeError("`Upstash-Signature` header is not a string");
    }

    const upstashRegion = getHeader(event, "upstash-region");

    const body = await readRequestBody(event);
    const isValid = await receiver.verify({
      signature,
      body: body ?? "",
      clockTolerance: config?.clockTolerance,
      upstashRegion: typeof upstashRegion === "string" ? upstashRegion : undefined,
    });

    if (!isValid) {
      return { status: 403, body: "invalid signature" };
    }

    event._requestBody = body;

    return handler(event);
  });
};

function transformHeaders(headers: IncomingHttpHeaders): [string, string][] {
  const formattedHeaders = Object.entries(headers).map(([key, value]) => [
    key,
    Array.isArray(value) ? value.join(", ") : value ?? "",
  ]);
  return formattedHeaders as [string, string][];
}

/**
 * @deprecated as of version 2.7.17. Will be removed in qstash-js 3.0.0.
 * Please use https://github.com/upstash/workflow-js
 * Migration Guide: https://upstash.com/docs/workflow/migration
 */
export const serve = <TInitialPayload = unknown>(
  routeFunction: RouteFunction<TInitialPayload>,
  options?: Omit<WorkflowServeOptions<Response, TInitialPayload>, "onStepFinish">
) => {
  const handler = defineEventHandler(async (event) => {
    const method = event.node.req.method;
    if (method?.toUpperCase() !== "POST") {
      return {
        status: 405,
        body: "Only POST requests are allowed in worklfows",
      };
    }

    const request_ = event.node.req;
    const protocol = request_.headers["x-forwarded-proto"];
    const host = request_.headers.host;
    const url = `${protocol}://${host}${event.path}`;
    const headers = transformHeaders(request_.headers);

    const request = new Request(url, {
      headers: headers,
      body: await readRawBody(event),
      method: "POST",
    });

    // eslint-disable-next-line @typescript-eslint/no-deprecated
    const serveHandler = serveBase<TInitialPayload>(routeFunction, options);
    return await serveHandler(request);
  });
  return handler;
};
