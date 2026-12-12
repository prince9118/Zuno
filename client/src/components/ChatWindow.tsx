import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import {
  canEdit,
  conversationTitle,
  DELETED_TEXT,
  groupReactions,
  isMuted,
  isSystem,
  formatDuration,
  messageText,
  otherMember,
  receiptFloor,
  receiptsFor,
  systemText,
  tickAt,
  type Tick,
} from "../lib/messages";
import { useChat } from "../lib/store";
import type { ChatMessage, ChatSettings, Conversation, Message, Quoted } from "../lib/types";
import { canRecord, recordingError, startRecording, type Recorder } from "../lib/voice";
import { AttachmentView } from "./AttachmentView";
import { Avatar } from "./Avatar";
import { formatClock, formatDay, formatLastSeen } from "./format";
import { GroupInfo } from "./GroupInfo";
import {
  ArchiveIcon,
  ArrowDownIcon,
  AttachIcon,
  BackIcon,
  BellIcon,
  BellOffIcon,
  CheckIcon,
  CloseIcon,
  EditIcon,
  InfoIcon,
  MicIcon,
  MoreIcon,
  PinIcon,
  ReplyIcon,
  SendIcon,
  SmileIcon,
  TrashIcon,
} from "./Icons";
import { MessageInfo } from "./MessageInfo";
import { Ticks } from "./Ticks";
import { TypingDots } from "./TypingDots";

/** Messages from one person within this long of each other are drawn as one group. */
const RUN_GAP_MS = 5 * 60_000;

/** The reactions offered with one tap. */
const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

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

/** "Seen by Bob, Cat and 2 others", or "Seen by everyone"; null until someone has read it. */
function seenByText(conversation: Conversation, seq: number, myId: string) {
  const { read, delivered, waiting } = receiptsFor(conversation, seq, myId);
  if (read.length === 0) return null;
  if (delivered.length + waiting.length === 0) return "Seen by everyone";
  const names = read.map((m) => (m.name || m.email).split(" ")[0]);
  return names.length <= 3
    ? `Seen by ${names.join(", ")}`
    : `Seen by ${names.slice(0, 2).join(", ")} and ${names.length - 2} others`;
}

/** What a quote shows: who wrote the original and a one-line summary of it. */
type Quote = { id: string; name: string; text: string };

/**
 * Scrolls to a message and flashes it: smoothly for a tap on a quote, at once
 * for a search result. A search result may have just loaded older history,
 * and while a smooth scroll is still starting near the bottom, the chat would
 * take that as "following new messages" and snap back down.
 */
function jumpTo(messageId: string, smooth = true) {
  const el = document.getElementById(`msg-${messageId}`);
  if (!el) return;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView({ block: "center", behavior: smooth && !reduced ? "smooth" : "auto" });
  el.classList.remove("flash");
  void el.offsetWidth; // restart the animation if it is already running
  el.classList.add("flash");
}

