import { DLQ } from "./dlq";
import type { Duration } from "./duration";
import { FlowControlApi } from "./flow-control";
import { HttpClient, type Requester, type RetryConfig } from "./http";
import { Chat } from "./llm/chat";
import { Messages } from "./messages";
import { Queue } from "./queue";
import { Schedules } from "./schedules";
import type {
  BodyInit,
  Log,
  FlowControl,
  GetLogsPayload,
  GetMessageLogsPayload,
  HeadersInit,
  HTTPMethods,
  MessageLog,
} from "./types";
import type { LogsListRequest } from "./filter-types";
import { UrlGroups } from "./url-groups";
import {
  getRequestPath,
  toDestinationPath,
  getRuntime,
  getSafeEnvironment,
  prefixHeaders,
  processHeaders,
  renameUrlGroup,
  wrapWithGlobalHeaders,
} from "./utils";
import { Workflow } from "./workflow";
import type { PublishEmailApi, PublishLLMApi, PublishSearchApi } from "./api/types";
import { processApi } from "./api/utils";
import { VERSION } from "../../version";
import { getClientCredentials } from "./multi-region";

import { shouldUseDevelopmentMode, ensureDevelopmentServer, DEV_PREFIX } from "../dev-server";

/**
 * @see node_modules/@upstash/qstash/docs/gettingstarted.mdx
 */
type ClientConfig = {
  /**
   * Url of the QStash api server.
   *
   * This is only used for testing.
   *
   * If not provided, value of the QSTASH_URL environment
   * variable will be used if it exists. If the QSTASH_URL
   * environment variable isn't set either, default is used.
   *
   * @default "https://qstash.upstash.io"
   */
  baseUrl?: string;

  /**
   * The authorization token from the upstash console.
   *
   * If not provided, value of the QSTASH_TOKEN environment
   * variable will be used if it exists.
   */
  token?: string;

  /**
   * Configure how the client should retry requests.
   */
  retry?: RetryConfig;

  /**
   * Global headers to send with each request.
   * These can be overridden by the headers in the request.
   */
  headers?: HeadersInit;

  /**
   * Enable telemetry to help us improve the SDK.
   * The sdk will send the sdk version, platform and node version as telemetry headers.
   *
   * @default true
   */
  enableTelemetry?: boolean;

  /**
   * Controls the local dev server.
   * - `true`: force dev mode on (downloads, starts, and manages the dev server automatically)
   * - `false`: force dev mode off (ignores QSTASH_DEV env var)
   * - `undefined`: check QSTASH_DEV env var
   *
   * Always off when NODE_ENV is "production".
   *
   * @default undefined
   */
  devMode?: boolean;
};

/**
 * @see node_modules/@upstash/qstash/docs/examples/publish.mdx
 */
export type PublishBatchRequest<TBody = BodyInit> = PublishRequest<TBody> & {
  /**
   * Enqueue the message to this queue instead of publishing it directly.
   *
   * Only letters, digits, "-", "_" and "." are allowed.
   */
  queueName?: string;
};
/**
 * @see node_modules/@upstash/qstash/docs/examples/publish.mdx
 */
