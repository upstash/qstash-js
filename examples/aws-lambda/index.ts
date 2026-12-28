import type { APIGatewayProxyEvent, APIGatewayProxyResult, Context } from "aws-lambda";

import { Receiver } from "@upstash/qstash";

const receiver = new Receiver({
  currentSigningKey: process.env.QSTASH_CURRENT_SIGNING_KEY,
  nextSigningKey: process.env.QSTASH_NEXT_SIGNING_KEY,
});

export const handler = async (
  event: APIGatewayProxyEvent,
  _context: Context
): Promise<APIGatewayProxyResult> => {
  const signature = event.headers["upstash-signature"] ?? event.headers["Upstash-Signature"];
  if (!signature) {
    return { statusCode: 401, body: "Upstash-Signature header is missing" };
  }

  const body = event.isBase64Encoded
    ? Buffer.from(event.body ?? "", "base64").toString("utf8")
    : (event.body ?? "");

  try {
    await receiver.verify({
      signature,
      body,
      // Must equal the URL the message was published to. Publish to the function URL without its
      // trailing slash, or add the path here.
      url: `https://${event.requestContext.domainName}`,
    });
  } catch (error) {
    // `verify` throws when the signature is invalid or expired
    console.error("Invalid signature:", error);
    return { statusCode: 401, body: "Invalid signature" };
  }

  // Add your business logic here
  console.log("Received a message from QStash:", body);

  return {
    statusCode: 200,
    body: "OK",
  };
};
