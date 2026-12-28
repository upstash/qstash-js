import { Receiver } from "@upstash/qstash";

export type Env = {
  QSTASH_CURRENT_SIGNING_KEY: string;
  QSTASH_NEXT_SIGNING_KEY: string;
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const c = new Receiver({
      currentSigningKey: env.QSTASH_CURRENT_SIGNING_KEY,
      nextSigningKey: env.QSTASH_NEXT_SIGNING_KEY,
    });

    const body = await request.text();

    if (!request.headers.has("Upstash-Signature")) {
      return new Response("Missing Upstash-Signature header", { status: 401 });
    }

    try {
      await c.verify({
        signature: request.headers.get("Upstash-Signature")!,
        body,
      });
    } catch (error) {
      // `verify` throws when the signature is invalid or expired
      console.error("Invalid signature:", error);
      return new Response("Invalid signature", { status: 401 });
    }

    return new Response("Hello World!");
  },
};
