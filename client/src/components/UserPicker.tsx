import { useState } from "react";
import type { User } from "../lib/types";
import { Avatar } from "./Avatar";
import { CheckIcon } from "./Icons";
import { useUserSearch } from "./useUserSearch";

/** Search people and select several. Used to create groups and to add members. */
export function UserPicker({
  selected,
  onChange,
  exclude = [],
}: {
  selected: User[];
  onChange: (users: User[]) => void;
  exclude?: string[];
}) {
  const [query, setQuery] = useState("");
  const { results, searched } = useUserSearch(query);
  const visible = results.filter((u) => !exclude.includes(u.id));
  const isSelected = (u: User) => selected.some((s) => s.id === u.id);

  function toggle(user: User) {
    onChange(isSelected(user) ? selected.filter((s) => s.id !== user.id) : [...selected, user]);
  }

  return (
    <div className="picker">
      {selected.length > 0 && (
        <div className="chips">
          {selected.map((u) => (
            <button key={u.id} type="button" className="chip" onClick={() => toggle(u)} title="Remove">
              {u.name || u.email} ×
            </button>
          ))}
        </div>
      )}
      <input
        className="search"
        placeholder="Search by name or email"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <ul className="chat-list">
        {visible.map((u) => (
          <li key={u.id}>
            <button type="button" className={`chat-item ${isSelected(u) ? "active" : ""}`} onClick={() => toggle(u)}>
              <Avatar name={u.name || u.email} />
              <div className="grow clip">
                <div className="title clip">{u.name || u.email}</div>
                <div className="preview clip">{u.email}</div>
              </div>
              <span className={`check ${isSelected(u) ? "on" : ""}`}>{isSelected(u) && <CheckIcon size={14} />}</span>
            </button>
          </li>
        ))}
        {searched && visible.length === 0 && <li className="muted pad">No one found</li>}
      </ul>
    </div>
  );
}
