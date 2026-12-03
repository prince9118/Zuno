import { useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";
import { conversationTitle, unreadCount } from "../lib/messages";
import { useChat } from "../lib/store";
import type { User } from "../lib/types";
import { Avatar } from "./Avatar";
import { formatTime } from "./format";

export function Sidebar() {
  const me = useChat((s) => s.me)!;
  const status = useChat((s) => s.status);
  const conversations = useChat((s) => s.conversations);
  const activeId = useChat((s) => s.activeId);
  const typing = useChat((s) => s.typing);
  const { openConversation, logout } = useChat.getState();
  const [searching, setSearching] = useState(false);

  const sorted = useMemo(
    () => Object.values(conversations).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [conversations],
  );

  return (
    <aside className="sidebar">
      <header className="sidebar-header">
        <Avatar name={me.name || me.email} />
        <div className="grow">
          <div className="title">{me.name || me.email}</div>
          <div className={`status status-${status}`}>{statusLabel[status]}</div>
        </div>
        <button className="icon" title="New chat" onClick={() => setSearching((v) => !v)}>
          {searching ? "×" : "+"}
        </button>
        <button className="icon" title="Sign out" onClick={logout}>
          ⏻
        </button>
      </header>

      {searching ? (
        <NewChat onDone={() => setSearching(false)} />
      ) : (
        <ul className="chat-list">
          {sorted.length === 0 && <li className="muted pad">No chats yet. Press + to start one.</li>}
          {sorted.map((c) => {
            const title = conversationTitle(c, me.id);
            const isTyping = Object.keys(typing[c.id] ?? {}).length > 0;
            const last = c.lastMessage;
            return (
              <li key={c.id}>
                <button className={`chat-item ${c.id === activeId ? "active" : ""}`} onClick={() => openConversation(c.id)}>
                  <Avatar name={title} />
                  <div className="grow clip">
                    <div className="row">
                      <span className="title clip">{title}</span>
                      {last && <span className="time">{formatTime(last.createdAt)}</span>}
                    </div>
                    <div className="row">
                      <span className={`preview clip ${isTyping ? "typing" : ""}`}>
                        {isTyping ? "typing…" : last ? `${last.senderId === me.id ? "You: " : ""}${last.body}` : "No messages yet"}
                      </span>
                      {unreadCount(c, me.id) > 0 && <span className="badge">{unreadCount(c, me.id)}</span>}
                    </div>
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}

const statusLabel = { online: "Connected", connecting: "Connecting…", offline: "Offline, reconnecting" };

function NewChat({ onDone }: { onDone: () => void }) {
  const startDirectChat = useChat((s) => s.startDirectChat);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<User[]>([]);

  // Debounced search: wait until typing pauses for 250ms before calling the API.
  useEffect(() => {
    if (q.trim().length < 2) return setResults([]);
    let cancelled = false;
    const t = setTimeout(async () => {
      const { users } = await api.searchUsers(q.trim());
      if (!cancelled) setResults(users);
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [q]);

  return (
    <div className="new-chat">
      <input autoFocus placeholder="Search by name or email" value={q} onChange={(e) => setQ(e.target.value)} />
      <ul className="chat-list">
        {results.map((u) => (
          <li key={u.id}>
            <button
              className="chat-item"
              onClick={async () => {
                await startDirectChat(u.id);
                onDone();
              }}
            >
              <Avatar name={u.name || u.email} />
              <div className="grow clip">
                <div className="title clip">{u.name || u.email}</div>
                <div className="preview clip">{u.email}</div>
              </div>
            </button>
          </li>
        ))}
        {q.trim().length >= 2 && results.length === 0 && <li className="muted pad">No one found</li>}
      </ul>
    </div>
  );
}
