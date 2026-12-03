import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { conversationTitle, tickFor, type Tick } from "../lib/messages";
import { useChat } from "../lib/store";
import type { ChatMessage } from "../lib/types";
import { Avatar } from "./Avatar";
import { formatClock, formatDay } from "./format";

const EMPTY: ChatMessage[] = [];

export function ChatWindow({ conversationId }: { conversationId: string }) {
  const me = useChat((s) => s.me)!;
  const conversation = useChat((s) => s.conversations[conversationId]);
  const messages = useChat((s) => s.messages[conversationId] ?? EMPTY);
  const hasOlder = useChat((s) => s.hasOlder[conversationId] ?? false);
  const typingUsers = useChat((s) => s.typing[conversationId]);
  const { openConversation, loadOlder, retry } = useChat.getState();

  const scroller = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const restoreFrom = useRef<number | null>(null);
  const loadingOlder = useRef(false);

  // Keep the view in the right place when the message list changes:
  // - after loading older messages, keep what you were looking at in place
  // - when a new message arrives and you were at the bottom, follow it
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (restoreFrom.current !== null) {
      el.scrollTop = el.scrollHeight - restoreFrom.current;
      restoreFrom.current = null;
    } else if (stickToBottom.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages]);

  async function onScroll() {
    const el = scroller.current!;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (el.scrollTop < 120 && hasOlder && !loadingOlder.current) {
      loadingOlder.current = true;
      restoreFrom.current = el.scrollHeight - el.scrollTop;
      try {
        await loadOlder(conversationId);
      } finally {
        loadingOlder.current = false;
      }
    }
  }

  if (!conversation) return null;
  const title = conversationTitle(conversation, me.id);
  const typingNames = Object.keys(typingUsers ?? {})
    .map((id) => conversation.members.find((m) => m.id === id))
    .filter((m) => m !== undefined)
    .map((m) => m.name || m.email);

  return (
    <main className="chat">
      <header className="chat-header">
        <button className="icon back" title="Back" onClick={() => openConversation(null)}>
          ←
        </button>
        <Avatar name={title} />
        <div className="grow clip">
          <div className="title clip">{title}</div>
          <div className={`subtitle ${typingNames.length ? "typing" : ""}`}>
            {typingNames.length
              ? conversation.type === "GROUP"
                ? `${typingNames.join(", ")} typing…`
                : "typing…"
              : conversation.members
                  .filter((m) => m.id !== me.id)
                  .map((m) => m.email)
                  .join(", ")}
          </div>
        </div>
      </header>

      <div className="messages" ref={scroller} onScroll={onScroll}>
        {hasOlder && <div className="muted center pad">Loading older messages…</div>}
        {messages.map((m, i) => {
          const prev = messages[i - 1];
          const newDay = !prev || formatDay(prev.createdAt) !== formatDay(m.createdAt);
          const mine = m.senderId === me.id;
          return (
            <div key={m.clientMsgId}>
              {newDay && <div className="day">{formatDay(m.createdAt)}</div>}
              <div className={`bubble-row ${mine ? "mine" : ""}`}>
                <div className={`bubble ${m.status}`}>
                  {conversation.type === "GROUP" && !mine && (
                    <div className="sender">{senderName(conversation.members, m.senderId)}</div>
                  )}
                  <span className="body">{m.body}</span>
                  <span className="meta">
                    {formatClock(m.createdAt)}
                    {mine && <Ticks tick={tickFor(m, conversation, me.id)} />}
                  </span>
                  {m.status === "failed" && (
                    <button className="retry" onClick={() => retry(m.clientMsgId)}>
                      {m.error ?? "Not sent"}. Tap to retry
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <Composer conversationId={conversationId} onSent={() => (stickToBottom.current = true)} />
    </main>
  );
}

function senderName(members: { id: string; name: string | null; email: string }[], id: string) {
  const m = members.find((x) => x.id === id);
  return m ? m.name || m.email : "Former member";
}

const tickLabel: Record<Tick, string> = {
  pending: "Sending",
  failed: "Not sent",
  sent: "Sent",
  delivered: "Delivered",
  read: "Read",
};

function Ticks({ tick }: { tick: Tick }) {
  const glyph = tick === "pending" ? "🕓" : tick === "failed" ? "!" : tick === "sent" ? "✓" : "✓✓";
  return (
    <span className={`ticks tick-${tick}`} title={tickLabel[tick]} aria-label={tickLabel[tick]}>
      {glyph}
    </span>
  );
}

function Composer({ conversationId, onSent }: { conversationId: string; onSent: () => void }) {
  const { sendMessage, notifyTyping } = useChat.getState();
  const [text, setText] = useState("");

  function submit() {
    const body = text.trim();
    if (!body) return;
    sendMessage(conversationId, body);
    setText("");
    onSent();
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter sends, Shift+Enter adds a new line.
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  }

  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <textarea
        rows={1}
        placeholder="Type a message"
        value={text}
        maxLength={4000}
        autoFocus
        onKeyDown={onKeyDown}
        onChange={(e) => {
          setText(e.target.value);
          if (e.target.value) notifyTyping(conversationId);
        }}
      />
      <button type="submit" disabled={!text.trim()} title="Send">
        ➤
      </button>
    </form>
  );
}
