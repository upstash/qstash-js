/* eslint-disable @typescript-eslint/no-deprecated */
/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { describe, expect, test } from "bun:test";
import { Client } from "./client";
import type { GetLogsResponse, GetMessageLogsResponse } from "./client";
import type { MessageLog } from "./types";
import { MOCK_QSTASH_SERVER_URL, mockQStashServer } from "./workflow/test-utils";
import { eventually } from "./test-utils";

describe("logs", () => {
  test(
    "should filter logs by label",
    async () => {
      const label = `label-${Date.now()}`;
      await client.publish({ url: "https://example.com", body: "log-label-test", label });
      // Wait for log to be available

      await eventually(
        async () => {
          const result = await client.logs({
            filter: {
              label,
            },
          });
          expect(result.logs.length).toBeGreaterThan(0);
          expect(result.logs[0].label).toBe(label);
        },
        {
          timeout: 20_000,
          interval: 1000,
        }
      );
    },
    {
      timeout: 30_000,
    }
  );
  const client = new Client({ token: process.env.QSTASH_TOKEN! });

  test(
    "should round-trip multiple labels (label first, labels all)",
    async () => {
      const labelOne = `multi-a-${Date.now()}`;
      const labelTwo = `multi-b-${Date.now()}`;

      const { messageId } = await client.publish({
        url: "https://example.com",
        body: "log-multi-label-test",
        label: [labelOne, labelTwo],
      });

      await eventually(
        async () => {
          const result = await client.logs({ filter: { label: [labelOne, labelTwo] } });
          const log = result.logs.find((l) => l.messageId === messageId);
          expect(log).toBeDefined();
          // legacy `label` carries only the first label
          expect(log!.label).toBe(labelOne);
          // new `labels` carries all of them
          expect(log!.labels).toEqual([labelOne, labelTwo]);
        },
        { timeout: 20_000, interval: 1000 }
      );
    },
    { timeout: 30_000 }
  );

  test(
    "should filter logs by multiple labels (OR semantics)",
    async () => {
      const labelA = `or-a-${Date.now()}`;
      const labelB = `or-b-${Date.now()}`;
      const labelC = `or-c-${Date.now()}`;

      // msg1: [A, B], msg2: [B, C], msg3: [C]
      const { messageId: messageAB } = await client.publish({
        url: "https://example.com",
        body: "or-1",
        label: [labelA, labelB],
      });
      const { messageId: messageBC } = await client.publish({
        url: "https://example.com",
        body: "or-2",
        label: [labelB, labelC],
      });
      const { messageId: messageC } = await client.publish({
        url: "https://example.com",
        body: "or-3",
        label: labelC,
      });

      // filtering by [A, B] should match msgAB and msgBC (both share a label)
      // but NOT msgC.
      await eventually(
        async () => {
          const result = await client.logs({ filter: { label: [labelA, labelB] } });
          const ids = new Set(result.logs.map((l) => l.messageId));
          expect(ids.has(messageAB)).toBe(true);
          expect(ids.has(messageBC)).toBe(true);
          expect(ids.has(messageC)).toBe(false);
        },
        { timeout: 20_000, interval: 1000 }
      );
    },
    { timeout: 30_000 }
  );

  test(
    "should filter logs by multiple urls (OR semantics)",
    async () => {
      const stamp = Date.now();
      const urlA = `https://example.com/log-url-a-${stamp}`;
      const urlB = `https://example.com/log-url-b-${stamp}`;
      const urlC = `https://example.com/log-url-c-${stamp}`;

      const { messageId: idA } = await client.publish({ url: urlA, body: "url-or-a" });
      const { messageId: idB } = await client.publish({ url: urlB, body: "url-or-b" });
      const { messageId: idC } = await client.publish({ url: urlC, body: "url-or-c" });

      // filtering by [A, B] should match A and B but NOT C.
      await eventually(
        async () => {
          const result = await client.logs({ filter: { url: [urlA, urlB] } });
          const ids = new Set(result.logs.map((l) => l.messageId));
          expect(ids.has(idA)).toBe(true);
          expect(ids.has(idB)).toBe(true);
          expect(ids.has(idC)).toBe(false);
        },
        { interval: 1000 }
      );
    },
    { timeout: 15_000 }
  );

  test(
    "should filter logs by destination host and path",
    async () => {
      const stamp = Date.now();
      const comPath = `/log-host-com-${stamp}`;
      const orgPath = `/log-host-org-${stamp}`;

      const { messageId: comId } = await client.publish({
        url: `https://example.com${comPath}`,
        body: "host-com",
      });
      const { messageId: orgId } = await client.publish({
        url: `https://example.org${orgPath}`,
        body: "host-org",
      });

      // host discriminates: filtering host example.org excludes the example.com message.
      await eventually(
        async () => {
          const byHost = await client.logs({ filter: { host: "example.org" } });
          const ids = new Set(byHost.logs.map((l) => l.messageId));
          expect(ids.has(orgId)).toBe(true);
          expect(ids.has(comId)).toBe(false);
        },
        { interval: 1000 }
      );

      // path discriminates: filtering the unique example.com path excludes the example.org message.
      await eventually(
        async () => {
          const byPath = await client.logs({ filter: { path: comPath } });
          const ids = new Set(byPath.logs.map((l) => l.messageId));
          expect(ids.has(comId)).toBe(true);
          expect(ids.has(orgId)).toBe(false);
        },
        { interval: 1000 }
      );
    },
    { timeout: 15_000 }
  );

  test("should use cursor", async () => {
    await client.logs({
      filter: {
        count: 1,
      },
    });
  });

  test("should have the logs field in the response", async () => {
    const result = await client.logs({
      filter: {
        count: 1,
      },
    });

    expect(result.logs).toBeDefined();
    expect(Array.isArray(result.logs)).toBe(true);
  });

  test(
    "should return undefined cursor on last page, not empty string",
    async () => {
      const result = await client.logs({
        filter: {
          label: `non-existent-label-${Date.now()}`,
        },
      });

      expect(result.cursor).toBeUndefined();
    },
    { timeout: 30_000 }
  );
});

