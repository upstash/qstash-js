# QStash Vite Example

This example shows how to use QStash from a Vite app. The React frontend calls a small [Hono](https://hono.dev) server, the server publishes a message to QStash, and QStash delivers it back to an endpoint that verifies the signature.

The QStash token and signing keys stay on the server. Don't publish from the browser, and don't give these variables a `VITE_` prefix: Vite puts such variables in the bundle that everyone can download.

- `server/index.ts` has the `/api/publish`, `/api/receive` and `/api/messages` endpoints.
- `src/App.tsx` is the frontend.

## Local Development

Install the dependencies (Node.js 22.12 or later):

```bash
npm install
```

Start the [local QStash server](https://upstash.com/docs/qstash/howto/local-development). It prints the credentials to use with it:

```bash
npx @upstash/qstash-cli@latest dev
```

Copy `.env.example` to `.env`, fill in the credentials and start the app:

```bash
npm run dev
```

Open http://localhost:5173 and publish a message. It shows up as queued and turns to delivered when QStash calls the server.

## Production

`npm run build` builds the frontend and `npm start` serves it together with the API on port 3000.

Use the credentials from the [Upstash Console](https://console.upstash.com/qstash) and set `PUBLIC_URL` to the public URL of the server. To try the hosted QStash from your machine, start a tunnel (`ngrok http 3000`) and set `PUBLIC_URL` to its URL.
