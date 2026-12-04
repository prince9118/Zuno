// Initials on a colour picked from the name, so each person keeps the same colour.
const COLORS = ["#5b6cff", "#e0613f", "#2a9d8f", "#b5179e", "#e9a23b", "#3a86ff", "#6a994e", "#d1495b"];

export function Avatar({ name, online, group }: { name: string; online?: boolean; group?: boolean }) {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  const initials = name
    .split(/[\s@.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("");
  return (
    <span
      className={`avatar ${group ? "group" : ""}`}
      style={{ background: COLORS[Math.abs(hash) % COLORS.length] }}
    >
      {initials || "?"}
      {online && <span className="online-dot" aria-label="online" />}
    </span>
  );
}