export function ChatWindow({ conversationId }: { conversationId: string }) {
  const me = useChat((s) => s.me)!;
  const conversation = useChat((s) => s.conversations[conversationId]);
  const messages = useChat((s) => s.messages[conversationId] ?? EMPTY);
  const hasOlder = useChat((s) => s.hasOlder[conversationId] ?? false);
  const notice = useChat((s) => s.notice);
  const highlight = useChat((s) => s.highlight);
  const { loadOlder, retry } = useChat.getState();

  const scroller = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const restoreFrom = useRef<number | null>(null);
  const loadingOlder = useRef(false);
  // While you're scrolled up: the newest seq when you left the bottom, so the
  // jump button can count what arrived since. Null at the bottom.
  const [awaySeq, setAwaySeq] = useState<number | null>(null);
  // One side panel at a time: group info, or one message's info.
  const [showInfo, setShowInfo] = useState(false);
  const [infoFor, setInfoFor] = useState<string | null>(null);
  const toggleInfo = useCallback(() => {
    setInfoFor(null);
    setShowInfo((v) => !v);
  }, []);
  const openMessageInfo = useCallback((m: Message) => {
    setShowInfo(false);
    setInfoFor(m.id);
  }, []);

  // Replying to one message, or editing one: at most one at a time.
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const startReply = useCallback((m: Message) => {
    setEditing(null);
    setReplyTo(m);
  }, []);
  const startEdit = useCallback((m: Message) => {
    setReplyTo(null);
    setEditing(m);
  }, []);
  const cancelContext = useCallback(() => {
    setReplyTo(null);
    setEditing(null);
  }, []);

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
    // Only on a change, so scrolling doesn't re-render the chat on every frame.
    if (stickToBottom.current) {
      if (awaySeq !== null) setAwaySeq(null);
    } else if (awaySeq === null && el.scrollHeight - el.scrollTop - el.clientHeight > 240) {
      setAwaySeq(conversation?.lastSeq ?? 0);
    }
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
  // Loaded messages by id: a quote shows the original as it is now (edited,
  // deleted), not as it was when the reply was sent.
  const loadedById = useMemo(() => {
    const map = new Map<string, Message>();
    for (const m of messages) if (m.status === "sent") map.set(m.id, m);
    return map;
  }, [messages]);

  const nameOf = useCallback(
    (userId: string) => (userId === me.id ? "You" : (nameById.get(userId) ?? "Former member")),
    [me.id, nameById],
  );

  /** The quote for a reply, or null. Strings only, so the memoized row can compare it cheaply. */
  function quoteFor(m: ChatMessage): Quote | null {
    const id = m.replyToId;
    const quoted: Quoted | Message | undefined = (id && loadedById.get(id)) || m.replyTo || undefined;
    if (!id || !quoted) return null;
    if ("unavailable" in quoted && quoted.unavailable) return { id, name: "Earlier message", text: "From before you joined" };
    return { id, name: nameOf(quoted.senderId), text: messageText(quoted) || " " };
  }

  // Up arrow in an empty composer edits your last message, as in most chat apps.
  const editLast = useCallback(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (canEdit(m, me.id)) return startEdit(m);
      if (m.senderId === me.id) return; // only the most recent one
    }
  }, [messages, me.id, startEdit]);

  // A chat switch drops any reply or edit in progress, and the message panel.
  useEffect(() => {
    setInfoFor(null);
    return cancelContext;
  }, [conversationId, cancelContext]);

  // A search result was picked: the store has loaded it, so scroll to it.
  // In a layout effect, right after React updates the page and before the
  // browser handles pending scroll events: the jump to the bottom from loading
  // the chat is still queued as a scroll event, and if it were handled first it
  // would mark the view as "following new messages" again and pull it down.
  useLayoutEffect(() => {
    if (highlight?.conversationId !== conversationId) return;
    stickToBottom.current = false;
    jumpTo(highlight.messageId, false);
  }, [highlight, conversationId]);

  if (!conversation) return null;
  const isGroup = conversation.type === "GROUP";
  // "Seen by" goes under your latest message in a group (a DM has ticks for that).
  let lastMine = -1;
  if (isGroup) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.senderId === me.id && m.status === "sent" && m.kind === "TEXT" && !m.deletedAt) {
        lastMine = i;
        break;
      }
    }
  }
  const lastMineMessage = lastMine >= 0 ? messages[lastMine] : null;
  const seenBy =
    lastMineMessage?.status === "sent" ? seenByText(conversation, lastMineMessage.seq, me.id) : null;
  const infoMessage = infoFor ? loadedById.get(infoFor) : undefined;
  let missed = 0;
  if (awaySeq !== null)
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.status !== "sent") continue; // your own, still on its way
      if (m.seq <= awaySeq) break;
      if (m.senderId !== me.id) missed++;
    }
  const replyQuote = replyTo ? { id: replyTo.id, name: nameOf(replyTo.senderId), text: messageText(replyTo) } : null;

  return (
    <div className="chat-area">
      <main className="chat">
        <ChatHeader conversationId={conversationId} onOpenInfo={toggleInfo} />

        <div className="messages" ref={scroller} onScroll={onScroll}>
          {hasOlder && <div className="muted center pad">Loading older messages…</div>}
          {messages.map((m, i) => {
            const mine = m.senderId === me.id;
            const { dayLabel, runStart, runEnd } = layout[i];
            const quote = quoteFor(m);
            return (
              <MessageRow
                key={m.clientMsgId}
                message={m}
                mine={mine}
                myId={me.id}
                dayLabel={dayLabel}
                runStart={runStart}
                runEnd={runEnd}
                entering={known.current !== null && restoreFrom.current === null && !known.current.has(m.clientMsgId)}
                tick={mine ? tickAt(m, floor) : null}
                senderName={isGroup && !mine && runStart ? (nameById.get(m.senderId) ?? "Former member") : null}
                systemLabel={isSystem(m) ? systemText(m, conversation.members, me.id) : null}
                quoteId={quote?.id ?? null}
                quoteName={quote?.name ?? null}
                quoteText={quote?.text ?? null}
                seenBy={i === lastMine ? seenBy : null}
                nameOf={nameOf}
                onRetry={retry}
                onReply={startReply}
                onEdit={startEdit}
                onInfo={openMessageInfo}
              />
            );
          })}
        </div>

        {notice ? (
          <div className="notice" role="status" key={notice}>
            {notice}
          </div>
        ) : null}

        <div className="composer-dock">
          {awaySeq !== null ? (
            <button
              className="jump-latest"
              aria-label={missed ? `${missed} new message${missed === 1 ? "" : "s"}, jump to latest` : "Jump to latest"}
              title="Jump to latest"
              onClick={() => {
                const el = scroller.current!;
                stickToBottom.current = true;
                el.scrollTo({ top: el.scrollHeight, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
              }}
            >
              <ArrowDownIcon size={20} />
              {missed > 0 ? (
                <span className="jump-count" key={missed}>
                  {missed}
                </span>
              ) : null}
            </button>
          ) : null}
          <Composer
            conversationId={conversationId}
            replyTo={replyTo}
            replyQuote={replyQuote}
            editing={editing}
            onCancelContext={cancelContext}
            onEditLast={editLast}
            onSent={() => (stickToBottom.current = true)}
          />
        </div>
      </main>
      {showInfo && isGroup && <GroupInfo conversation={conversation} onClose={() => setShowInfo(false)} />}
      {infoMessage ? (
        <MessageInfo conversation={conversation} message={infoMessage} myId={me.id} onClose={() => setInfoFor(null)} />
      ) : null}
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
      <ChatMenu conversation={conversation} />
    </header>
  );
}

/** Your own settings for the chat: pin, mute, archive. */
function ChatMenu({ conversation }: { conversation: Conversation }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const chatSettings = useChat((s) => s.chatSettings);

  // Closes on a click anywhere else, or Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !anchor.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: globalThis.KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const run = (settings: ChatSettings) => {
    setOpen(false);
    void chatSettings(conversation.id, settings);
  };
  const muted = isMuted(conversation);
  const forever = muted && new Date(conversation.mutedUntil!).getUTCFullYear() >= 9999;

  return (
    <div className="menu-anchor" ref={anchor}>
      <button className="icon" title="Chat options" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <MoreIcon />
      </button>
      {open && (
        <div className="menu" role="menu">
          {!conversation.archived && (
            <button role="menuitem" onClick={() => run({ pinned: !conversation.pinnedAt })}>
              <PinIcon size={18} />
              {conversation.pinnedAt ? "Unpin chat" : "Pin chat"}
            </button>
          )}
          {muted ? (
            <button role="menuitem" onClick={() => run({ mute: null })}>
              <BellIcon size={18} />
              <span className="menu-text">
                Unmute
                <small>{forever ? "Muted always" : `Muted until ${formatMuteEnd(conversation.mutedUntil!)}`}</small>
              </span>
            </button>
          ) : (
            <>
              <div className="menu-label">Mute notifications</div>
              <button role="menuitem" onClick={() => run({ mute: "8h" })}>
                <BellOffIcon size={18} />
                For 8 hours
              </button>
              <button role="menuitem" onClick={() => run({ mute: "1w" })}>
                <BellOffIcon size={18} />
                For 1 week
              </button>
              <button role="menuitem" onClick={() => run({ mute: "always" })}>
                <BellOffIcon size={18} />
                Always
              </button>
            </>
          )}
          <div className="menu-divider" />
          <button role="menuitem" onClick={() => run({ archived: !conversation.archived })}>
            <ArchiveIcon size={18} />
            {conversation.archived ? "Unarchive chat" : "Archive chat"}
          </button>
        </div>
      )}
    </div>
  );
}

