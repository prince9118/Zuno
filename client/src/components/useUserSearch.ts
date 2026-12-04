import { useEffect, useState } from "react";
import { api } from "../lib/api";
import type { User } from "../lib/types";

/**
 * Debounced user search: waits until typing pauses for 250ms before calling
 * the API, and ignores responses for queries the user has already moved past.
 */
export function useUserSearch(query: string) {
  const [results, setResults] = useState<User[]>([]);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setResults([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      const { users } = await api.searchUsers(q);
      if (!cancelled) setResults(users);
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  return { results, searched: query.trim().length >= 2 };
}
