# QStash With Next.js

This project is a simple example of how to use QStash with Next.js.

Routes in the project:

- `/api/edge` (pages router)
- `/api/receiver` (pages router)
- `/api/serverless` (pages router)

- `/edge` (app router)
- `/serverless` (app router)
- `/publish` (app router)

On the landing page of the project, you will find an introduction to QStash. You can click a button to call the `/publish` endpoint and observe the requests delivered by QStash.

## Local Development

### 1. Install dependencies

```bash
npm install
```

### 2. Start the local QStash server

```bash
npx @upstash/qstash-cli@latest dev
```

It prints the credentials to use in the next step.

### 3. Set environment variables

Copy `.env.example` to `.env.local` and fill in the values:

```bash
QSTASH_URL=
QSTASH_TOKEN=
QSTASH_CURRENT_SIGNING_KEY=
QSTASH_NEXT_SIGNING_KEY=
```

For the hosted QStash, get these values from the [Upstash Console](https://console.upstash.com/qstash).

### 4. Start the development server

```bash
npm run dev
```

Publish a message to one of the verified endpoints:

```bash
curl -X POST "http://127.0.0.1:8080/v2/publish/http://localhost:3000/api/receiver" \
  -H "Authorization: Bearer <QSTASH_TOKEN>" \
  -d 'Hello, World!'
```

### 5. Use the hosted QStash (optional)

The hosted QStash can't reach `localhost`. You can use a tool like [ngrok](https://ngrok.com/) to create a tunnel to it:

```bash
ngrok http 3000
```

Then go to the Upstash Console and publish a message to `<ngrok-url>/api/receiver`.
