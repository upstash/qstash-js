const { Client } = require("@upstash/qstash");
const { receiveMessage } = require("./receiver");

async function main() {
  // Reads QSTASH_TOKEN and QSTASH_URL from the environment
  const client = new Client();

  const message = await receiveMessage(async (url) => {
    const res = await client.publish({
      url,
      body: "Hello World",
    });
    console.log("Published:", res);
  });

  console.log("Received with a valid signature:", message.body);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
