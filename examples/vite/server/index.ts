import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Client, Receiver } from "@upstash/qstash";
import { Hono } from "hono";

for (const name of ["QSTASH_TOKEN", "QSTASH_CURRENT_SIGNING_KEY", "QSTASH_NEXT_SIGNING_KEY"]) {
  if (!process.env[name]) {
    console.error(`${name} is missing. Copy .env.example to .env and fill it in.`);
    process.exit(1);
  }
}

const port = Number(process.env.PORT ?? 3000);
const receiveUrl = new URL("/api/receive", process.env.PUBLIC_URL ?? `http://localhost:${port}`).href;

// Both read their credentials from the environment. They never reach the browser.
const client = new Client();
const receiver = new Receiver();

export type Message = { id: string; text: string; delivered: boolean };

// Kept in memory to keep the example small. Use a database in a real app.
const messages = new Map<string, Message>();

const remember = (message: Message) => {
  messages.set(message.id, message);
  if (messages.size > 20) messages.delete(messages.keys().next().value!);
};

const app = new Hono();

// Called by the browser. Anyone who can reach this endpoint can publish with your token,
// so add authentication and rate limiting in a real app.
app.post("/api/publish", async (c) => {
  const { text } = await c.req.json<{ text?: unknown }>().catch(() => ({ text: undefined }));
  if (typeof text !== "string" || !text.trim() || text.length > 200) {
    return c.json({ error: "text must have 1 to 200 characters" }, 400);
  }

  try {
    const { messageId } = await client.publishJSON({ url: receiveUrl, body: { text } });
    // QStash can deliver the message before this line runs
    if (!messages.has(messageId)) remember({ id: messageId, text, delivered: false });
    return c.json({ messageId });
  } catch (error) {
    console.error("Publish failed:", error);
    return c.json({ error: "Could not publish the message, see the server logs" }, 502);
  }
});

// Called by QStash
app.post("/api/receive", async (c) => {
  const body = await c.req.text();

  try {
    await receiver.verify({
      signature: c.req.header("Upstash-Signature") ?? "",
      body,
      url: receiveUrl,
    });
  } catch {
    return c.text("Invalid signature", 401);
  }

  const { text } = JSON.parse(body) as { text: string };
  remember({ id: c.req.header("Upstash-Message-Id")!, text, delivered: true });
  return c.text("OK");
});

app.get("/api/messages", (c) => c.json([...messages.values()].reverse()));

// The built frontend, only there after `npm run build`
app.use(serveStatic({ root: "./dist" }));

const server = serve({ fetch: app.fetch, port }, () => {
  console.log(`Server listening on http://localhost:${port}, QStash delivers to ${receiveUrl}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => server.close(() => process.exit(0)));
}
