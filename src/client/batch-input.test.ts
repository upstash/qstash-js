import { afterEach, describe, expect, mock, test } from "bun:test";
import { Client, type PublishBatchRequest } from "./client";
import { QstashError } from "./error";

const originalFetch = globalThis.fetch;
const makeClient = () =>
  new Client({
    baseUrl: "https://qstash.example.invalid",
    token: "test-token",
    devMode: false,
    enableTelemetry: false,
  });

describe("batch input", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("sends literal strings, empty strings, and no body without changing them", async () => {
    const fetch = mock((_url: string, _init?: RequestInit) =>
      Promise.resolve(Response.json([{ messageId: "msg_1" }]))
    );
    globalThis.fetch = fetch as unknown as typeof globalThis.fetch;
    const url = "https://destination.example.invalid/hook";
    const requests = [{ url, body: "amount=42&description=café" }, { url, body: "" }, { url }];

    await makeClient().batch(requests);

    const [endpoint, request] = fetch.mock.calls[0];
    expect(endpoint).toBe("https://qstash.example.invalid/v2/batch");
    expect(
      (JSON.parse(request?.body as string) as { body?: string }[]).map(({ body }) => body)
    ).toEqual(["amount=42&description=café", "", undefined]);
  });

  test.each([
    new Blob(["original text"]),
    new URLSearchParams({ name: "café" }),
    new FormData(),
    new ReadableStream<Uint8Array>(),
  ])("rejects non-string body before sending any batch messages (%p)", async (body) => {
    const fetch = mock(() => Promise.resolve(Response.json([{ messageId: "msg_1" }])));
    globalThis.fetch = fetch as unknown as typeof globalThis.fetch;
    const url = "https://destination.example.invalid/hook";

    // Also cover JavaScript callers that do not go through the TypeScript checker.
    const requests = [
      { url, body: "valid message" },
      { url, body },
    ];
    const request = makeClient().batch(requests as unknown as PublishBatchRequest[]);

    const error: unknown = await request.catch((error: unknown) => error);
    expect(error).toBeInstanceOf(QstashError);
    expect(error instanceof QstashError ? error.message : "").toContain(
      "Batch message body must be a string"
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  test("batchJSON keeps the queue and serializes the body exactly once", async () => {
    const fetch = mock((_url: string, _init?: RequestInit) =>
      Promise.resolve(Response.json([{ messageId: "msg_1" }]))
    );
    globalThis.fetch = fetch as unknown as typeof globalThis.fetch;
    const url = "https://destination.example.invalid/hook";

    await makeClient().batchJSON([{ url, queueName: "demo", body: { amount: 42 } }]);

    const [, request] = fetch.mock.calls[0];
    expect(JSON.parse(request?.body as string)).toEqual([
      {
        destination: url,
        queue: "demo",
        body: '{"amount":42}',
        headers: { "content-type": "application/json", "upstash-method": "POST" },
      },
    ]);
  });
});
