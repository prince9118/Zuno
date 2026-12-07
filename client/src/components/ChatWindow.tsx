import { useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { conversationTitle, isSystem, otherMember, systemText, tickFor } from "../lib/messages";
import { useChat } from "../lib/store";
import type { ChatMessage } from "../lib/types";
import { AttachmentView } from "./AttachmentView";
import { Avatar } from "./Avatar";
import { formatClock, formatDay, formatLastSeen } from "./format";
import { GroupInfo } from "./GroupInfo";
import { AttachIcon, BackIcon, SendIcon } from "./Icons";
import { Ticks } from "./Ticks";
import { TypingDots } from "./TypingDots";

/** Messages from one person within this long of each other are drawn as one group. */
const RUN_GAP_MS = 5 * 60_000;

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
  const [showInfo, setShowInfo] = useState(false);
  // Messages already on screen. Only messages that arrive after the chat is
  // open animate in; history and older pages appear without motion.
  const known = useRef<Set<string> | null>(null);
  useLayoutEffect(() => {
    if (!messages.length) return;
    known.current ??= new Set();
    for (const m of messages) known.current.add(m.clientMsgId);
  }, [messages]);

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

  // Stay on the newest message when the view changes size (a phone keyboard
  // opening, the window resizing, a photo finishing loading).
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      if (stickToBottom.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    for (const child of Array.from(el.children)) observer.observe(child);
    return () => observer.disconnect();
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
  const isGroup = conversation.type === "GROUP";
  const other = otherMember(conversation, me.id);
  const typingNames = Object.keys(typingUsers ?? {})
    .map((id) => conversation.members.find((m) => m.id === id))
    .filter((m) => m !== undefined)
    .map((m) => (m.name || m.email).split(" ")[0]);

  // Header subtitle: typing beats everything; then presence for a DM, or the
  // member list for a group.
  const subtitle = typingNames.length
    ? isGroup
      ? `${typingNames.join(", ")} ${typingNames.length > 1 ? "are" : "is"} typing…`
      : "typing…"
    : other
      ? other.online
        ? "online"
        : formatLastSeen(other.lastSeenAt)
      : [...conversation.members]
          .sort((a, b) => Number(b.id === me.id) - Number(a.id === me.id))
          .map((m) => (m.id === me.id ? "You" : m.name || m.email))
          .join(", ");

  return (
    <div className="chat-area">
      <main className="chat">
        <header className="chat-header">
          <button className="icon back" title="Back" onClick={() => openConversation(null)}>
            <BackIcon />
          </button>
          <button
            className="header-main"
            disabled={!isGroup}
            title={isGroup ? "Group info" : undefined}
            onClick={() => setShowInfo((v) => !v)}
          >
            <Avatar name={title} group={isGroup} online={other?.online} />
            <div className="grow clip">
              <div className="title clip">{title}</div>
              <div className={`subtitle ${typingNames.length ? "typing" : ""} ${other?.online && !typingNames.length ? "online" : ""}`}>
                {subtitle}
                {typingNames.length > 0 && <TypingDots />}
              </div>
            </div>
          </button>
        </header>

        <div className="messages" ref={scroller} onScroll={onScroll}>
          {hasOlder && <div className="muted center pad">Loading older messages…</div>}
          {messages.map((m, i) => {
            const prev = messages[i - 1];
            const newDay = !prev || formatDay(prev.createdAt) !== formatDay(m.createdAt);
            const mine = m.senderId === me.id;
            const next = messages[i + 1];
            const sameRun = (a?: ChatMessage, b?: ChatMessage) =>
              !!a && !!b && !isSystem(a) && !isSystem(b) && a.senderId === b.senderId &&
              formatDay(a.createdAt) === formatDay(b.createdAt) &&
              Math.abs(Date.parse(b.createdAt) - Date.parse(a.createdAt)) < RUN_GAP_MS;
            const runStart = newDay || !sameRun(prev, m);
            const runEnd = !next || formatDay(next.createdAt) !== formatDay(m.createdAt) || !sameRun(m, next);
            const entering = known.current !== null && restoreFrom.current === null && !known.current.has(m.clientMsgId);
            if (isSystem(m)) {
              return (
                <div key={m.clientMsgId}>
                  {newDay && <div className="day">{formatDay(m.createdAt)}</div>}
                  <div className={`system-message ${entering ? "enter" : ""}`}>{systemText(m, conversation.members, me.id)}</div>
                </div>
              );
            }
            return (
              <div key={m.clientMsgId}>
                {newDay && <div className="day">{formatDay(m.createdAt)}</div>}
                <div
                  className={`bubble-row ${mine ? "mine" : ""} ${runStart ? "run-start" : ""} ${runEnd ? "run-end" : ""} ${entering ? "enter" : ""}`}
                >
                  <div className={`bubble ${m.status}`}>
                    {isGroup && !mine && runStart && (
                      <div className="sender">{senderName(conversation.members, m.senderId)}</div>
                    )}
                    <AttachmentView message={m} />
                    {m.body && <span className="body">{m.body}</span>}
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
      {showInfo && isGroup && <GroupInfo conversation={conversation} onClose={() => setShowInfo(false)} />}
    </div>
  );
}

function senderName(members: { id: string; name: string | null; email: string }[], id: string) {
  const m = members.find((x) => x.id === id);
  return m ? m.name || m.email : "Former member";
}

function Composer({ conversationId, onSent }: { conversationId: string; onSent: () => void }) {
  const { sendMessage, sendFile, notifyTyping } = useChat.getState();
  const [text, setText] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  // The text being typed becomes the caption of the file.
  function attach(files: FileList | File[]) {
    const list = Array.from(files);
    if (!list.length) return;
    const caption = text.trim();
    list.forEach((file, i) => void sendFile(conversationId, file, i === 0 ? caption : ""));
    setText("");
    onSent();
  }

  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(e.clipboardData.files);
    if (files.length) {
      e.preventDefault();
      attach(files);
    }
  }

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
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        data-testid="file-input"
        onChange={(e) => {
          attach(e.target.files ?? []);
          e.target.value = "";
        }}
      />
      <button type="button" className="attach" title="Attach a photo or file" onClick={() => fileInput.current?.click()}>
        <AttachIcon size={22} />
      </button>
      <textarea
        rows={1}
        onPaste={onPaste}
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
      <button type="submit" className="send" disabled={!text.trim()} title="Send">
        <SendIcon size={22} />
      </button>
    </form>
  );
}