describe("logs - mocked filter url shape", () => {
  const token = "mock-token";

  test("keeps the filter and cursor when messageIds is undefined", async () => {
    const client = new Client({ token, baseUrl: MOCK_QSTASH_SERVER_URL });
    await mockQStashServer({
      execute: () =>
        client.logs({ messageIds: undefined, filter: { label: "agent" }, cursor: "123" }),
      responseFields: { body: { events: [] }, status: 200 },
      receivesRequest: {
        method: "GET",
        token,
        url: `${MOCK_QSTASH_SERVER_URL}/v2/events?label=agent&cursor=123`,
      },
    });
  });

  test("should send a single label as a single query param", async () => {
    const client = new Client({ token, baseUrl: MOCK_QSTASH_SERVER_URL });
    await mockQStashServer({
      execute: async () => {
        await client.logs({ filter: { label: "label-1" } });
      },
      responseFields: { body: { events: [] }, status: 200 },
      receivesRequest: {
        method: "GET",
        token,
        url: `${MOCK_QSTASH_SERVER_URL}/v2/events?label=label-1`,
      },
      validateRequest: (request) => {
        expect(new URL(request.url).searchParams.getAll("label")).toEqual(["label-1"]);
      },
    });
  });

  test("should send multiple labels as repeated query params (OR semantics)", async () => {
    const client = new Client({ token, baseUrl: MOCK_QSTASH_SERVER_URL });
    await mockQStashServer({
      execute: async () => {
        await client.logs({ filter: { label: ["label-1", "label-2"] } });
      },
      responseFields: { body: { events: [] }, status: 200 },
      receivesRequest: {
        method: "GET",
        token,
        url: `${MOCK_QSTASH_SERVER_URL}/v2/events?label=label-1&label=label-2`,
      },
      validateRequest: (request) => {
        expect(new URL(request.url).searchParams.getAll("label")).toEqual(["label-1", "label-2"]);
      },
    });
  });

  test("should send multi-value url and host/path filters as repeated query params", async () => {
    const client = new Client({ token, baseUrl: MOCK_QSTASH_SERVER_URL });
    await mockQStashServer({
      execute: async () => {
        await client.logs({
          filter: {
            url: ["https://a.com", "https://b.com"],
            host: ["a.com", "b.com"],
            path: "/webhook",
          },
        });
      },
      responseFields: { body: { events: [] }, status: 200 },
      receivesRequest: {
        method: "GET",
        token,
        url: `${MOCK_QSTASH_SERVER_URL}/v2/events?url=${encodeURIComponent("https://a.com")}&url=${encodeURIComponent("https://b.com")}&host=a.com&host=b.com&path=%2Fwebhook`,
      },
      validateRequest: (request) => {
        const parameters = new URL(request.url).searchParams;
        expect(parameters.getAll("url")).toEqual(["https://a.com", "https://b.com"]);
        expect(parameters.getAll("host")).toEqual(["a.com", "b.com"]);
        expect(parameters.getAll("path")).toEqual(["/webhook"]);
      },
    });
  });
});

describe("events (deprecated)", () => {
  const client = new Client({ token: process.env.QSTASH_TOKEN! });

  test("should use cursor", async () => {
    await client.events({
      filter: {
        count: 1,
      },
    });
  });

  test("should have the events field in the response", async () => {
    const result = await client.events({
      filter: {
        count: 1,
      },
    });

    expect(result.events).toBeDefined();
    expect(Array.isArray(result.events)).toBe(true);
  });
});

