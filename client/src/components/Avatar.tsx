// Initials on a gradient picked from the name, so each person keeps the same colours.
const GRADIENTS: [string, string][] = [
  ["#6d7bff", "#4a3fd6"],
  ["#ff8a5c", "#e0473f"],
  ["#3cc9a8", "#1f8a8a"],
  ["#d65bd0", "#8f2bb5"],
  ["#ffc04d", "#e8822a"],
  ["#5aa8ff", "#2f62e0"],
  ["#8ccf63", "#3f8f4e"],
  ["#ff6f8e", "#c4335a"],
];

export function Avatar({ name, online, group }: { name: string; online?: boolean; group?: boolean }) {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  const initials = name
    .split(/[\s@.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("");
  const [from, to] = GRADIENTS[Math.abs(hash) % GRADIENTS.length];
  return (
    <span
      className={`avatar ${group ? "group" : ""}`}
      style={{ background: `linear-gradient(135deg, ${from}, ${to})` }}
    >
      {initials || "?"}
      {online && <span className="online-dot" aria-label="online" />}
    </span>
  );
}