export type PublishRequest<TBody = BodyInit> = {
  /**
   * The message to send.
   *
   * This can be anything, but please set the `Content-Type` header accordingly.
   *
   * You can leave this empty if you want to send a message with no body.
   */
  body?: TBody;

  /**
   * Optionally send along headers with the message.
   * These headers will be sent to your destination.
   *
   * We highly recommend sending a `Content-Type` header along, as this will help your destination
   * server to understand the content of the message.
   */
  headers?: HeadersInit;

  /**
   * Optionally delay the delivery of this message.
   *
   * In seconds, for example `delay: 3` or `delay: "3s"`.
   *
   * @default undefined
   */
  delay?: Duration | number;

  /**
   * Optionally set the absolute delay of this message.
   * This will override the delay option.
   * The message will not delivered until the specified time.
   *
   * Unix timestamp in seconds.
   *
   * @default undefined
   */
  notBefore?: number;

  /**
   * Provide a unique id for deduplication. This id will be used to detect duplicate messages.
   * If a duplicate message is detected, the request will be accepted but not enqueued.
   *
   * We store deduplication ids for 90 days. Afterwards it is possible that the message with the
   * same deduplication id is delivered again.
   *
   * When scheduling a message, the deduplication happens before the schedule is created.
   *
   * Must not contain ":" or spaces; the publish is rejected otherwise. Hash or replace them,
   * for example `transfer-<id>`.
   *
   * @default undefined
   */
  deduplicationId?: string;

  /**
   * If true, the message content will get hashed and used as deduplication id.
   * If a duplicate message is detected, the request will be accepted but not enqueued.
   *
   * The content based hash includes the following values:
   *    - All headers, except Upstash-Authorization, this includes all headers you are sending.
   *    - The entire raw request body The destination from the url path
   *
   * We store deduplication ids for 90 days. Afterwards it is possible that the message with the
   * same deduplication id is delivered again.
   *
   * When scheduling a message, the deduplication happens before the schedule is created.
   *
   * @default false
   */
  contentBasedDeduplication?: boolean;

  /**
   * In case your destination server is unavaialble or returns a status code outside of the 200-299
   * range, we will retry the request after a certain amount of time.
   *
   * Configure how many times you would like the delivery to be retried up to the maxRetries limit
   * defined in your plan.
   *
   * The publish fails above that limit. Counts retries after the
   * first delivery, so `retries: 2` means up to 3 deliveries. A message that fails every attempt
   * goes to the DLQ, so do not return non-2xx to make a message wait for another one: for
   * one-at-a-time processing in publish order, enqueue to a queue with parallelism 1. Queues
   * count against your plan's max queues, so use a few queues, not one per entity.
   *
   * @default 3
   */
  retries?: number;

  /**
   * Delay between retries.
   *
   * By default, the `retryDelay` is exponential backoff.
   * More details can be found in: https://upstash.com/docs/qstash/features/retry.
   *
   * The `retryDelay` option allows you to customize the delay (in milliseconds) between retry attempts when message delivery fails.
   *
   * You can use mathematical expressions and the following built-in functions to calculate the delay dynamically.
   * The special variable `retried` represents the current retry attempt count (starting from 0).
   *
   * Supported functions:
   * - `pow`
   * - `sqrt`
   * - `abs`
   * - `exp`
   * - `floor`
   * - `ceil`
   * - `round`
   * - `min`
   * - `max`
   *
   * A string expression in milliseconds, at most 64 characters, such as `"2000"` or
   * `"1000 * pow(2, retried)"`. Duration strings like `"2s"` are rejected at publish time. A
   * `Retry-After` or `X-RateLimit-Reset*` header on the failed response takes precedence.
   * Capped at 24 hours.
   *
   * Examples of valid `retryDelay` values:
   * ```ts
   * "1000" // 1 second
   * "1000 * (1 + retried)" // 1 second multiplied by (1 + the current retry attempt)
   * "1000 * pow(2, retried)" // 2 to the power of the current retry attempt, in seconds
   * "max(10000, 1000 * pow(2, retried))" // The greater of 10 seconds or 2^retried seconds
   * ```
   */
  retryDelay?: string;

  /**
   * Use a failure callback url to handle messages that could not be delivered.
   *
   * The failure callback url must be publicly accessible
   *
   * Called once, after the last attempt fails. `callback` is called for that attempt as well.
   *
   * @default undefined
   */
  failureCallback?: string;

  /**
   * The method to use when sending a request to your API
   *
   * @default `POST`
   */
  method?: HTTPMethods;

  /**
   * The HTTP timeout value to use while calling the destination URL.
   * When a timeout is specified, it will be used instead of the maximum timeout
   * value permitted by the QStash plan. It is useful in scenarios, where a message
   * should be delivered with a shorter timeout.
   *
   * In seconds.
   *
   * @default undefined
   */
  timeout?: Duration | number;

  /**
   * Settings for controlling the number of active requests
   * and number of requests per second with the same key.
   *
   * Limits how many deliveries per key run at once; it does not preserve publish order. For
   * FIFO per key, enqueue to a queue with parallelism 1.
   */
  flowControl?: FlowControl;

  /**
   * Assign a label to the request to filter logs later.
   *
   * Pass an array to attach multiple labels to a single message; they are
   * sent as a comma-separated value in the `Upstash-Label` header.
   *
   * @default undefined
   */
  label?: string | string[];

  /**
   * Configure which fields should be redacted in logs.
   *
   * - `body: true` redacts the request body
   * - `header: true` redacts all headers
   * - `header: ["X"]` redacts specific headers (e.g., ["Authorization"])
   *
   * @default undefined
   */
  redact?: {
    body?: true;
    header?: true | string[];
  };
} & (
  | {
      /**
       * The url where the message should be sent to.
       */
      url: string;
      urlGroup?: never;
      api?: never;
      topic?: never;
      /**
       * Use a callback url to forward the response of your destination server to your callback url.
       *
       * The callback url must be publicly accessible
       *
       * Called after every delivery attempt, including failed attempts that QStash will retry.
       * The request body is JSON `{ status, body, sourceBody, retried, ... }` where `body` is the
       * destination's response and `sourceBody` the original message, both base64. Act only when
       * `status` is 2xx; decode with `decodeBase64` from "@upstash/qstash" (`atob` breaks UTF-8).
       * `retried` is omitted on the first attempt. When retries run out, `callback` still gets the
       * last failed attempt and `failureCallback` is called as well.
       *
       * @default undefined
       */
      callback?: string;
    }
  | {
      url?: never;
      /**
       * The url group the message should be sent to.
       */
      urlGroup: string;
      api?: never;
      topic?: never;
      /**
       * Use a callback url to forward the response of your destination server to your callback url.
       *
       * The callback url must be publicly accessible
       *
       * Called after every delivery attempt, including failed attempts that QStash will retry.
       * The request body is JSON `{ status, body, sourceBody, retried, ... }` where `body` is the
       * destination's response and `sourceBody` the original message, both base64. Act only when
       * `status` is 2xx; decode with `decodeBase64` from "@upstash/qstash" (`atob` breaks UTF-8).
       * `retried` is omitted on the first attempt. When retries run out, `callback` still gets the
       * last failed attempt and `failureCallback` is called as well.
       *
       * @default undefined
       */
      callback?: string;
    }
  | {
      url?: string;
      urlGroup?: never;
      /**
       * The api endpoint the request should be sent to.
       */
      api: PublishLLMApi;
      topic?: never;
      /**
       * Use a callback url to forward the response of your destination server to your callback url.
       *
       * The callback url must be publicly accessible
       *
       * Called after every delivery attempt, including failed attempts that QStash will retry.
       * The request body is JSON `{ status, body, sourceBody, retried, ... }` where `body` is the
       * destination's response and `sourceBody` the original message, both base64. Act only when
       * `status` is 2xx; decode with `decodeBase64` from "@upstash/qstash" (`atob` breaks UTF-8).
       * `retried` is omitted on the first attempt. When retries run out, `callback` still gets the
       * last failed attempt and `failureCallback` is called as well.
       *
       * @default undefined
       */
      callback: string;
    }
  | {
      url?: never;
      urlGroup?: never;
      /**
       * The api endpoint the request should be sent to.
       */
      api: PublishEmailApi;
      topic?: never;
      callback?: string;
    }
  | {
      url?: never;
      urlGroup?: never;
      /**
       * The api endpoint the request should be sent to.
       */
      api: PublishSearchApi;
      topic?: never;
      callback?: string;
    }
  | {
      url?: never;
      urlGroup?: never;
      api?: never;
      /**
       * Deprecated. The topic the message should be sent to. Same as urlGroup
       *
       * @deprecated
       */
      topic?: string;
      /**
       * Use a callback url to forward the response of your destination server to your callback url.
       *
       * The callback url must be publicly accessible
       *
       * Called after every delivery attempt, including failed attempts that QStash will retry.
       * The request body is JSON `{ status, body, sourceBody, retried, ... }` where `body` is the
       * destination's response and `sourceBody` the original message, both base64. Act only when
       * `status` is 2xx; decode with `decodeBase64` from "@upstash/qstash" (`atob` breaks UTF-8).
       * `retried` is omitted on the first attempt. When retries run out, `callback` still gets the
       * last failed attempt and `failureCallback` is called as well.
       *
       * @default undefined
       */
      callback?: string;
    }
);

