import { useEffect, useMemo, useState, type FormEvent } from "react";
import { api } from "../lib/api";
import { conversationTitle, isMuted, messageText, otherMember, previewText, snippet, sortChats, unreadCount } from "../lib/messages";
import { useChat } from "../lib/store";
import type { Message, User } from "../lib/types";
import { Avatar } from "./Avatar";
import { ArchiveIcon, BackIcon, BellIcon, BellOffIcon, ChatIcon, CloseIcon, GroupIcon, MonitorIcon, PinIcon, MoonIcon, PlusIcon, SearchIcon, SignOutIcon, SunIcon } from "./Icons";
import { TypingDots } from "./TypingDots";
import { formatTime } from "./format";
import { UserPicker } from "./UserPicker";
import { useUserSearch } from "./useUserSearch";
import { disablePush, enablePush, pushState, type PushState } from "../lib/push";
import { nextTheme, setTheme, useTheme, type Theme } from "../lib/theme";

type Mode = "list" | "menu" | "new-chat" | "new-group" | "archived";
type Filter = "all" | "unread" | "groups";
const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "unread", label: "Unread" },
  { id: "groups", label: "Groups" },
];

export function Sidebar() {
  const me = useChat((s) => s.me)!;
  const status = useChat((s) => s.status);
  const [mode, setMode] = useState<Mode>("list");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");

  return (
    <aside className="sidebar">
      <header className="sidebar-header">
        <span className="wordmark">zuno</span>
        <div className="grow" />
        <div className="menu-anchor">
          <button
            className={`icon new-button ${mode === "list" ? "" : "open"}`}
            title={mode === "list" ? "New chat or group" : "Close"}
            aria-expanded={mode === "menu"}
            onClick={() => setMode(mode === "list" ? "menu" : "list")}
          >
            {mode === "list" ? <PlusIcon /> : <CloseIcon />}
          </button>
          {mode === "menu" && (
            <div className="menu" role="menu">
              <button role="menuitem" onClick={() => setMode("new-chat")}>
                <ChatIcon size={18} />
                New chat
              </button>
              <button role="menuitem" onClick={() => setMode("new-group")}>
                <GroupIcon size={18} />
                New group
              </button>
              <NotificationsToggle />
            </div>
          )}
        </div>
      </header>

      <div className="sidebar-body" key={mode === "menu" ? "list" : mode}>
        {mode === "new-chat" && <NewChat onDone={() => setMode("list")} />}
        {mode === "new-group" && <NewGroup onDone={() => setMode("list")} />}
        {mode === "archived" && (
          <div className="panel-body">
            <div className="panel-heading">
              <button className="icon" title="Back to chats" onClick={() => setMode("list")}>
                <BackIcon />
              </button>
              <h3 className="panel-title">Archived</h3>
            </div>
            <p className="panel-hint">Archived chats stay here when new messages arrive.</p>
            <ChatList filter="all" archived />
          </div>
        )}
        {(mode === "list" || mode === "menu") && (
          <>
            <label className="search-box">
              <SearchIcon size={18} />
              <input
                type="search"
                placeholder="Search chats and messages"
                aria-label="Search chats and messages"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === "Escape" && setQuery("")}
              />
            </label>
            {query.trim() ? (
              <SearchResults query={query.trim()} />
            ) : (
              <>
                <div className="filters" role="group" aria-label="Show">
                  {FILTERS.map((f) => (
                    <button
                      key={f.id}
                      className={`filter ${filter === f.id ? "on" : ""}`}
                      aria-pressed={filter === f.id}
                      onClick={() => setFilter(f.id)}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
                {filter === "all" && <ArchivedRow onOpen={() => setMode("archived")} />}
                <ChatList filter={filter} archived={false} />
              </>
            )}
          </>
        )}
      </div>

      <footer className="me-bar">
        <Avatar name={me.name || me.email} />
        <div className="grow clip">
          <div className="title clip">{me.name || me.email}</div>
          <div className={`status status-${status}`}>
            <span className="status-dot" aria-hidden="true" />
            {statusLabel[status]}
          </div>
        </div>
        <ThemeToggle />
        <button className="icon" title="Sign out" onClick={useChat.getState().logout}>
          <SignOutIcon />
        </button>
      </footer>
    </aside>
  );
}

const statusLabel = { online: "Connected", connecting: "Connecting…", offline: "Offline, reconnecting" };

const themeLabel: Record<Theme, string> = { system: "Theme: same as system", light: "Theme: light", dark: "Theme: dark" };

/** One button that steps through system, light and dark. */
function ThemeToggle() {
  const theme = useTheme();
  const Icon = theme === "light" ? SunIcon : theme === "dark" ? MoonIcon : MonitorIcon;
  return (
    <button
      className="icon theme-toggle"
      title={`${themeLabel[theme]} (click to change)`}
      aria-label={themeLabel[theme]}
      onClick={() => setTheme(nextTheme(theme))}
    >
      <span className="theme-icon" key={theme}>
        <Icon />
      </span>
    </button>
  );
}

const emptyText: Record<Filter, string> = {
  all: "No chats yet. Press + to start one.",
  unread: "You're all caught up.",
  groups: "No groups yet. Press + to make one.",
};

/** "Archived (n)" above the chat list, when anything is archived. */
function ArchivedRow({ onOpen }: { onOpen: () => void }) {
  const me = useChat((s) => s.me)!;
  const conversations = useChat((s) => s.conversations);
  const archived = Object.values(conversations).filter((c) => c.archived);
  if (!archived.length) return null;
  const unreadChats = archived.filter((c) => unreadCount(c, me.id) > 0).length;
  return (
    <button className="archived-row" onClick={onOpen}>
      <span className="archived-icon">
        <ArchiveIcon size={20} />
      </span>
      <span className="grow title">Archived</span>
      <span className={unreadChats ? "archived-count unread" : "archived-count"}>{unreadChats || archived.length}</span>
    </button>
  );
}

function ChatList({ filter, archived }: { filter: Filter; archived: boolean }) {
  const me = useChat((s) => s.me)!;
  const conversations = useChat((s) => s.conversations);
  const activeId = useChat((s) => s.activeId);
  const typing = useChat((s) => s.typing);
  const openConversation = useChat((s) => s.openConversation);

  const sorted = useMemo(
    () =>
      sortChats(
        Object.values(conversations).filter(
          (c) =>
            c.archived === archived &&
            (filter === "unread"
              ? unreadCount(c, me.id) > 0 || c.id === activeId // the open chat stays while you read it
              : filter === "groups"
                ? c.type === "GROUP"
                : true),
        ),
      ),
    [conversations, filter, me.id, activeId, archived],
  );

  return (
    <ul className="chat-list">
      {sorted.length === 0 && <li className="list-empty">{archived ? "No archived chats." : emptyText[filter]}</li>}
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
            <button
              className={`chat-item ${c.id === activeId ? "active" : ""} ${unread > 0 ? "unread" : ""}`}
              onClick={() => openConversation(c.id)}>
              <Avatar name={title} group={c.type === "GROUP"} online={otherMember(c, me.id)?.online} />
              <div className="grow clip">
                <div className="row">
                  <span className="title clip">{title}</span>
                  {c.lastMessage && <span className="time">{formatTime(c.lastMessage.createdAt)}</span>}
                </div>
                <div className="row">
                  <span className={`preview clip ${typers.length ? "typing" : ""}`}>
                    {typers.length ? typingLabel : previewText(c, me.id)}
                    {typers.length > 0 && <TypingDots />}
                  </span>
                  <span className="chat-flags">
                    {isMuted(c) && (
                      <span className="flag" title="Muted" aria-label="Muted">
                        <BellOffIcon size={16} />
                      </span>
                    )}
                    {c.pinnedAt && (
                      <span className="flag" title="Pinned" aria-label="Pinned">
                        <PinIcon size={16} />
                      </span>
                    )}
                    {unread > 0 && (
                      // A muted chat's count is grey: it is there, but not asking for attention.
                      <span className={`badge ${isMuted(c) ? "quiet" : ""}`} key={unread}>
                        {unread}
                      </span>
                    )}
                  </span>
                </div>
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Messages matching a search, from the server: waits for typing to pause, and
 * ignores answers to queries the user has already moved past.
 */
function useMessageSearch(query: string) {
  const [results, setResults] = useState<{ query: string; messages: Message[] } | null>(null);
  useEffect(() => {
    if (query.length < 2) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const { messages } = await api.searchMessages(query);
        if (!cancelled) setResults({ query, messages });
      } catch {
        if (!cancelled) setResults({ query, messages: [] });
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);
  // Answers for an older query are kept on screen until the new one arrives,
  // so the list doesn't flash empty on every keystroke.
  return { messages: results?.messages ?? [], loading: results?.query !== query && query.length >= 2 };
}

/** Chats whose name matches, then messages that contain the text. */
function SearchResults({ query }: { query: string }) {
  const me = useChat((s) => s.me)!;
  const conversations = useChat((s) => s.conversations);
  const { openConversation, showMessage } = useChat.getState();
  const { messages, loading } = useMessageSearch(query);
  const lower = query.toLowerCase();
  const chats = Object.values(conversations).filter((c) => conversationTitle(c, me.id).toLowerCase().includes(lower));

  return (
    <div className="search-results">
      {chats.length > 0 && (
        <>
          <h4 className="search-heading">Chats</h4>
          <ul className="chat-list">
            {chats.map((c) => (
              <li key={c.id}>
                <button className="chat-item" onClick={() => openConversation(c.id)}>
                  <Avatar name={conversationTitle(c, me.id)} group={c.type === "GROUP"} online={otherMember(c, me.id)?.online} />
                  <div className="grow clip">
                    <div className="title clip">
                      <Highlight text={conversationTitle(c, me.id)} query={query} />
                    </div>
                    <div className="preview clip">{previewText(c, me.id)}</div>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      <h4 className="search-heading">
        Messages {loading ? <span className="search-spinner" aria-label="Searching" /> : null}
      </h4>
      {query.length < 2 ? (
        <p className="muted pad">Type at least 2 letters to search messages</p>
      ) : !loading && messages.length === 0 ? (
        <p className="muted pad">No messages found</p>
      ) : (
        <ul className="chat-list" aria-busy={loading}>
          {messages.map((m) => {
            const c = conversations[m.conversationId];
            if (!c) return null;
            const sender =
              m.senderId === me.id
                ? "You: "
                : c.type === "GROUP"
                  ? `${(c.members.find((x) => x.id === m.senderId)?.name ?? "Someone").split(" ")[0]}: `
                  : "";
            return (
              <li key={m.id}>
                <button className="chat-item" onClick={() => showMessage(c.id, m.id, m.seq)}>
                  <Avatar name={conversationTitle(c, me.id)} group={c.type === "GROUP"} />
                  <div className="grow clip">
                    <div className="row">
                      <span className="title clip">{conversationTitle(c, me.id)}</span>
                      <span className="time">{formatTime(m.createdAt)}</span>
                    </div>
                    <div className="preview clip">
                      {sender}
                      <Highlight text={m.body || messageText(m)} query={query} />
                    </div>
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Text with the part matching the search marked. */
function Highlight({ text, query }: { text: string; query: string }) {
  const { before, match, after } = snippet(text, query);
  return (
    <>
      {before}
      {match ? <mark>{match}</mark> : null}
      {after}
    </>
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
      <BellIcon size={18} />
      {busy ? (state === "on" ? "Turning off…" : "Turning on…") : pushLabels[state]}
    </button>
  );
}
