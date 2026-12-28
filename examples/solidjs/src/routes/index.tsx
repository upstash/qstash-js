import { createSignal, Show } from "solid-js";

// Hardcoded URL and payload
const url = "/api";
const payload = { key: "value" };

export default function Home() {
  const [result, setResult] = createSignal("");
  const [loading, setLoading] = createSignal(false);

  const sendRequest = async () => {
    setLoading(true);
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      setResult(`${response.status} ${await response.text()}`);
    } catch (error) {
      setResult(`Error: ${error instanceof Error ? error.message : error}`);
    } finally {
      setLoading(false);
    }
  };

  return (
    <main class="mx-auto max-w-160 px-4 py-12">
      <h1 class="text-2xl font-semibold">QStash with SolidStart</h1>
      <p class="mt-2 text-zinc-600 dark:text-zinc-400">
        The endpoint at <code>/api</code> only accepts requests signed by QStash. Send one without a
        signature to see it being denied.
      </p>

      <button
        class="mt-8 rounded-md bg-[#00c98d] px-3 py-2 text-sm font-medium text-zinc-900 disabled:opacity-60"
        disabled={loading()}
        onClick={sendRequest}
      >
        {loading() ? "Sending..." : "Send request"}
      </button>

      <Show when={result()}>
        <h2 class="mt-8 font-semibold">Response</h2>
        <pre
          role="status"
          class="mt-2 whitespace-pre-wrap break-words rounded-md border border-zinc-300 bg-white p-4 text-sm dark:border-zinc-700 dark:bg-zinc-900"
        >
          {result()}
        </pre>
      </Show>
    </main>
  );
}
