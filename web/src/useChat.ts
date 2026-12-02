import { useCallback, useRef, useState } from "react";
import type { ChatMessage, Part, UiPayload } from "./types";

const SESSION_KEY = "petshop-chat-session";

function loadSessionId(): string {
  try {
    const existing = sessionStorage.getItem(SESSION_KEY);
    if (existing) return existing;
    const id = crypto.randomUUID();
    sessionStorage.setItem(SESSION_KEY, id);
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

const newId = () => Math.random().toString(36).slice(2);

/** Parses a Server-Sent Events stream into (event, data) pairs. */
async function* readEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<{ event: string; data: any }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    let sep: number;
    while ((sep = buffer.indexOf("\n\n")) !== -1) {
      const chunk = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      let event = "message";
      let data = "";
      for (const line of chunk.split("\n")) {
        if (line.startsWith("event: ")) event = line.slice(7);
        else if (line.startsWith("data: ")) data += line.slice(6);
      }
      if (data) yield { event, data: JSON.parse(data) };
    }
  }
}

export function useChat() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [busy, setBusy] = useState(false);
  const sessionId = useRef(loadSessionId());

  /** Applies a change to the in-progress assistant message. */
  const updateAssistant = (id: string, fn: (m: Extract<ChatMessage, { role: "assistant" }>) => Partial<Extract<ChatMessage, { role: "assistant" }>>) =>
    setMessages((ms) => ms.map((m) => (m.id === id && m.role === "assistant" ? { ...m, ...fn(m) } : m)));

  const send = useCallback(
    async (text: string) => {
      const message = text.trim();
      if (!message || busy) return;
      setBusy(true);
      const replyId = newId();
      setMessages((ms) => [
        ...ms,
        { id: newId(), role: "user", text: message },
        { id: replyId, role: "assistant", parts: [], pending: true },
      ]);

      const appendText = (delta: string) =>
        updateAssistant(replyId, (m) => {
          const last = m.parts[m.parts.length - 1];
          const parts: Part[] =
            last?.kind === "text"
              ? [...m.parts.slice(0, -1), { kind: "text", text: last.text + delta }]
              : [...m.parts, { kind: "text", text: delta }];
          return { parts, activity: undefined };
        });
      const appendUi = (ui: UiPayload) => updateAssistant(replyId, (m) => ({ parts: [...m.parts, { kind: "ui", ui }] }));

      try {
        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sessionId: sessionId.current, message }),
        });
        if (!res.ok || !res.body) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error ?? `Request failed (${res.status})`);
        }
        for await (const { event, data } of readEvents(res.body)) {
          if (event === "text") appendText(data.delta);
          else if (event === "tool") updateAssistant(replyId, () => ({ activity: data.label }));
          else if (event === "ui") appendUi(data.ui);
          else if (event === "error") updateAssistant(replyId, () => ({ error: data.message }));
        }
      } catch (err) {
        updateAssistant(replyId, () => ({
          error: err instanceof TypeError ? "Can't reach the shop right now. Check your connection and try again." : (err as Error).message,
        }));
      } finally {
        updateAssistant(replyId, () => ({ pending: false, activity: undefined }));
        setBusy(false);
      }
    },
    [busy],
  );

  const reset = useCallback(() => {
    const id = crypto.randomUUID();
    try {
      sessionStorage.setItem(SESSION_KEY, id);
    } catch {
      /* private mode: keep it in memory */
    }
    sessionId.current = id;
    setMessages([]);
  }, []);

  return { messages, busy, send, reset };
}
