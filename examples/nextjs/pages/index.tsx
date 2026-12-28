import Head from "next/head";
import { useEffect, useState } from "react";
import type { PublishPayload } from "../app/publish/types";

export default function Home() {
  // Generate a random URL when the component mounts
  const [requestCatcherUrl, setRequestCatcherUrl] = useState<string>();
  useEffect(() => {
    const randomNum = Math.floor(Math.random() * 100000);
    setRequestCatcherUrl(`https://qstash-nextjs-${randomNum}.requestcatcher.com`);
  }, []);

  const [messageId, setMessageId] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const handlePublish = async () => {
    setLoading(true);
    setError("");
    setMessageId("");
    try {
      const body: PublishPayload = { url: requestCatcherUrl! };
      const res = await fetch("/publish", { method: "POST", body: JSON.stringify(body) });
      const data = await res.json();
      if (!data.success) throw new Error(data.message);
      setMessageId(data.messageId);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not publish the message");
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="mx-auto max-w-[640px] px-4 py-12">
      <Head>
        <title>QStash with Next.js</title>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
      </Head>

      <h1 className="text-2xl font-semibold">QStash with Next.js</h1>
      <p className="mt-2 text-zinc-600 dark:text-zinc-400">
        Publish a message with QStash and watch it arrive at its destination.
      </p>

      <ol className="mt-8 grid list-inside list-decimal gap-4 rounded-md border border-zinc-300 bg-white p-4 dark:border-zinc-700 dark:bg-zinc-900">
        <li>
          Open the destination, which shows the requests it receives:
          <a
            className="mt-1 block break-all underline underline-offset-4"
            href={requestCatcherUrl}
            target="_blank"
            rel="noreferrer"
          >
            {requestCatcherUrl}
          </a>
        </li>
        <li>
          Publish a message to it:
          <button
            className="mt-2 block rounded-md bg-[#00c98d] px-3 py-2 text-sm font-medium text-zinc-900 disabled:opacity-60"
            disabled={loading}
            onClick={handlePublish}
          >
            {loading ? "Publishing..." : "Publish"}
          </button>
        </li>
      </ol>

      {messageId && (
        <p role="status" className="mt-4 break-all text-sm">
          Published message <code>{messageId}</code>
        </p>
      )}
      {error && (
        <p role="alert" className="mt-4 break-all text-sm text-red-700 dark:text-red-300">
          {error}
        </p>
      )}

      <nav className="mt-8 flex gap-4 text-sm text-zinc-600 dark:text-zinc-400">
        <a
          className="underline underline-offset-4"
          href="https://upstash.com/docs/qstash/overall/getstarted"
        >
          Docs
        </a>
        <a
          className="underline underline-offset-4"
          href="https://github.com/upstash/qstash-js/tree/main/examples/nextjs"
        >
          Source code
        </a>
      </nav>
    </main>
  );
}
