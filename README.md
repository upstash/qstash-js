# Upstash QStash SDK

![npm (scoped)](https://img.shields.io/npm/v/@upstash/qstash)
[![skills.sh](https://skills.sh/b/upstash/skills)](https://skills.sh/upstash/skills/upstash-qstash-js)

> [!NOTE]  
> **This project is in GA Stage.**
> The Upstash Professional Support fully covers this project. It receives regular updates, and bug fixes.
> The Upstash team is committed to maintaining and improving its functionality.

**QStash** is an HTTP based messaging and scheduling solution for serverless and
edge runtimes.

It is 100% built on stateless HTTP requests and designed for:

- Serverless functions (AWS Lambda ...)
- Cloudflare Workers (see
  [the example](https://github.com/upstash/sdk-qstash-ts/tree/main/examples/cloudflare-workers))
- Fastly Compute@Edge
- Next.js, including [edge](https://nextjs.org/docs/api-reference/edge-runtime)
- Deno
- Client side web/mobile applications
- WebAssembly
- and other environments where HTTP is preferred over TCP.

## How does QStash work?

QStash is the message broker between your serverless apps. You send an HTTP
request to QStash, that includes a destination, a payload and optional settings.
We durably store your message and will deliver it to the destination API via
HTTP. In case the destination is not ready to receive the message, we will retry
the message later, to guarentee at-least-once delivery.

## Quick Start

### Install

#### npm

```bash
npm install @upstash/qstash
```

### Get your authorization token

If you are using an AI agent, give it this prompt:

```
Read https://upstash.com/get-started.md and set up Upstash,
then add my QStash token and signing keys to my .env
```

This connects the [Upstash MCP server](https://upstash.com/docs/agent-resources/mcp) and installs the Upstash skills.

To do it by hand instead, go to the [Upstash Console](https://console.upstash.com/qstash) and copy the `QSTASH_TOKEN`. See [Get your QStash Token](https://upstash.com/docs/qstash/overall/getstarted#get-your-qstash-token) in the docs for the steps.

## Basic Usage:

### Publishing a message

```ts
import { Client } from "@upstash/qstash";
/**
 * Import a fetch polyfill only if you are using node prior to v18.
 * This is not necessary for nextjs, deno or cloudflare workers.
 */
import "isomorphic-fetch";

const client = new Client({
  token: "<QSTASH_TOKEN>",
});

const res = await client.publishJSON({
  url: "https://my-api...",
  // or urlGroup: "the name or id of a url group"
  body: {
    hello: "world",
  },
});
console.log(res);
// { messageId: "msg_xxxxxxxxxxxxxxxx" }
```

The token is optional: without it, the client reads `QSTASH_TOKEN` and
`QSTASH_URL` from the environment. You can also create the client from the
environment explicitly:

```ts
const client = Client.fromEnv();
```

### Receiving a message

How to receive a message depends on your http server. The `Receiver.verify`
method should be called by you as the first step in your handler function.

```ts
import { Receiver } from "@upstash/qstash";

const r = new Receiver({
  currentSigningKey: "..",
  nextSigningKey: "..",
});

const isValid = await r.verify({
  /**
   * The signature from the `Upstash-Signature` header.
   *
   * Please note that on some platforms (e.g. Vercel or Netlify) you might
   * receive the header in lower case: `upstash-signature`
   *
   */
  signature: "string";

  /**
   * The raw request body.
   */
  body: "string";
})
```

### Publishing a message to an LLM provider

No need for complicated setup your LLM request. We'll call LLM and schedule it for your serverless needs.

```ts
import { Client, openai } from "@upstash/qstash";

const client = new Client({
  token: "<QSTASH_TOKEN>",
});

const result = await client.publishJSON({
  api: { name: "llm", provider: openai({ token: process.env.OPENAI_API_KEY! }) },
  body: {
    model: "gpt-3.5-turbo",
    messages: [
      {
        role: "user",
        content: "Where is the capital of Turkey?",
      },
    ],
  },
  callback: "https://oz.requestcatcher.com/",
});
```

## Local Development

Set `QSTASH_DEV=true` in your environment variables, and the SDK will download and connect to a local QStash dev server automatically. No tokens or signing keys required: the SDK injects deterministic dev credentials.

```bash .env.local
QSTASH_DEV=true
```

Put it in `.env.local` or `.env.development` rather than `.env`: test runners and CI load `.env` too, and every fresh CI machine then downloads the ~20 MB dev server again.

Alternatively, pass `devMode: true` to explicitly enable dev mode:

```ts
import { Client } from "@upstash/qstash";

const client = new Client({ devMode: true });
```

The same flag works on the receiving side: pass `devMode: true` to `Receiver` or `verifySignature*` to verify signatures with the dev server's keys. Dev mode is automatically a no-op when `NODE_ENV=production`, and logs a warning if it was turned on. Browser and edge runtimes can't start the dev server, so start it yourself there.

### Dev server binary

The SDK runs the first of these it finds:

1. the file `QSTASH_DEV_BINARY` points to
2. the binary of an installed `@upstash/qstash-cli`, then a `qstash` on `PATH`
3. a download, cached per version in `~/.cache/upstash/qstash-server` (Linux, or `$XDG_CACHE_HOME`), `~/Library/Caches/upstash/qstash-server` (macOS) or `%LOCALAPPDATA%\upstash\qstash-server` (Windows). `QSTASH_DEV_CACHE_DIR` (an absolute path) overrides the directory.

A binary found in step 2 is never updated by the SDK, and is skipped if it is too old to have a `qstash version` command: upgrade `@upstash/qstash-cli` to get a newer dev server. On Windows only a CLI installed in the project is found, not a global one.

It looks for a newer dev server at most once a day, and not at all when `CI` is set and a version is already cached. `QSTASH_DEV_VERSION=2.44.2` pins a version and skips step 2.

### CI

Keep the dev server between runs, for example on GitHub Actions:

```yaml
env:
  QSTASH_DEV_VERSION: 2.44.2

steps:
  - uses: actions/cache@v4
    with:
      path: ~/.cache/upstash/qstash-server # Linux runners; see above for macOS and Windows
      key: qstash-dev-server-${{ runner.os }}-${{ runner.arch }}-${{ env.QSTASH_DEV_VERSION }}
```

Or start the dev server from its Docker image before the tests; the SDK reuses a server already listening on `QSTASH_DEV_PORT` (default `8080`):

```bash
docker run -d -p 8080:8080 public.ecr.aws/upstash/qstash:latest qstash dev
```

See [Local Development](https://docs.upstash.com/qstash/howto/local-development) for the full walkthrough, including the `registerQStashDev()` helper for Next.js edge routes.

## Docs

See [the documentation](https://docs.upstash.com/qstash) for details.

The npm package includes documentation in `node_modules/@upstash/qstash/docs/`
and TypeScript source in `node_modules/@upstash/qstash/src/` for offline reference
and coding agents. Start with `docs/overview.mdx`; the SDK entrypoint is
in `src/src/index.ts` and platform adapters are in `src/platforms/`.

## Agent Skills

The [Upstash skills](https://skills.sh/upstash/skills) teach coding agents how to use this SDK and other Upstash products. Install them with:

```bash
npx skills add upstash/skills
```

See the [docs](https://upstash.com/docs/agent-resources/skills) for other ways to install them.

## Telemetry

This sdk sends anonymous telemetry headers to help us improve your experience.
We collect the following:

- SDK version
- Platform (Cloudflare, AWS or Vercel)
- Runtime version (node@18.x)

You can opt out by setting the `UPSTASH_DISABLE_TELEMETRY` environment variable
to any truthy value. Or setting `enableTelemetry: false` in the client options.

```ts
const client = new Client({
  token: "<QSTASH_TOKEN>",
  enableTelemetry: false,
});
```

## Contributing

### Setup

This project requires [Bun](https://bun.sh/) to be installed. Please see the [Bun installation documentation](https://bun.sh/docs/installation) for further instructions.

Once you have cloned the project, you will need to install the dependencies and then you can run the project.

```sh
bun install
bun run build
```

### Testing

To begin testing, environment variables will need to be setup. First, create a `.env` file in the root of the project. [`.env.template`](/.env.template) can be used as a template. Your values can be found in the [Qstash Console](https://console.upstash.com/qstash).

```sh
bun run test
```

### Committing

This project uses [commitlint](https://commitlint.js.org/). When committing, please ensure your commit message is formatted to include an appropriate prefix with the message.

#### Examples

```
fix: typescript bug
feat: use new logger
perf: refactor cache
```

For a full list of options, please see the [`commitlint.config.js`](/commitlint.config.js) file.
