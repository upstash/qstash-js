import { useEffect, useState, type FormEvent } from "react";
import type { Message } from "../server/index";

export function App() {
  const [text, setText] = useState("Hello from Vite");
  const [messages, setMessages] = useState<Message[]>([]);
  const [error, setError] = useState("");
  const [publishing, setPublishing] = useState(false);

  const refresh = async () => {
    const res = await fetch("/api/messages");
    if (res.ok) setMessages(await res.json());
  };

  useEffect(() => {
    const poll = () => refresh().catch(() => {});
    poll();
    const interval = setInterval(poll, 1000);
    return () => clearInterval(interval);
  }, []);

  const publish = async (event: FormEvent) => {
    event.preventDefault();
    setPublishing(true);
    setError("");
    try {
      const res = await fetch("/api/publish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? `Request failed with status ${res.status}`);
      }
      await refresh();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Something went wrong");
    } finally {
      setPublishing(false);
    }
  };

  return (
    <main>
      <h1>QStash with Vite</h1>
      <p className="muted">
        The server publishes your message to QStash, which delivers it back to a signed endpoint.
      </p>

      <form onSubmit={publish}>
        <label htmlFor="text">Message</label>
        <div className="row">
          <input
            id="text"
            value={text}
            maxLength={200}
            required
            onChange={(event) => setText(event.target.value)}
          />
          <button disabled={publishing}>{publishing ? "Publishing..." : "Publish"}</button>
        </div>
      </form>
      {error && <p role="alert">{error}</p>}

      <h2>Messages</h2>
      {messages.length === 0 ? (
        <p className="muted">Nothing published yet.</p>
      ) : (
        <ul>
          {messages.map((message) => (
            <li key={message.id}>
              <span>{message.text}</span>
              <span className={message.delivered ? "badge done" : "badge"}>
                {message.delivered ? "Delivered" : "Queued"}
              </span>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
