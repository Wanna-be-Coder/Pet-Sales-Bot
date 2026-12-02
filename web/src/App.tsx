import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { UiCard } from "./Cards";
import { RichText } from "./RichText";
import type { ProductCard } from "./types";
import { useChat } from "./useChat";

const SUGGESTIONS = ["Food for my cat 🐱", "Something for my dog 🐶", "Cat litter", "Track my order", "বিড়ালের খাবার দেখান"];

function Avatar() {
  return (
    <div className="avatar" aria-hidden>
      <img src="/paw.svg" alt="" />
    </div>
  );
}

export default function App() {
  const { messages, busy, send, reset } = useChat();
  const [draft, setDraft] = useState("");
  const [storeName, setStoreName] = useState("Pet Shop");
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json())
      .then((d) => {
        if (d.store) {
          setStoreName(d.store);
          document.title = `${d.store} · Support`;
        }
      })
      .catch(() => {});
  }, []);

  // Keep the newest message in view as replies stream in.
  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [messages]);

  useEffect(() => {
    if (!busy) input.current?.focus();
  }, [busy]);

  const submit = (text: string) => {
    if (!text.trim() || busy) return;
    send(text);
    setDraft("");
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    submit(draft);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit(draft);
    }
  };

  const onAdd = (p: ProductCard) =>
    submit(`I'd like to add ${p.name}${p.variant ? ` (${p.variant})` : ""} to my order. [SKU: ${p.sku}]`);

  return (
    <div className="page">
      <main className="chat" aria-label={`${storeName} support chat`}>
        <header className="chat-header">
          <Avatar />
          <div className="title">
            <h1>{storeName}</h1>
            <span className="online">
              <i aria-hidden /> Online · we reply in seconds
            </span>
          </div>
          <button className="ghost" onClick={reset} disabled={busy} title="Start a new conversation">
            New chat
          </button>
        </header>

        <div className="messages" ref={scroller} aria-live="polite">
          <div className="row assistant">
            <Avatar />
            <div className="bubble">
              <p>Hi there! 👋 Welcome to {storeName}.</p>
              <p>I can help you find the right food, litter, toys and care products for your pet, answer questions, and place your order. What can I do for you today?</p>
              <p className="muted">আপনি বাংলাতেও লিখতে পারেন।</p>
            </div>
          </div>

          {messages.length === 0 && (
            <div className="chips">
              {SUGGESTIONS.map((s) => (
                <button key={s} className="chip" onClick={() => submit(s)}>
                  {s}
                </button>
              ))}
            </div>
          )}

          {messages.map((m) =>
            m.role === "user" ? (
              <div className="row user" key={m.id}>
                <div className="bubble">{m.text.replace(/\s*\[SKU: [^\]]+\]$/, "")}</div>
              </div>
            ) : (
              <div className="row assistant" key={m.id}>
                <Avatar />
                <div className="stack">
                  {m.parts.map((part, i) =>
                    part.kind === "text" ? (
                      part.text.trim() && (
                        <div className="bubble" key={i}>
                          <RichText text={part.text} />
                        </div>
                      )
                    ) : (
                      <UiCard key={i} ui={part.ui} onAdd={onAdd} busy={busy} />
                    ),
                  )}
                  {m.pending && (
                    <div className="bubble typing">
                      <span className="dots" aria-label="Assistant is typing">
                        <i />
                        <i />
                        <i />
                      </span>
                      {m.activity && <span className="activity">{m.activity}…</span>}
                    </div>
                  )}
                  {m.error && <div className="bubble error">{m.error}</div>}
                </div>
              </div>
            ),
          )}
        </div>

        <form className="composer" onSubmit={onSubmit}>
          <textarea
            ref={input}
            rows={1}
            value={draft}
            maxLength={2000}
            placeholder="Type your message…"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            aria-label="Message"
          />
          <button type="submit" className="send" disabled={busy || !draft.trim()} aria-label="Send">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
              <path fill="currentColor" d="M3.4 20.4 21 12 3.4 3.6 3.4 10l12.6 2-12.6 2z" />
            </svg>
          </button>
        </form>
      </main>
    </div>
  );
}