/**
 * @see node_modules/@upstash/qstash/docs/examples/publish.mdx
 */
export type PublishJsonRequest = Omit<PublishRequest, "body"> & {
  /**
   * The message to send.
   * This can be anything as long as it can be serialized to JSON.
   */
  body: unknown;
};

/**
 * @see node_modules/@upstash/qstash/docs/examples/logs.mdx
 */
export type LogsRequest = {
  /** Maximum number of logs to return. Default and max is 1000. */
  count?: number;
  /** Set to `"messageId"` to get one item per message, see `MessageLogsRequest`. */
  groupBy?: undefined;
} & LogsListRequest;

/**
 * Same filters and pagination as `LogsRequest`, but returns the logs grouped by message.
 *
 * @see node_modules/@upstash/qstash/docs/examples/logs.mdx
 */
export type MessageLogsRequest = {
  groupBy: "messageId";
  /**
   * Maximum number of messages to return. Default and max is 10, use `cursor` to get more.
   * Can't be more than 1 with a `messageId` filter.
   */
  count?: number;
} & LogsListRequest;

/**
 * Deprecated. Use `LogsRequest` instead.
 *
 * @deprecated
 */
export type EventsRequest = LogsRequest;

export type GetLogsResponse = {
  cursor?: string;
  logs: Log[];
  /**
   * Deprecated. Use the `logs` field instead.
   *
   * @deprecated
   */
  events: Log[];
};

