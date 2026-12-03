function dayOffset(date: Date) {
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.round((startOf(new Date()) - startOf(date)) / 86_400_000);
}

/** Time for today, "Yesterday", otherwise a short date. Used in the chat list. */
export function formatTime(iso: string) {
  const date = new Date(iso);
  const offset = dayOffset(date);
  if (offset === 0) return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (offset === 1) return "Yesterday";
  return date.toLocaleDateString([], { day: "numeric", month: "short" });
}

/** Label for the date separators inside a chat. */
export function formatDay(iso: string) {
  const date = new Date(iso);
  const offset = dayOffset(date);
  if (offset === 0) return "Today";
  if (offset === 1) return "Yesterday";
  return date.toLocaleDateString([], { dateStyle: "medium" });
}

export function formatClock(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
