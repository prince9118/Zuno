import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { conversationTitle, isSystem, otherMember, receiptFloor, systemText, tickAt, type Tick } from "../lib/messages";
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

/** Where each message sits: day breaks and the start and end of each group. */
type Layout = { dayLabel: string | null; runStart: boolean; runEnd: boolean };

/**
 * Depends only on the messages, so it is computed once per change to the list,
 * not on every receipt, presence change or typing event.
 */
function layoutFor(messages: ChatMessage[]): Layout[] {
  const days = messages.map((m) => new Date(m.createdAt).toDateString());
  const times = messages.map((m) => Date.parse(m.createdAt));
  const sameRun = (a: number, b: number) =>
    !isSystem(messages[a]) && !isSystem(messages[b]) && messages[a].senderId === messages[b].senderId &&
    days[a] === days[b] && Math.abs(times[b] - times[a]) < RUN_GAP_MS;
  return messages.map((m, i) => {
    const newDay = i === 0 || days[i - 1] !== days[i];
    return {
      dayLabel: newDay ? formatDay(m.createdAt) : null,
      runStart: newDay || !sameRun(i - 1, i),
      runEnd: i === messages.length - 1 || !sameRun(i, i + 1),
    };
  });
}

export function ChatWindow({ conversationId }: { conversationId: string }) {
  const me = useChat((s) => s.me)!;
  const conversation = useChat((s) => s.conversations[conversationId]);
  const messages = useChat((s) => s.messages[conversationId] ?? EMPTY);
  const hasOlder = useChat((s) => s.hasOlder[conversationId] ?? false);
  const { loadOlder, retry } = useChat.getState();

  const scroller = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const restoreFrom = useRef<number | null>(null);
  const loadingOlder = useRef(false);
  const [showInfo, setShowInfo] = useState(false);
  const toggleInfo = useCallback(() => setShowInfo((v) => !v), []);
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

  const layout = useMemo(() => layoutFor(messages), [messages]);
  const members = conversation?.members;
  // Names by id, for the sender line in groups: one lookup per row instead of a search.
  const nameById = useMemo(() => new Map((members ?? []).map((m) => [m.id, m.name || m.email])), [members]);
  const floor = useMemo(() => (conversation ? receiptFloor(conversation, me.id) : null), [conversation, me.id]);

  if (!conversation) return null;
  const isGroup = conversation.type === "GROUP";

  return (
    <div className="chat-area">
      <main className="chat">
        <ChatHeader conversationId={conversationId} onOpenInfo={toggleInfo} />

        <div className="messages" ref={scroller} onScroll={onScroll}>
          {hasOlder && <div className="muted center pad">Loading older messages…</div>}
          {messages.map((m, i) => {
            const mine = m.senderId === me.id;
            const { dayLabel, runStart, runEnd } = layout[i];
            return (
              <MessageRow
                key={m.clientMsgId}
                message={m}
                mine={mine}
                dayLabel={dayLabel}
                runStart={runStart}
                runEnd={runEnd}
                entering={known.current !== null && restoreFrom.current === null && !known.current.has(m.clientMsgId)}
                tick={mine ? tickAt(m, floor) : null}
                senderName={isGroup && !mine && runStart ? (nameById.get(m.senderId) ?? "Former member") : null}
                systemLabel={isSystem(m) ? systemText(m, conversation.members, me.id) : null}
                onRetry={retry}
              />
            );
          })}
        </div>

        <Composer conversationId={conversationId} onSent={() => (stickToBottom.current = true)} />
      </main>
      {showInfo && isGroup && <GroupInfo conversation={conversation} onClose={() => setShowInfo(false)} />}
    </div>
  );
}

/**
 * The header owns the typing state, so "typing…" re-renders the header only,
 * never the message list.
 */
function ChatHeader({ conversationId, onOpenInfo }: { conversationId: string; onOpenInfo: () => void }) {
  const me = useChat((s) => s.me)!;
  const conversation = useChat((s) => s.conversations[conversationId]);
  const typingUsers = useChat((s) => s.typing[conversationId]);
  const openConversation = useChat((s) => s.openConversation);
  if (!conversation) return null;

  const title = conversationTitle(conversation, me.id);
  const isGroup = conversation.type === "GROUP";
  const other = otherMember(conversation, me.id);
  const typingNames = Object.keys(typingUsers ?? {}).flatMap((id) => {
    const m = conversation.members.find((x) => x.id === id);
    return m ? [(m.name || m.email).split(" ")[0]] : [];
  });

  // Typing beats everything; then presence for a DM, or the member list for a group.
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
    <header className="chat-header">
      <button className="icon back" title="Back" onClick={() => openConversation(null)}>
        <BackIcon />
      </button>
      <button className="header-main" disabled={!isGroup} title={isGroup ? "Group info" : undefined} onClick={onOpenInfo}>
        <Avatar name={title} group={isGroup} online={other?.online} />
        <div className="grow clip">
          <div className="title clip">{title}</div>
          <div className={`subtitle ${typingNames.length ? "typing" : ""} ${other?.online && !typingNames.length ? "online" : ""}`}>
            {subtitle}
            {typingNames.length > 0 ? <TypingDots /> : null}
          </div>
        </div>
      </button>
    </header>
  );
}

type RowProps = {
  message: ChatMessage;
  mine: boolean;
  dayLabel: string | null;
  runStart: boolean;
  runEnd: boolean;
  entering: boolean;
  tick: Tick | null;
  senderName: string | null;
  systemLabel: string | null;
  onRetry: (clientMsgId: string) => void;
};

/**
 * One message. Memoized, and given only plain values, so a new message,
 * a receipt or a presence change re-renders the rows it affects (usually one
 * or two) instead of the whole conversation.
 */
const MessageRow = memo(function MessageRow({
  message: m,
  mine,
  dayLabel,
  runStart,
  runEnd,
  entering,
  tick,
  senderName,
  systemLabel,
  onRetry,
}: RowProps) {
  return (
    <div className="message-item">
      {dayLabel !== null ? <div className="day">{dayLabel}</div> : null}
      {systemLabel !== null ? (
        <div className={`system-message ${entering ? "enter" : ""}`}>{systemLabel}</div>
      ) : (
        <div className={`bubble-row ${mine ? "mine" : ""} ${runStart ? "run-start" : ""} ${runEnd ? "run-end" : ""} ${entering ? "enter" : ""}`}>
          <div className={`bubble ${m.status}`}>
            {senderName !== null ? <div className="sender">{senderName}</div> : null}
            <AttachmentView message={m} />
            {m.body ? <span className="body">{m.body}</span> : null}
            <span className="meta">
              {formatClock(m.createdAt)}
              {tick !== null ? <Ticks tick={tick} /> : null}
            </span>
            {m.status === "failed" ? (
              <button className="retry" onClick={() => onRetry(m.clientMsgId)}>
                {m.error ?? "Not sent"}. Tap to retry
              </button>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
});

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