/**
 * Deprecated. Use `GetLogsResponse` instead.
 *
 * @deprecated
 */
export type GetEventsResponse = GetLogsResponse;

export type GetMessageLogsResponse = {
  cursor?: string;
  messages: MessageLog[];
};

/**
 * @see node_modules/@upstash/qstash/docs/examples/queues.mdx
 */
export type QueueRequest = {
  /**
   * Only letters, digits, "-", "_" and "." are allowed.
   */
  queueName?: string;
};

/**
 * QStash client: publish messages, and manage schedules, queues, url groups, the DLQ and logs.
 *
 * @see node_modules/@upstash/qstash/docs/gettingstarted.mdx
 * @see node_modules/@upstash/qstash/docs/overview.mdx
 */
export class Client {
  public http: Requester;
  private token: string;

  public constructor(config?: ClientConfig) {
    const environment = getSafeEnvironment();

    // Resolve credentials using multi-region logic
    const { baseUrl, token } = getClientCredentials({
      environment,
      config,
      devMode: config?.devMode,
    });

    // Fire-and-forget dev server startup
    if (shouldUseDevelopmentMode(config?.devMode, environment)) {
      ensureDevelopmentServer(environment, config?.devMode).catch((error: unknown) => {
        console.warn(`${DEV_PREFIX} Could not start dev server:`, error);
      });
    }

    const enableTelemetry = environment.UPSTASH_DISABLE_TELEMETRY
      ? false
      : config?.enableTelemetry ?? true;

    // @ts-expect-error caches is not defined in the types
    const isCloudflare = typeof caches !== "undefined" && "default" in caches;
    const telemetryHeaders = new Headers(
      enableTelemetry
        ? {
            "Upstash-Telemetry-Sdk": `upstash-qstash-js@${VERSION}`,
            "Upstash-Telemetry-Platform": isCloudflare
              ? "cloudflare"
              : environment.VERCEL
                ? "vercel"
                : environment.AWS_REGION
                  ? "aws"
                  : "",
            "Upstash-Telemetry-Runtime": getRuntime(),
          }
        : {}
    );

    this.http = new HttpClient({
      retry: config?.retry,
      baseUrl,
      authorization: `Bearer ${token}`,
      //@ts-expect-error caused by undici and bunjs type overlap
      headers: prefixHeaders(new Headers(config?.headers ?? {})),
      //@ts-expect-error caused by undici and bunjs type overlap
      telemetryHeaders: telemetryHeaders,
      devMode: config?.devMode,
    });

    this.token = token;
  }

