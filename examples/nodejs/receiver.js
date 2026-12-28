const { createServer } = require("node:http");
const { Receiver } = require("@upstash/qstash");

const PORT = Number(process.env.PORT ?? 3000);

// The URL QStash delivers to. localhost only works with the local QStash server,
// set PUBLIC_URL to a tunnel (e.g. ngrok) when you use the hosted one.
const publicUrl = process.env.PUBLIC_URL ?? `http://localhost:${PORT}`;

// Reads QSTASH_CURRENT_SIGNING_KEY and QSTASH_NEXT_SIGNING_KEY from the environment
const receiver = new Receiver();

/**
 * Starts a server, calls `publish` and resolves with the first message QStash
 * delivers with a valid signature.
 */
async function receiveMessage(publish) {
  const { promise, resolve, reject } = Promise.withResolvers();

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8");

    try {
      await receiver.verify({
        signature: req.headers["upstash-signature"] ?? "",
        body,
        url: publicUrl,
      });
    } catch (error) {
      console.error("Rejected a request with an invalid signature:", error.message);
      res.writeHead(401).end("Invalid signature");
      return;
    }

    res.writeHead(200).end("OK");
    resolve({ headers: req.headers, body });
  });
  server.on("error", reject);

  const timeout = setTimeout(
    () => reject(new Error(`No message arrived at ${publicUrl} within 30 seconds`)),
    30_000
  );

  try {
    await new Promise((listening) => server.listen(PORT, listening));
    await publish(publicUrl);
    return await promise;
  } finally {
    clearTimeout(timeout);
    server.close();
  }
}

module.exports = { receiveMessage };
