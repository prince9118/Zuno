import { useEffect, useMemo, useState, type FormEvent } from "react";
import { conversationTitle, otherMember, previewText, unreadCount } from "../lib/messages";
import { useChat } from "../lib/store";
import type { User } from "../lib/types";
import { Avatar } from "./Avatar";
import { formatTime } from "./format";
import { UserPicker } from "./UserPicker";
import { useUserSearch } from "./useUserSearch";
import { disablePush, enablePush, pushState, type PushState } from "../lib/push";

type Mode = "list" | "menu" | "new-chat" | "new-group";

export function Sidebar() {
  const me = useChat((s) => s.me)!;
  const status = useChat((s) => s.status);
  const [mode, setMode] = useState<Mode>("list");

  return (
    <aside className="sidebar">
      <header className="sidebar-header">
        <Avatar name={me.name || me.email} />
        <div className="grow">
          <div className="title">{me.name || me.email}</div>
          <div className={`status status-${status}`}>{statusLabel[status]}</div>
        </div>
        <div className="menu-anchor">
          <button
            className="icon"
            title={mode === "list" ? "New chat or group" : "Close"}
            onClick={() => setMode(mode === "list" ? "menu" : "list")}
          >
            {mode === "list" ? "+" : "×"}
          </button>
          {mode === "menu" && (
            <div className="menu" role="menu">
              <button role="menuitem" onClick={() => setMode("new-chat")}>
                New chat
              </button>
              <button role="menuitem" onClick={() => setMode("new-group")}>
                New group
              </button>
              <NotificationsToggle />
            </div>
          )}
        </div>
        <button className="icon" title="Sign out" onClick={useChat.getState().logout}>
          ⏻
        </button>
      </header>

      {mode === "new-chat" && <NewChat onDone={() => setMode("list")} />}
      {mode === "new-group" && <NewGroup onDone={() => setMode("list")} />}
      {(mode === "list" || mode === "menu") && <ChatList />}
    </aside>
  );
}

const statusLabel = { online: "Connected", connecting: "Connecting…", offline: "Offline, reconnecting" };

function ChatList() {
  const me = useChat((s) => s.me)!;
  const conversations = useChat((s) => s.conversations);
  const activeId = useChat((s) => s.activeId);
  const typing = useChat((s) => s.typing);
  const openConversation = useChat((s) => s.openConversation);

  const sorted = useMemo(
    () => Object.values(conversations).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [conversations],
  );

  return (
    <ul className="chat-list">
      {sorted.length === 0 && <li className="muted pad">No chats yet. Press + to start one.</li>}
      {sorted.map((c) => {
        const title = conversationTitle(c, me.id);
        const typers = Object.keys(typing[c.id] ?? {});
        const unread = unreadCount(c, me.id);
        const typingLabel =
          c.type === "GROUP" && typers.length
            ? `${c.members.find((m) => m.id === typers[0])?.name?.split(" ")[0] ?? "Someone"} is typing…`
            : "typing…";
        return (
          <li key={c.id}>
            <button className={`chat-item ${c.id === activeId ? "active" : ""}`} onClick={() => openConversation(c.id)}>
              <Avatar name={title} group={c.type === "GROUP"} online={otherMember(c, me.id)?.online} />
              <div className="grow clip">
                <div className="row">
                  <span className="title clip">{title}</span>
                  {c.lastMessage && <span className="time">{formatTime(c.lastMessage.createdAt)}</span>}
                </div>
                <div className="row">
                  <span className={`preview clip ${typers.length ? "typing" : ""}`}>
                    {typers.length ? typingLabel : previewText(c, me.id)}
                  </span>
                  {unread > 0 && <span className="badge">{unread}</span>}
                </div>
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function NewChat({ onDone }: { onDone: () => void }) {
  const startDirectChat = useChat((s) => s.startDirectChat);
  const [query, setQuery] = useState("");
  const { results, searched } = useUserSearch(query);

  return (
    <div className="panel-body">
      <h3 className="panel-title">New chat</h3>
      <input className="search" autoFocus placeholder="Search by name or email" value={query} onChange={(e) => setQuery(e.target.value)} />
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
        {searched && results.length === 0 && <li className="muted pad">No one found</li>}
      </ul>
    </div>
  );
}

function NewGroup({ onDone }: { onDone: () => void }) {
  const createGroup = useChat((s) => s.createGroup);
  const [title, setTitle] = useState("");
  const [members, setMembers] = useState<User[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await createGroup(title.trim(), members.map((m) => m.id));
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the group");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="panel-body" onSubmit={onSubmit}>
      <h3 className="panel-title">New group</h3>
      <input className="search" autoFocus placeholder="Group name" value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} />
      <UserPicker selected={members} onChange={setMembers} />
      {error && <p className="error pad">{error}</p>}
      <div className="panel-actions">
        <button className="primary" type="submit" disabled={busy || !title.trim() || members.length === 0}>
          {busy ? "Creating…" : `Create group${members.length ? ` (${members.length + 1})` : ""}`}
        </button>
      </div>
    </form>
  );
}

const pushLabels: Record<PushState, string> = {
  on: "Turn off notifications",
  off: "Turn on notifications",
  denied: "Notifications blocked in the browser",
  unavailable: "Notifications aren't set up on the server",
  unsupported: "Notifications not supported here",
};

function NotificationsToggle() {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void pushState().then(setState);
  }, []);
  if (!state) return null;
  const actionable = state === "on" || state === "off";
  return (
    <button
      role="menuitem"
      disabled={!actionable || busy}
      onClick={async () => {
        setBusy(true);
        try {
          setState(state === "on" ? await disablePush() : await enablePush());
        } catch (err) {
          console.warn("Could not change notifications:", err);
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? (state === "on" ? "Turning off…" : "Turning on…") : pushLabels[state]}
    </button>
  );
}