  /**
   * Create a client from the `QSTASH_TOKEN` and `QSTASH_URL` env variables
   * (or their region-prefixed variants).
   *
   * Same as `new Client()`, except it throws when no token is found instead of
   * only warning. Reads `process.env`, so on runtimes where credentials only
   * exist as bindings (Cloudflare Workers) pass the token to `new Client()`.
   *
   * @example
   * ```ts
   * const client = Client.fromEnv();
   * ```
   */
  public static fromEnv(config?: Omit<ClientConfig, "token" | "baseUrl">): Client {
    const environment = getSafeEnvironment();
    // Dev mode resolves its own credentials, and would warn about ones in the config.
    if (shouldUseDevelopmentMode(config?.devMode, environment)) return new Client(config);

    const { baseUrl, token } = getClientCredentials({
      environment,
      devMode: false,
      throwOnMissingToken: true,
    });
    return new Client({ ...config, baseUrl, token });
  }

  /**
   * Access the urlGroup API.
   *
   * Create, read, update or delete urlGroups.
   *
   * @see node_modules/@upstash/qstash/docs/examples/url-groups.mdx
   */
  public get urlGroups(): UrlGroups {
    return new UrlGroups(this.http);
  }

  /**
   * Deprecated. Use urlGroups instead.
   *
   * Access the topic API.
   *
   * Create, read, update or delete topics.
   *
   * @see node_modules/@upstash/qstash/docs/examples/url-groups.mdx
   */
  public get topics(): UrlGroups {
    return this.urlGroups;
  }

  /**
   * Access the dlq API.
   *
   * List or remove messages from the DLQ.
   *
   * @see node_modules/@upstash/qstash/docs/examples/dlq.mdx
   */
  public get dlq(): DLQ {
    return new DLQ(this.http);
  }

  /**
   * Access the message API.
   *
   * Read or cancel messages.
   *
   * @see node_modules/@upstash/qstash/docs/examples/messages.mdx
   */
  public get messages(): Messages {
    return new Messages(this.http);
  }

  /**
   * Access the schedule API.
   *
   * Create, read or delete schedules.
   *
   * @see node_modules/@upstash/qstash/docs/examples/schedules.mdx
   */
  public get schedules(): Schedules {
    return new Schedules(this.http);
  }

  /**
   * Access the flow control API.
   *
   * List, get, or reset flow controls.
   *
   * @see node_modules/@upstash/qstash/docs/examples/flow-control.mdx
   */
  public get flowControl(): FlowControlApi {
    return new FlowControlApi(this.http);
  }

  /**
   * Access the workflow API.
   *
   * cancel workflows.
   *
   * @deprecated as of version 2.7.17. Will be removed in qstash-js 3.0.0.
   * Please use @upstash/workflow instead https://github.com/upstash/workflow-js
   * Migration Guide: https://upstash.com/docs/workflow/migration
   */
  public get workflow(): Workflow {
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    return new Workflow(this.http);
  }

  /**
   * Access the queue API.
   *
   * Create, read, update or delete queues.
   *
   * @see node_modules/@upstash/qstash/docs/examples/queues.mdx
   */
  public queue(request?: QueueRequest): Queue {
    return new Queue(this.http, request?.queueName);
  }

