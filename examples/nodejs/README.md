# QStash Node.js Example

Plain Node.js scripts that publish a message with the `Client`, receive it on a local server and check its signature with the `Receiver`.

- `index.js` publishes a message.
- `customHeaders.js` publishes a message with headers that QStash forwards to the receiver.
- `receiver.js` holds the server that verifies the signature.

## Run

```bash
npm install
```

Start the [local QStash server](https://upstash.com/docs/qstash/howto/local-development), then copy `.env.example` to `.env` and fill in the credentials it prints:

```bash
npx @upstash/qstash-cli@latest dev
```

Run the scripts:

```bash
npm start
npm run custom-headers
```

To use the hosted QStash, take the credentials from the [Upstash Console](https://console.upstash.com/qstash), start a tunnel to port 3000 (`ngrok http 3000`) and set `PUBLIC_URL` to its URL.
