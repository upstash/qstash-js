const { Client } = require("@upstash/qstash");
const { receiveMessage } = require("./receiver");

async function main() {
  // Reads QSTASH_TOKEN and QSTASH_URL from the environment
  const client = new Client();

  const message = await receiveMessage(async (url) => {
    const res = await client.publish({
      url,
      body: "Hello World",
      headers: {
        "Upstash-Forward-Custom-Header-1": "Value 1", // Handle already prefixed headers
        "Custom-Header-2": "Value 2", // Handle non-prefixed headers
      },
    });
    console.log("Published:", res);
  });

  console.log("Received with a valid signature:", message.body);
  console.log({
    "custom-header-1": message.headers["custom-header-1"],
    "custom-header-2": message.headers["custom-header-2"],
  });
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
