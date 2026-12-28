# QStash Nuxt Example

This example highlights how one can define an endpoint in Nuxt and make sure that only the requests coming from QStash are accepted.

To see how the endpoint is defined, see the `server/api/endpoint.ts` file.

## Local Development

Install the dependencies:

```bash
npm install
```

Start the [local QStash server](https://upstash.com/docs/qstash/howto/local-development). It prints the credentials to use with it:

```bash
npx @upstash/qstash-cli@latest dev
```

Copy `.env.example` to `.env` and fill in `QSTASH_CURRENT_SIGNING_KEY` and `QSTASH_NEXT_SIGNING_KEY`. For the hosted QStash, find their values in [the Upstash Console](https://console.upstash.com/qstash).

Next, run the app with:

```bash
npm run dev
```

Open http://localhost:3000/api/endpoint. The request does not come from QStash, so it is denied:

```json
{
  "status": 403,
  "body": "`Upstash-Signature` header is missing"
}
```

To check that requests coming from QStash are accepted, publish a message to the endpoint (replace `<QSTASH_TOKEN>` with the token that the local server printed):

```bash
curl -X POST "http://127.0.0.1:8080/v2/publish/http://localhost:3000/api/endpoint" \
  -H "Authorization: Bearer <QSTASH_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"message":"Hello, World!"}'
```

The app logs `Success` when the message is delivered.

### With the hosted QStash

The hosted QStash can't reach `localhost`. Start a tunnel, for example with ngrok:

```bash
ngrok http 3000
```

Then publish to `https://qstash.upstash.io/v2/publish/<NGROK_URL>/api/endpoint` with the token and the signing keys from the console. You can follow the message in the [Upstash Console](https://console.upstash.com/qstash).