function formatMuteEnd(iso: string) {
  const end = new Date(iso);
  const sameDay = end.toDateString() === new Date().toDateString();
  return sameDay
    ? end.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : end.toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

type RowProps = {
  message: ChatMessage;
  mine: boolean;
  myId: string;
  dayLabel: string | null;
  runStart: boolean;
  runEnd: boolean;
  entering: boolean;
  tick: Tick | null;
  senderName: string | null;
  systemLabel: string | null;
  quoteId: string | null;
  quoteName: string | null;
  quoteText: string | null;
  seenBy: string | null;
  nameOf: (userId: string) => string;
  onRetry: (clientMsgId: string) => void;
  onReply: (message: Message) => void;
  onEdit: (message: Message) => void;
  onInfo: (message: Message) => void;
};

/**
 * One message. Memoized, and given only plain values and stable callbacks, so
 * a new message, a receipt or a reaction re-renders the rows it affects
 * (usually one or two) instead of the whole conversation.
 */
const MessageRow = memo(function MessageRow({
  message: m,
  mine,
  myId,
  dayLabel,
  runStart,
  runEnd,
  entering,
  tick,
  senderName,
  systemLabel,
  quoteId,
  quoteName,
  quoteText,
  seenBy,
  nameOf,
  onRetry,
  onReply,
  onEdit,
  onInfo,
}: RowProps) {
  const sent = m.status === "sent" ? m : null;
  const deleted = Boolean(sent?.deletedAt);
  // Stored, user-written, still there: the messages you can act on.
  const actionable = sent !== null && sent.kind === "TEXT" && !deleted;

  return (
    <div className="message-item" id={sent ? `msg-${sent.id}` : undefined}>
      {dayLabel !== null ? <div className="day">{dayLabel}</div> : null}
      {systemLabel !== null ? (
        <div className={`system-message ${entering ? "enter" : ""}`}>{systemLabel}</div>
      ) : (
        <div className={`bubble-row ${mine ? "mine" : ""} ${runStart ? "run-start" : ""} ${runEnd ? "run-end" : ""} ${entering ? "enter" : ""}`}>
          <div className="bubble-stack">
            {/* Focusable, so a tap (or Tab) on a message shows its actions. */}
            <div className={`bubble ${m.status} ${deleted ? "deleted" : ""}`} tabIndex={actionable ? 0 : undefined}>
              {senderName !== null ? <div className="sender">{senderName}</div> : null}
              {quoteId !== null && !deleted ? (
                <button type="button" className="quote" onClick={() => jumpTo(quoteId)}>
                  <strong>{quoteName}</strong>
                  <span>{quoteText}</span>
                </button>
              ) : null}
              {deleted ? (
                <span className="body deleted-text">{mine ? "You deleted this message" : DELETED_TEXT}</span>
              ) : (
                <>
                  <AttachmentView message={m} />
                  {m.body ? <span className="body">{m.body}</span> : null}
                </>
              )}
              <span className="meta">
                {sent?.editedAt && !deleted ? <span className="edited">edited</span> : null}
                {formatClock(m.createdAt)}
                {tick !== null && !deleted ? <Ticks tick={tick} /> : null}
              </span>
              {m.status === "failed" ? (
                <button className="retry" onClick={() => onRetry(m.clientMsgId)}>
                  {m.error ?? "Not sent"}. Tap to retry
                </button>
              ) : null}
            </div>
            {sent && sent.reactions.length > 0 ? <Reactions message={sent} myId={myId} nameOf={nameOf} /> : null}
            {seenBy !== null && sent ? (
              <button type="button" className="seen-by" onClick={() => onInfo(sent)}>
                {seenBy}
              </button>
            ) : null}
            {/* Inside the stack, so it can sit right next to the bubble without taking room in the row. */}
            {actionable ? (
              <MessageActions message={sent} mine={mine} myId={myId} onReply={onReply} onEdit={onEdit} onInfo={onInfo} />
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
});

/** The reactions under a message. Tap your own to remove it, or someone else's to add the same. */
function Reactions({ message, myId, nameOf }: { message: Message; myId: string; nameOf: (id: string) => string }) {
  const react = useChat((s) => s.react);
  return (
    <div className="reactions">
      {groupReactions(message.reactions).map(({ emoji, userIds }) => {
        const minePicked = userIds.includes(myId);
        const names = userIds.map(nameOf).join(", ");
        return (
          <button
            key={emoji}
            type="button"
            className={`reaction ${minePicked ? "picked" : ""}`}
            title={`${names} reacted with ${emoji}${minePicked ? ". Tap to remove." : ""}`}
            aria-label={`${emoji} ${userIds.length}: ${names}`}
            aria-pressed={minePicked}
            onClick={() => react(message, minePicked ? null : emoji)}
          >
            <span className="reaction-emoji">{emoji}</span>
            {userIds.length > 1 ? <span className="reaction-count">{userIds.length}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/**
 * React, reply, edit and delete. Shown when the message is hovered or focused.
 * Deleting asks once, inline: "Delete for everyone?" replaces the bar until
 * confirmed or dismissed, with no dialog to break the flow.
 */
function MessageActions({
  message,
  mine,
  myId,
  onReply,
  onEdit,
  onInfo,
}: {
  message: Message & { status: "sent" };
  mine: boolean;
  myId: string;
  onReply: (m: Message) => void;
  onEdit: (m: Message) => void;
  onInfo: (m: Message) => void;
}) {
  const { react, deleteMessage, showNotice } = useChat.getState();
  const [picking, setPicking] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const myReaction = message.reactions.find((r) => r.userId === myId)?.emoji ?? null;

  function close() {
    setPicking(false);
    setConfirming(false);
  }

  return (
    <div
      className={`msg-actions ${picking || confirming ? "open" : ""}`}
      onKeyDown={(e) => e.key === "Escape" && close()}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) close();
      }}
      onMouseLeave={close}
    >
      {confirming ? (
        <button type="button" className="confirm-delete" autoFocus onClick={() => void deleteMessage(message).then(close)}>
          <TrashIcon size={16} /> Delete for everyone
        </button>
      ) : picking ? (
        <div className="reaction-picker" role="menu" aria-label="Pick a reaction">
          {QUICK_REACTIONS.map((emoji, i) => (
            <button
              key={emoji}
              type="button"
              role="menuitem"
              className={emoji === myReaction ? "picked" : ""}
              autoFocus={i === 0}
              style={{ animationDelay: `${i * 25}ms` }}
              onClick={() => {
                void react(message, emoji === myReaction ? null : emoji);
                close();
              }}
            >
              {emoji}
            </button>
          ))}
        </div>
      ) : (
        <>
          <button type="button" title="React" aria-label="React" onClick={() => setPicking(true)}>
            <SmileIcon size={18} />
          </button>
          <button type="button" title="Reply" aria-label="Reply" onClick={() => onReply(message)}>
            <ReplyIcon size={18} />
          </button>
          {mine ? (
            <button
              type="button"
              title="Edit"
              aria-label="Edit"
              onClick={() =>
                canEdit(message, myId) ? onEdit(message) : showNotice("Messages can only be edited in the first 15 minutes")
              }
            >
              <EditIcon size={18} />
            </button>
          ) : null}
          {mine ? (
            <button type="button" title="Message info" aria-label="Info" onClick={() => onInfo(message)}>
              <InfoIcon size={18} />
            </button>
          ) : null}
          {mine ? (
            <button type="button" title="Delete" aria-label="Delete" className="danger" onClick={() => setConfirming(true)}>
              <TrashIcon size={18} />
            </button>
          ) : null}
        </>
      )}
    </div>
  );
}

function Composer({
  conversationId,
  replyTo,
  replyQuote,
  editing,
  onCancelContext,
  onEditLast,
  onSent,
}: {
  conversationId: string;
  replyTo: Message | null;
  replyQuote: Quote | null;
  editing: Message | null;
  onCancelContext: () => void;
  onEditLast: () => void;
  onSent: () => void;
}) {
  const { sendMessage, sendFile, sendVoice, notifyTyping, editMessage, showNotice } = useChat.getState();
  const [text, setText] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  // ---- voice notes: tap the mic, speak, tap send (or the bin to discard) ----
  const recorder = useRef<Recorder | null>(null);
  const starting = useRef(false);
  const [recordingSince, setRecordingSince] = useState<number | null>(null);
  const [levels, setLevels] = useState<number[]>([]);
  const [now, setNow] = useState(0);

  async function startVoice() {
    if (starting.current || recorder.current) return;
    if (!canRecord()) return showNotice("Recording isn't supported in this browser.");
    starting.current = true;
    try {
      recorder.current = await startRecording(
        (level) => setLevels((l) => [...l.slice(-31), level]),
        () => void finishVoice(), // reached the 5-minute limit: send what there is
      );
      setLevels([]);
      setNow(Date.now());
      setRecordingSince(Date.now());
    } catch (err) {
      showNotice(recordingError(err));
    } finally {
      starting.current = false;
    }
  }

  async function finishVoice() {
    const rec = recorder.current;
    if (!rec) return;
    recorder.current = null;
    setRecordingSince(null);
    const recording = await rec.stop();
    if (recording.duration < 0.7) return showNotice("Too short to send. Tap the mic, speak, then tap send.");
    onSent();
    await sendVoice(conversationId, recording);
  }

  const cancelVoice = useCallback(() => {
    recorder.current?.cancel();
    recorder.current = null;
    setRecordingSince(null);
  }, []);

  // The timer, and Escape to discard, while recording.
  useEffect(() => {
    if (recordingSince === null) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    const onKey = (e: globalThis.KeyboardEvent) => e.key === "Escape" && cancelVoice();
    window.addEventListener("keydown", onKey);
    return () => {
      clearInterval(timer);
      window.removeEventListener("keydown", onKey);
    };
  }, [recordingSince, cancelVoice]);

  // Switching chats, or leaving, throws away a recording in progress.
  useEffect(() => cancelVoice, [conversationId, cancelVoice]);

  // Starting an edit puts the message's text in the box; finishing or
  // cancelling brings back whatever you were typing before. Done while
  // rendering, not in an effect, so the box never shows the wrong text.
  const [editingId, setEditingId] = useState<string | null>(null);
  const draft = useRef("");
  if ((editing?.id ?? null) !== editingId) {
    if (editing && editingId === null) draft.current = text;
    setText(editing ? editing.body : draft.current);
    setEditingId(editing?.id ?? null);
  }

  // Replying or editing moves the cursor to the box.
  useEffect(() => {
    if (replyTo || editing) input.current?.focus();
  }, [replyTo, editing]);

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
    if (files.length && !editing) {
      e.preventDefault();
      attach(files);
    }
  }

  function submit() {
    const body = text.trim();
    if (editing) {
      if (body !== editing.body && (body || editing.attachment)) void editMessage(editing, body);
      draft.current = "";
      onCancelContext();
      return;
    }
    if (!body) return;
    sendMessage(conversationId, body, replyTo ?? undefined);
    setText("");
    onCancelContext();
    onSent();
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter sends, Shift+Enter adds a new line.
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    } else if (e.key === "Escape" && (replyTo || editing)) {
      e.preventDefault();
      onCancelContext();
    } else if (e.key === "ArrowUp" && !text && !editing) {
      e.preventDefault();
      onEditLast();
    }
  }

  const canSubmit = editing ? Boolean(text.trim() || editing.attachment) : Boolean(text.trim());

  if (recordingSince !== null) {
    return (
      <div className="composer-area">
        <form
          className="composer recording"
          onSubmit={(e) => {
            e.preventDefault();
            void finishVoice();
          }}
        >
          <button type="button" className="attach discard" title="Discard (Esc)" aria-label="Discard recording" onClick={cancelVoice}>
            <TrashIcon size={22} />
          </button>
          <div className="recorder" role="status" aria-label="Recording voice message">
            <span className="rec-dot" aria-hidden="true" />
            <span className="rec-time">{formatDuration((now - recordingSince) / 1000)}</span>
            <div className="rec-levels" aria-hidden="true">
              {levels.map((level, i) => (
                <span key={i} style={{ height: `${Math.max(10, level * 100)}%` }} />
              ))}
            </div>
          </div>
          <button type="submit" className="send" title="Send voice message" autoFocus>
            <SendIcon size={22} />
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="composer-area">
      {editing || replyQuote ? (
        <div className={`composer-context ${editing ? "is-editing" : ""}`} key={editing?.id ?? replyQuote?.id}>
          <span className="composer-context-icon">{editing ? <EditIcon size={18} /> : <ReplyIcon size={18} />}</span>
          <div className="composer-context-text">
            <strong>{editing ? "Editing message" : `Replying to ${replyQuote!.name}`}</strong>
            <span>{editing ? messageText(editing) : replyQuote!.text}</span>
          </div>
          <button type="button" className="icon" title="Cancel (Esc)" aria-label="Cancel" onClick={onCancelContext}>
            <CloseIcon size={18} />
          </button>
        </div>
      ) : null}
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
        {editing ? null : (
          <button type="button" className="attach" title="Attach a photo or file" onClick={() => fileInput.current?.click()}>
            <AttachIcon size={22} />
          </button>
        )}
        <textarea
          ref={input}
          rows={1}
          onPaste={onPaste}
          placeholder={editing ? "Edit your message" : "Type a message"}
          aria-label={editing ? "Edit your message" : "Type a message"}
          value={text}
          maxLength={4000}
          autoFocus
          onKeyDown={onKeyDown}
          onChange={(e) => {
            setText(e.target.value);
            if (e.target.value && !editing) notifyTyping(conversationId);
          }}
        />
        {/* With nothing typed, the send button becomes the mic. */}
        {!editing && !text.trim() && canRecord() ? (
          <button type="button" className="send mic" title="Record voice message" onClick={() => void startVoice()}>
            <MicIcon size={22} />
          </button>
        ) : (
          <button type="submit" className="send" disabled={!canSubmit} title={editing ? "Save" : "Send"}>
            {editing ? <CheckIcon size={22} /> : <SendIcon size={22} />}
          </button>
        )}
      </form>
    </div>
  );
}