  /**
   * Access the Chat API.
   *
   * @deprecated This will be removed in qstash-js 3.0.0. Please use an alternative SDK for interacting with LLMs.
   *
   * Use the create or prompt methods.
   */
  public chat(): Chat {
    return new Chat(this.http, this.token);
  }

  /**
   * Publish a message to a url, url group or api.
   *
   * @see node_modules/@upstash/qstash/docs/examples/publish.mdx
   */
  public async publish<TRequest extends PublishRequest>(
    request: TRequest
  ): Promise<PublishResponse<TRequest>> {
    const headers = wrapWithGlobalHeaders(
      processHeaders(request),
      this.http.headers,
      this.http.telemetryHeaders
    );
    const response = await this.http.request<PublishResponse<TRequest>>({
      path: ["v2", "publish", toDestinationPath(getRequestPath(request))],
      body: request.body,
      headers,
      method: "POST",
    });
    return response;
  }

  /**
   * publishJSON is a utility wrapper around `publish` that automatically serializes the body
   * and sets the `Content-Type` header to `application/json`.
   *
   * @see node_modules/@upstash/qstash/docs/examples/publish.mdx
   */
  public async publishJSON<
    TBody = unknown,
    TRequest extends PublishRequest<TBody> = PublishRequest<TBody>,
  >(request: TRequest): Promise<PublishResponse<TRequest>> {
    //@ts-expect-error caused by undici and bunjs type overlap
    const headers = prefixHeaders(new Headers(request.headers));
    headers.set("Content-Type", "application/json");

    //@ts-expect-error hacky way to get bearer token
    const upstashToken = String(this.http.authorization).split("Bearer ")[1];
    const nonApiRequest = processApi(request, headers, upstashToken);

    // @ts-expect-error it's just internal
    const response = await this.publish<TRequest>({
      ...nonApiRequest,
      body: JSON.stringify(nonApiRequest.body),
    } as PublishRequest);

    return response;
  }

  /**
   * Batch publish messages to QStash.
   *
   * @see node_modules/@upstash/qstash/docs/examples/publish.mdx
   */
  public async batch(request: PublishBatchRequest[]): Promise<PublishResponse<PublishRequest>[]> {
    const messages = [];
    for (const message of request) {
      const headers = wrapWithGlobalHeaders(
        processHeaders(message),
        this.http.headers,
        this.http.telemetryHeaders
      );
      // eslint-disable-next-line @typescript-eslint/ban-ts-comment
      //@ts-ignore Type mismatch TODO: should be checked later
      const headerEntries = Object.fromEntries(headers.entries());

      messages.push({
        destination: getRequestPath(message),
        headers: headerEntries,
        body: message.body,
        ...(message.queueName && { queue: message.queueName }),
      });
    }

    const response = await this.http.request<PublishResponse<PublishRequest>[]>({
      path: ["v2", "batch"],
      body: JSON.stringify(messages),
      headers: {
        "Content-Type": "application/json",
      },
      method: "POST",
    });
    const arrayResposne = Array.isArray(response) ? response : [response];

    return arrayResposne;
  }

  /**
   * Batch publish messages to QStash, serializing each body to JSON.
   *
   * @see node_modules/@upstash/qstash/docs/examples/publish.mdx
   */
  public async batchJSON<
    TBody = unknown,
    TRequest extends PublishBatchRequest<TBody> = PublishBatchRequest<TBody>,
  >(request: TRequest[]): Promise<PublishResponse<TRequest>[]> {
    const batchPayload = request.map((message) => {
      // Copy instead of assigning to `message.body`, so the caller's array is
      // left as it was and calling batchJSON again does not stringify twice.
      const jsonMessage =
        "body" in message
          ? { ...message, body: JSON.stringify(message.body) as unknown as TBody }
          : { ...message };

      //@ts-expect-error hacky way to get bearer token
      const upstashToken = String(this.http.authorization).split("Bearer ")[1];

      //@ts-expect-error caused by undici and bunjs type overlap
      const nonApiMessage = processApi(jsonMessage, new Headers(jsonMessage.headers), upstashToken);

      (nonApiMessage.headers as Headers).set("Content-Type", "application/json");

      return nonApiMessage;
    });

    // Since we are serializing the bodies to JSON, and stringifying,
    //  we can safely cast the request to `PublishRequest`
    const response = await this.batch(batchPayload as PublishRequest[]);
    return response as PublishResponse<TRequest>[];
  }

