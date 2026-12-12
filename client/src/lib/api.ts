import type { ChatSettings, Conversation, Message, User } from "./types";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

let token: string | null = null;
let onUnauthorized: () => void = () => {};

export function setToken(value: string | null) {
  token = value;
}

/** Called when the server rejects the token (expired or invalid). */
export function setUnauthorizedHandler(handler: () => void) {
  onUnauthorized = handler;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(token && { authorization: `Bearer ${token}` }),
      ...init.headers,
    },
  });
  const body = await res.json().catch(() => ({}));
  if (res.status === 204) return undefined as T;
  if (!res.ok) {
    if (res.status === 401 && token) onUnauthorized();
    const message =
      typeof body.error === "string" ? body.error : (Object.values(body.error ?? {}).flat()[0] as string);
    throw new ApiError(res.status, message || `Request failed (${res.status})`);
  }
  return body as T;
}

type AuthResponse = { user: User; token: string };

export const api = {
  pushPublicKey: () => request<{ publicKey: string }>("/push/public-key"),

  subscribePush: (subscription: PushSubscriptionJSON) =>
    request<void>("/push/subscriptions", { method: "POST", body: JSON.stringify(subscription) }),

  unsubscribePush: (endpoint: string) =>
    request<void>("/push/subscriptions", { method: "DELETE", body: JSON.stringify({ endpoint }) }),

  register: (data: { email: string; password: string; name?: string }) =>
    request<AuthResponse>("/auth/register", { method: "POST", body: JSON.stringify(data) }),

  login: (data: { email: string; password: string }) =>
    request<AuthResponse>("/auth/login", { method: "POST", body: JSON.stringify(data) }),

  me: () => request<{ user: User }>("/auth/me"),

  searchUsers: (q: string) => request<{ users: User[] }>(`/users/search?q=${encodeURIComponent(q)}`),

  conversations: () => request<{ conversations: Conversation[] }>("/conversations"),

  conversation: (id: string) => request<{ conversation: Conversation }>(`/conversations/${id}`),

  openDirect: (userId: string) =>
    request<{ conversation: Conversation }>("/conversations/direct", {
      method: "POST",
      body: JSON.stringify({ userId }),
    }),

  createGroup: (title: string, memberIds: string[]) =>
    request<{ conversation: Conversation }>("/conversations/group", {
      method: "POST",
      body: JSON.stringify({ title, memberIds }),
    }),

  /** Pin, mute or archive a chat, for you only. */
  chatSettings: (id: string, settings: ChatSettings) =>
    request<{ conversation: Conversation }>(`/conversations/${id}/settings`, {
      method: "PATCH",
      body: JSON.stringify(settings),
    }),

  renameGroup: (id: string, title: string) =>
    request<{ conversation: Conversation }>(`/conversations/${id}`, { method: "PATCH", body: JSON.stringify({ title }) }),

  addMembers: (id: string, userIds: string[]) =>
    request<{ conversation: Conversation }>(`/conversations/${id}/members`, {
      method: "POST",
      body: JSON.stringify({ userIds }),
    }),

  /** Removing yourself means leaving the group. */
  removeMember: (id: string, userId: string) =>
    request<void>(`/conversations/${id}/members/${userId}`, { method: "DELETE" }),

  requestUpload: (data: { conversationId: string; name: string; contentType: string; size: number }) =>
    request<{ key: string; url: string; expiresIn: number }>("/uploads", { method: "POST", body: JSON.stringify(data) }),

  attachmentUrl: (conversationId: string, messageId: string) =>
    request<{ url: string; expiresAt: string }>(`/conversations/${conversationId}/messages/${messageId}/attachment`),

  editMessage: (conversationId: string, messageId: string, body: string) =>
    request<{ message: Message }>(`/conversations/${conversationId}/messages/${messageId}`, {
      method: "PATCH",
      body: JSON.stringify({ body }),
    }),

  deleteMessage: (conversationId: string, messageId: string) =>
    request<{ message: Message }>(`/conversations/${conversationId}/messages/${messageId}`, { method: "DELETE" }),

  /** Sets your reaction, replacing any earlier one; null removes it. */
  react: (conversationId: string, messageId: string, emoji: string | null) =>
    request<{ message: Message }>(`/conversations/${conversationId}/messages/${messageId}/reaction`, {
      method: emoji ? "PUT" : "DELETE",
      ...(emoji && { body: JSON.stringify({ emoji }) }),
    }),

  searchMessages: (q: string, conversationId?: string) => {
    const params = new URLSearchParams({ q, ...(conversationId && { conversationId }) });
    return request<{ messages: Message[] }>(`/search/messages?${params}`);
  },

  messages: (id: string, opts: { before?: number; after?: number; changedAfter?: number; limit?: number } = {}) => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(opts)) if (v !== undefined) params.set(k, String(v));
    // With changedAfter, lastChangeSeq says how far the server has checked.
    return request<{ messages: Message[]; lastChangeSeq?: number }>(`/conversations/${id}/messages?${params}`);
  },
};
