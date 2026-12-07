import { useState, type FormEvent } from "react";
import { useChat } from "../lib/store";
import type { Conversation, User } from "../lib/types";
import { Avatar } from "./Avatar";
import { formatLastSeen } from "./format";
import { CloseIcon } from "./Icons";
import { UserPicker } from "./UserPicker";

export function GroupInfo({ conversation, onClose }: { conversation: Conversation; onClose: () => void }) {
  const me = useChat((s) => s.me)!;
  const { renameGroup, addMembers, removeMember, leaveGroup } = useChat.getState();
  const isAdmin = conversation.members.some((m) => m.id === me.id && m.role === "ADMIN");

  const [title, setTitle] = useState(conversation.title ?? "");
  const [adding, setAdding] = useState<User[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Runs a group action and shows its error, if any, in the panel.
  async function run(action: () => Promise<void>) {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    }
  }

  async function onRename(e: FormEvent) {
    e.preventDefault();
    if (title.trim() && title.trim() !== conversation.title) await run(() => renameGroup(conversation.id, title.trim()));
  }

  // Admins first, then by name; you are listed first of all.
  const members = [...conversation.members].sort(
    (a, b) =>
      Number(b.id === me.id) - Number(a.id === me.id) ||
      Number(b.role === "ADMIN") - Number(a.role === "ADMIN") ||
      (a.name || a.email).localeCompare(b.name || b.email),
  );

  return (
    <aside className="info-panel">
      <header className="chat-header">
        <button className="icon" title="Close" onClick={onClose}>
          <CloseIcon />
        </button>
        <div className="title">Group info</div>
      </header>

      <div className="info-body">
        <div className="info-hero">
          <Avatar name={conversation.title ?? "Group"} group />
          {isAdmin ? (
            <form onSubmit={onRename} className="rename">
              <input value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} aria-label="Group name" />
              {title.trim() && title.trim() !== conversation.title && <button className="primary small">Save</button>}
            </form>
          ) : (
            <h3>{conversation.title}</h3>
          )}
          <div className="muted">{conversation.members.length} members</div>
        </div>

        {error && <p className="error pad">{error}</p>}

        {isAdmin && adding === null && (
          <button className="info-action" onClick={() => setAdding([])}>
            + Add members
          </button>
        )}
        {adding !== null && (
          <div className="add-members">
            <UserPicker selected={adding} onChange={setAdding} exclude={conversation.members.map((m) => m.id)} />
            <div className="panel-actions">
              <button className="link" onClick={() => setAdding(null)}>
                Cancel
              </button>
              <button
                className="primary"
                disabled={adding.length === 0}
                onClick={() =>
                  run(async () => {
                    await addMembers(conversation.id, adding.map((u) => u.id));
                    setAdding(null);
                  })
                }
              >
                Add {adding.length || ""}
              </button>
            </div>
          </div>
        )}

        <ul className="chat-list members">
          {members.map((m) => (
            <li key={m.id} className="member-row">
              <Avatar name={m.name || m.email} online={m.online && m.id !== me.id} />
              <div className="grow clip">
                <div className="title clip">{m.id === me.id ? "You" : m.name || m.email}</div>
                <div className="preview clip">{m.id === me.id ? m.email : m.online ? "online" : formatLastSeen(m.lastSeenAt)}</div>
              </div>
              {m.role === "ADMIN" && <span className="role">Admin</span>}
              {isAdmin && m.id !== me.id && (
                <button
                  className="link danger small"
                  onClick={() => {
                    if (confirm(`Remove ${m.name || m.email} from the group?`)) run(() => removeMember(conversation.id, m.id));
                  }}
                >
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>

        <button
          className="info-action danger"
          onClick={() => {
            if (confirm("Leave this group?")) run(() => leaveGroup(conversation.id));
          }}
        >
          Leave group
        </button>
      </div>
    </aside>
  );
}