  /**
   * Retrieve your logs grouped by message.
   *
   * Each message has its metadata (url, headers, body, labels, ...) once, its
   * current `state`, and a `logs` list with only the per-event fields.
   *
   * @example
   * ```ts
   * const { messages, cursor } = await qstash.logs({
   *   groupBy: "messageId",
   *   filter: { state: "FAILED" },
   * })
   * ```
   *
   * @see node_modules/@upstash/qstash/docs/examples/logs.mdx
   */
  public async logs(request: MessageLogsRequest): Promise<GetMessageLogsResponse>;
  /**
   * Retrieve your logs.
   *
   * The logs endpoint is paginated and returns only 100 logs at a time.
   * If you want to receive more logs, you can use the cursor to paginate.
   *
   * The cursor is a unix timestamp with millisecond precision
   *
   * @example
   * ```ts
   * let cursor = Date.now()
   * const logs: Log[] = []
   * while (cursor > 0) {
   *   const res = await qstash.logs({ cursor })
   *   logs.push(...res.logs)
   *   cursor = res.cursor ?? 0
   * }
   * ```
   *
   * @see node_modules/@upstash/qstash/docs/examples/logs.mdx
   */
  public async logs(request?: LogsRequest): Promise<GetLogsResponse>;
  public async logs(
    request: LogsRequest | MessageLogsRequest = {}
  ): Promise<GetLogsResponse | GetMessageLogsResponse> {
    const query = {
      count: request.count,
      ...("messageIds" in request
        ? { messageIds: request.messageIds }
        : { ...renameUrlGroup(request.filter ?? {}), cursor: request.cursor }),
    };

    if (request.groupBy === "messageId") {
      const { cursor, messages } = await this.http.request<GetMessageLogsPayload>({
        path: ["v2", "logs", "messages"],
        method: "GET",
        query,
      });
      return {
        cursor,
        messages: messages.map((message) => ({ ...message, urlGroup: message.topicName })),
      };
    }

    const responsePayload = await this.http.request<GetLogsPayload>({
      path: ["v2", "events"],
      method: "GET",
      query,
    });
    const logs = responsePayload.events.map((event) => ({ ...event, urlGroup: event.topicName }));
    return { cursor: responsePayload.cursor, logs, events: logs };
  }

  /**
   * @deprecated Will be removed in the next major release. Use the `logs` method instead.
   *
   * Retrieve your logs.
   *
   * The logs endpoint is paginated and returns only 100 logs at a time.
   * If you want to receive more logs, you can use the cursor to paginate.
   *
   * The cursor is a unix timestamp with millisecond precision
   *
   * @example
   * ```ts
   * let cursor = Date.now()
   * const logs: Log[] = []
   * while (cursor > 0) {
   *   const res = await qstash.logs({ cursor })
   *   logs.push(...res.logs)
   *   cursor = res.cursor ?? 0
   * }
   * ```
   *
   * @see node_modules/@upstash/qstash/docs/examples/logs.mdx
   */
  public async events(request?: LogsRequest): Promise<GetLogsResponse> {
    return await this.logs(request);
  }
}

export type PublishToApiResponse = {
  messageId: string;
};

export type PublishToUrlResponse = PublishToApiResponse & {
  url: string;
  deduplicated?: boolean;
};

export type PublishToUrlGroupsResponse = PublishToUrlResponse[];

export type PublishResponse<TRequest> = TRequest extends { url: string }
  ? PublishToUrlResponse
  : TRequest extends { urlGroup: string }
    ? PublishToUrlGroupsResponse
    : PublishToApiResponse;
