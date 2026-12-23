import type { Duration } from "./duration";

export type State =
  | "CREATED"
  | "ACTIVE"
  | "DELIVERED"
  | "ERROR"
  | "RETRY"
  | "FAILED"
  | "CANCEL_REQUESTED"
  | "CANCELED"
  | "IN_PROGRESS";

export type HTTPMethods = "GET" | "POST" | "PUT" | "DELETE" | "PATCH";

/**
 * @see node_modules/@upstash/qstash/docs/examples/logs.mdx
 */
export type Log = {
  time: number;
  state: State;
  messageId: string;
  nextDeliveryTime?: number;
  error?: string;
  url: string;
  urlGroup?: string;
  topicName?: string;
  endpointName?: string;
  header?: Record<string, string>;
  body?: string; // base64 encoded
  /**
   * Label of the message.
   *
   * @deprecated Use `labels` instead. When a message has multiple labels, this
   *   field only contains the first one.
   */
  label?: string;
  /**
   * Labels attached to the message.
   *
   * A message can have multiple labels when published with `label: string[]`.
   */
  labels?: string[];
};

/**
 * Deprecated. Use the `Log` type instead.
 *
 * @deprecated
 */
export type Event = Log;

export type LogPayload = Omit<Log, "urlGroup"> & { topicName: string };

/**
 * Deprecated. Use the `LogPayload` type instead.
 *
 * @deprecated
 */
export type EventPayload = LogPayload;

export type GetLogsPayload = {
  cursor?: string;
  events: LogPayload[];
};

/**
 * Deprecated. use the `GetLogsPayload` type instead.
 *
 * @deprecated
 */
export type GetEventsPayload = GetLogsPayload;

/**
 * One event in the life of a message, as returned by `client.logs({ groupBy: "messageId" })`.
 *
 * Holds only what changes from event to event; the message itself is on `MessageLog`.
 */
export type MessageLogEntry = {
  time: number;
  state: State;
  error?: string;
  nextDeliveryTime?: number;
  responseStatus?: number;
  /** Base64 encoded response body. */
  responseBody?: string;
  responseHeaders?: Record<string, string[]>;
  /** Duration of the delivery attempt in milliseconds. */
  duration?: number;
  /** Set only when it differs from the message's `callerIp`, e.g. the client that canceled it. */
  callerIp?: string;
};

/**
 * A message and its logs, as returned by `client.logs({ groupBy: "messageId" })`.
 */
export type MessageLog = {
  messageId: string;
  /** The state of the message, worked out from its logs. */
  state: State;
  /** The logs of the message, without the message metadata. */
  logs: MessageLogEntry[];
  url: string;
  urlGroup?: string;
  topicName?: string;
  endpointName?: string;
  scheduleId?: string;
  queueName?: string;
  dlqId?: string;
  header?: Record<string, string[]>;
  body?: string; // base64 encoded
  method?: HTTPMethods;
  timeout?: number;
  maxRetries?: number;
  retryDelayExpr?: string;
  callback?: string;
  callbackHeaders?: Record<string, string[]>;
  failureCallback?: string;
  failureCallbackHeaders?: Record<string, string[]>;
  flowControlKey?: string;
  rate?: number;
  period?: number;
  parallelism?: number;
  /**
   * @deprecated Use `labels` instead. When a message has multiple labels, this
   *   field only contains the first one.
   */
  label?: string;
  labels?: string[];
  callerIp?: string;
  redactFields?: string[];
  host?: string;
  path?: string;
};

export type GetMessageLogsPayload = {
  cursor?: string;
  messages: Omit<MessageLog, "urlGroup">[];
};

export type WithCursor<T> = T & { cursor?: number };

export type BodyInit = Blob | FormData | URLSearchParams | ReadableStream<Uint8Array> | string;
export type HeadersInit =
  | Headers
  | Record<string, string>
  | [string, string][]
  | IterableIterator<[string, string]>;

export type RequestOptions = RequestInit & { backend?: string };

export type ChatRateLimit = {
  "limit-requests": string | null;
  "limit-tokens": string | null;
  "remaining-requests": string | null;
  "remaining-tokens": string | null;
  "reset-requests": string | null;
  "reset-tokens": string | null;
};

export type RateLimit = {
  limit: string | null;
  remaining: string | null;
  reset: string | null;
};

/**
 * Limits how many deliveries per key run at once; it does not preserve publish order. For
 * FIFO per key, enqueue to a queue with parallelism 1.
 *
 * @see node_modules/@upstash/qstash/docs/examples/flow-control.mdx
 */
export type FlowControl = {
  /**
   * flow control key
   *
   * Only letters, digits, "-", "_" and "." are allowed.
   */
  key: string;
} & (
  | {
      /**
       * number of requests which can be active with the same flow control key
       */
      parallelism: number;
      /**
       * number of requests to activate per second with the same flow control key
       *
       * @deprecated use rate instead
       */
      ratePerSecond?: number;
      /**
       * number of requests to activate within the period with the same flow control key.
       *
       * Default period is a second.
       */
      rate?: number;
      /**
       * The time interval for the `rate` limit.
       *
       * For example, if `rate` is 10 and `period` is "1s" (or 1), then 10 requests can be activated per second.
       * If `rate` is 5 and `period` is "1m" (or 60), then 5 requests can be activated per minute.
       *
       * Defaults to "1s" (one second) if not specified.
       *
       * Can be specified as a number (in seconds) or a duration string (e.g., "10s", "5m", "1h", "2d").
       */
      period?: Duration | number;
    }
  | {
      /**
       * number of requests which can be active with the same flow control key
       */
      parallelism?: number;
      /**
       * number of requests to activate per second with the same flow control key
       *
       * @deprecated use rate instead
       */
      ratePerSecond: number;
      /**
       * number of requests to activate within the period with the same flow control key.
       * Default period is a second.
       */
      rate?: number;
      /**
       * The time interval for the `rate` limit.
       *
       * For example, if `rate` is 10 and `period` is "1s" (or 1), then 10 requests can be activated per second.
       * If `rate` is 5 and `period` is "1m" (or 60), then 5 requests can be activated per minute.
       *
       * Defaults to "1s" (one second) if not specified.
       *
       * Can be specified as a number (in seconds) or a duration string (e.g., "10s", "5m", "1h", "2d").
       */
      period?: Duration | number;
    }
  | {
      /**
       * number of requests which can be active with the same flow control key
       */
      parallelism?: number;
      /**
       * number of requests to activate per second with the same flow control key
       *
       * @deprecated use rate instead
       */
      ratePerSecond?: number;
      /**
       * number of requests to activate within the period with the same flow control key.
       * Default period is a second.
       */
      rate: number;
      /**
       * The time interval for the `rate` limit.
       *
       * For example, if `rate` is 10 and `period` is "1s" (or 1), then 10 requests can be activated per second.
       * If `rate` is 5 and `period` is "1m" (or 60), then 5 requests can be activated per minute.
       *
       * Defaults to "1s" (one second) if not specified.
       *
       * Can be specified as a number (in seconds) or a duration string (e.g., "10s", "5m", "1h", "2d").
       */
      period?: Duration | number;
    }
);