describe("logs grouped by message", () => {
  const client = new Client({ token: process.env.QSTASH_TOKEN! });

  test(
    "should return the message once with its logs",
    async () => {
      const label = `logs-messages-${Date.now()}`;
      const { messageId } = await client.publish({
        url: "https://example.com",
        body: "logs-messages-test",
        label,
      });

      await eventually(
        async () => {
          const result = await client.logs({ groupBy: "messageId", filter: { label } });
          expect(result.messages.length).toBe(1);
          const message = result.messages[0];
          expect(message.messageId).toBe(messageId);
          expect(message.url).toBe("https://example.com");
          expect(message.labels).toEqual([label]);
          expect(message.logs.length).toBeGreaterThan(0);
          expect(message.logs[0]).not.toHaveProperty("url");
          expect(message.logs[0]).not.toHaveProperty("messageId");
          expect(message.state).toBeDefined();
        },
        { timeout: 20_000, interval: 1000 }
      );
    },
    { timeout: 30_000 }
  );
});

describe("logs grouped by message - mocked", () => {
  const token = "mock-token";

  test("should call /v2/logs/messages with the logs filters", async () => {
    const client = new Client({ token, baseUrl: MOCK_QSTASH_SERVER_URL });
    await mockQStashServer({
      execute: async () => {
        await client.logs({
          groupBy: "messageId",
          filter: { urlGroup: "group", label: ["a", "b"], state: "FAILED" },
          cursor: "123",
          count: 5,
        });
      },
      responseFields: { body: { messages: [] }, status: 200 },
      receivesRequest: {
        method: "GET",
        token,
        url: `${MOCK_QSTASH_SERVER_URL}/v2/logs/messages?count=5&label=a&label=b&state=FAILED&topicName=group&cursor=123`,
      },
      validateRequest: (request) => {
        const parameters = new URL(request.url).searchParams;
        expect(parameters.get("topicName")).toBe("group");
        expect(parameters.getAll("label")).toEqual(["a", "b"]);
        expect(parameters.has("groupBy")).toBe(false);
      },
    });
  });

  test("should send messageIds as repeated query params", async () => {
    const client = new Client({ token, baseUrl: MOCK_QSTASH_SERVER_URL });
    await mockQStashServer({
      execute: async () => {
        await client.logs({ groupBy: "messageId", messageIds: ["id-1", "id-2"] });
      },
      responseFields: { body: { messages: [] }, status: 200 },
      receivesRequest: {
        method: "GET",
        token,
        url: `${MOCK_QSTASH_SERVER_URL}/v2/logs/messages?messageIds=id-1&messageIds=id-2`,
      },
    });
  });

  test("should parse messages and map topicName to urlGroup", async () => {
    const client = new Client({ token, baseUrl: MOCK_QSTASH_SERVER_URL });
    const message: MessageLog = {
      messageId: "msg-1",
      url: "https://example.com",
      topicName: "group",
      header: { "Content-Type": ["text/plain"] },
      body: "aGVsbG8=",
      method: "POST",
      labels: ["a"],
      state: "DELIVERED",
      logs: [
        { time: 1, state: "CREATED" },
        { time: 2, state: "ACTIVE" },
        { time: 3, state: "DELIVERED", responseStatus: 200, duration: 12 },
      ],
    };
    let result: GetMessageLogsResponse | undefined;
    await mockQStashServer({
      execute: async () => {
        result = await client.logs({ groupBy: "messageId" });
      },
      responseFields: { body: { cursor: "next", messages: [message] }, status: 200 },
      receivesRequest: {
        method: "GET",
        token,
        url: `${MOCK_QSTASH_SERVER_URL}/v2/logs/messages`,
      },
    });
    expect(result).toEqual({ cursor: "next", messages: [{ ...message, urlGroup: "group" }] });
  });

  test("should pick the response type from groupBy", () => {
    const client = new Client({ token, baseUrl: MOCK_QSTASH_SERVER_URL });

    // Never called: `tsc` checks these, there is nothing to run.
    const typeChecks = async () => {
      const flat: GetLogsResponse = await client.logs({ count: 1 });
      const grouped: GetMessageLogsResponse = await client.logs({ groupBy: "messageId" });

      // @ts-expect-error the flat response has no messages
      expect(flat.messages);
      // @ts-expect-error the grouped response has no top-level logs
      expect(grouped.logs);
      // @ts-expect-error only "messageId" is supported
      await client.logs({ groupBy: "url" });
    };
    expect(typeChecks).toBeFunction();
  });
});
