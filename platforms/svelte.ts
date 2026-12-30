import type { RequestEvent, RequestHandler } from "@sveltejs/kit";
import { Receiver } from "../src";
import { getVerifierSigningKeys } from "../src/client/multi-region";

import type { RouteFunction, WorkflowServeOptions } from "../src/client/workflow";
import { serve as serveBase } from "../src/client/workflow";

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
 * Verifies the `Upstash-Signature` header with `Receiver` before calling the handler.
 *
 * It does not check the URL the message was signed for, so a signature for any other endpoint
 * of your account is accepted. To check it, call `Receiver.verify` with `url`.
 *
 * @see node_modules/@upstash/qstash/docs/examples/receiver.mdx
 */
export const verifySignatureSvelte = <
  Parameters extends RequestEvent["params"] = RequestEvent["params"],
  RouteId extends RequestEvent["route"]["id"] = RequestEvent["route"]["id"],
>(
  handler: RequestHandler<Parameters, RouteId>,
  config?: VerifySignatureConfig
) => {
  const { currentSigningKey, nextSigningKey } = getVerifierSigningKeys(config);

  const receiver = new Receiver({
    currentSigningKey,
    nextSigningKey,
    devMode: config?.devMode,
  });
  const wrappedHandler: RequestHandler<Parameters, RouteId> = async (event) => {
    const signature = event.request.headers.get("upstash-signature");
    if (!signature) {
      return new Response("`Upstash-Signature` header is missing", { status: 403 });
    }
    if (typeof signature !== "string") {
      throw new TypeError("`Upstash-Signature` header is not a string");
    }
    const upstashRegion = event.request.headers.get("upstash-region");
    const cloneRequest = event.request.clone();
    const body = await cloneRequest.text();
    const isValid = await receiver.verify({
      signature,
      body,
      clockTolerance: config?.clockTolerance,
      upstashRegion: upstashRegion ?? undefined,
    });
    if (!isValid) {
      return new Response("invalid signature", { status: 403 });
    }
    return handler(event);
  };
  return wrappedHandler;
};

/**
 * Serve method to serve a Upstash Workflow in a Nextjs project
 *
 * See for options https://upstash.com/docs/qstash/workflows/basics/serve
 *
 * @param routeFunction workflow function
 * @param options workflow options
 * @returns
 *
 * @deprecated as of version 2.7.17. Will be removed in qstash-js 3.0.0.
 * Please use https://github.com/upstash/workflow-js
 * Migration Guide: https://upstash.com/docs/workflow/migration
 */
export const serve = <TInitialPayload = unknown>(
  routeFunction: RouteFunction<TInitialPayload>,
  options: Omit<WorkflowServeOptions<Response, TInitialPayload>, "onStepFinish"> & {
    env: WorkflowServeOptions["env"];
  }
): RequestHandler => {
  const handler: RequestHandler = async ({ request }) => {
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    const serveMethod = serveBase<TInitialPayload>(routeFunction, options);
    return await serveMethod(request);
  };

  return handler;
};
