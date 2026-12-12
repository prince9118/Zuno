import { create } from "zustand";
import { ApiError, api, setToken, setUnauthorizedHandler } from "./api";
import { applyChanges, contiguousSeq, highestSeq, lowestSeq, mergeConversation, mergeMessages } from "./messages";
import { ChatSocket, type SocketStatus } from "./socket";
import type { Attachment, ChatMessage, ChatSettings, Conversation, Message, Quoted, ServerEvent, User } from "./types";
import { forgetPush } from "./push";
import { checkFile, imageSize, localPreviews, uploadFile } from "./uploads";

const TOKEN_KEY = "zuno.token";
const PAGE_SIZE = 50;
const TYPING_SHOW_MS = 3_000;
const TYPING_SEND_EVERY_MS = 2_500;

type State = {
  me: User | null;
  booting: boolean;
  status: SocketStatus;
  conversations: Record<string, Conversation>;
  messages: Record<string, ChatMessage[]>;
  hasOlder: Record<string, boolean>;
  activeId: string | null;
  /** conversationId → userId → time the "typing..." label should disappear */
  typing: Record<string, Record<string, number>>;
  /** A short message for the user, such as why an edit was refused. */
  notice: string | null;
  /**
   * A message to scroll to and flash, from a search result. `at` changes on
   * every request, so picking the same result twice works.
   */
  highlight: { conversationId: string; messageId: string; at: number } | null;

  restoreSession: () => Promise<void>;
  authenticate: (mode: "login" | "register", data: { email: string; password: string; name?: string }) => Promise<void>;
  logout: () => void;
  openConversation: (id: string | null) => Promise<void>;
  startDirectChat: (userId: string) => Promise<void>;
  createGroup: (title: string, memberIds: string[]) => Promise<void>;
  renameGroup: (id: string, title: string) => Promise<void>;
  /** Pin, mute or archive a chat; a failure shows as a notice. */
  chatSettings: (id: string, settings: ChatSettings) => Promise<void>;
  addMembers: (id: string, userIds: string[]) => Promise<void>;
  removeMember: (id: string, userId: string) => Promise<void>;
  leaveGroup: (id: string) => Promise<void>;
  loadOlder: (id: string) => Promise<void>;
  /** Sends a text message, optionally as a reply to another message. */
  sendMessage: (conversationId: string, body: string, replyTo?: Message) => void;
  editMessage: (message: Message, body: string) => Promise<void>;
  deleteMessage: (message: Message) => Promise<void>;
  /** Sets your reaction to a message; null removes it. */
  react: (message: Message, emoji: string | null) => Promise<void>;
  showNotice: (text: string) => void;
  /** Uploads a file, then sends it as a message with an optional caption. */
  sendFile: (conversationId: string, file: File, caption?: string, details?: VoiceDetails) => Promise<void>;
  /** Sends a recorded voice note. */
  sendVoice: (conversationId: string, recording: { blob: Blob; duration: number; waveform: number[] }) => Promise<void>;
  /** Opens a chat at a message, loading older history until it is there. */
  showMessage: (conversationId: string, messageId: string, seq: number) => Promise<void>;
  retry: (clientMsgId: string) => void;
  notifyTyping: (conversationId: string) => void;
  markRead: (conversationId: string) => void;
};

const socket = new ChatSocket({
  getToken: () => localStorage.getItem(TOKEN_KEY),
  onEvent: (e) => handleEvent(e),
  onStatus: (status) => useChat.setState({ status }),
  onReady: () => void resync(),
  onAuthFailed: () => useChat.getState().logout(),
});

const lastTypingSent: Record<string, number> = {};
/**
 * conversationId → highest change number whose effect we hold. Only for chats
 * whose messages are loaded. After a reconnect, everything that changed after
 * it is fetched (see catchUp).
 */
const changeCursor = new Map<string, number>();
const NOTICE_MS = 4_000;

type VoiceDetails = { duration: number; waveform: number[] };
let noticeTimer: ReturnType<typeof setTimeout> | undefined;
/** Files of messages still sending, kept so a failed upload can be retried. */
const pendingFiles = new Map<string, File>();

export const useChat = create<State>()((set, get) => ({
  me: null,
  booting: true,
  status: "offline",
  conversations: {},
  messages: {},
  hasOlder: {},
  activeId: null,
  typing: {},
  notice: null,
  highlight: null,

  async restoreSession() {
    const token = localStorage.getItem(TOKEN_KEY);
    if (!token) return set({ booting: false });
    setToken(token);
    try {
      const { user } = await api.me();
      set({ me: user });
      await startSession();
    } catch {
      get().logout();
    } finally {
      set({ booting: false });
    }
  },

  async authenticate(mode, data) {
    const { user, token } = mode === "login" ? await api.login(data) : await api.register(data);
    // Stored in localStorage so a refresh keeps you signed in. Any script on the
    // page can read it, so an XSS bug would leak it; an httpOnly cookie avoids
    // that, at the cost of CSRF protection. A deliberate trade-off for now.
    localStorage.setItem(TOKEN_KEY, token);
    setToken(token);
    set({ me: user });
    await startSession();
  },

  logout() {
    socket.stop();
    void forgetPush(localStorage.getItem(TOKEN_KEY));
    localStorage.removeItem(TOKEN_KEY);
    setToken(null);
    changeCursor.clear();
    set({ me: null, conversations: {}, messages: {}, hasOlder: {}, activeId: null, typing: {}, notice: null, highlight: null, status: "offline" });
  },

  async openConversation(id) {
    set({ activeId: id });
    if (!id) return;
    if (!get().messages[id]) {
      // Read before fetching: the page is at least as new as this, so every
      // change up to it is already in the page.
      const changesSeen = get().conversations[id]?.lastChangeSeq ?? 0;
      const { messages } = await api.messages(id, { limit: PAGE_SIZE });
      if (!changeCursor.has(id)) changeCursor.set(id, changesSeen);
      addMessages(id, messages);
      set((s) => ({ hasOlder: { ...s.hasOlder, [id]: messages.length === PAGE_SIZE } }));
    }
    get().markRead(id);
  },

  async startDirectChat(userId) {
    const { conversation } = await api.openDirect(userId);
    upsertConversation(conversation);
    await get().openConversation(conversation.id);
  },

  async createGroup(title, memberIds) {
    const { conversation } = await api.createGroup(title, memberIds);
    upsertConversation(conversation);
    await get().openConversation(conversation.id);
  },

  // For group changes the REST response updates this tab straight away; the
  // conversation.updated and message.new events update everyone else.
  async chatSettings(id, settings) {
    try {
      upsertConversation((await api.chatSettings(id, settings)).conversation);
      // Archiving the open chat closes it: it is no longer in the list you came from.
      if (settings.archived && get().activeId === id) set({ activeId: null });
    } catch (err) {
      get().showNotice(err instanceof ApiError ? err.message : "Couldn't reach the server. Try again.");
    }
  },

  async renameGroup(id, title) {
    upsertConversation((await api.renameGroup(id, title)).conversation);
  },

  async addMembers(id, userIds) {
    upsertConversation((await api.addMembers(id, userIds)).conversation);
  },

  async removeMember(id, userId) {
    await api.removeMember(id, userId);
    await refreshConversation(id);
  },

  async leaveGroup(id) {
    await api.removeMember(id, get().me!.id);
    forgetConversation(id);
  },

  async loadOlder(id) {
    const before = lowestSeq(get().messages[id] ?? []);
    if (!before || before <= 1 || !get().hasOlder[id]) return;
    const { messages } = await api.messages(id, { before, limit: PAGE_SIZE });
    addMessages(id, messages);
    set((s) => ({ hasOlder: { ...s.hasOlder, [id]: messages.length === PAGE_SIZE } }));
  },

  sendMessage(conversationId, body, replyTo) {
    const me = get().me!;
    const message: ChatMessage = {
      status: "pending",
      conversationId,
      senderId: me.id,
      // Generated once, here. Every retry of this message reuses it, which is
      // what lets the server recognise a retry and not store it twice.
      clientMsgId: crypto.randomUUID(),
      body,
      createdAt: new Date().toISOString(),
      ...(replyTo && { replyToId: replyTo.id, replyTo: quoteOf(replyTo) }),
    };
    set((s) => ({ messages: { ...s.messages, [conversationId]: [...(s.messages[conversationId] ?? []), message] } }));
    // The recipient hides "typing…" when this message arrives, so the next
    // keystroke must be allowed to show it again straight away.
    delete lastTypingSent[conversationId];
    // If we're offline this returns false and the message stays pending.
    // resync() sends every pending message once the socket is back.
    sendPending(message);
  },

  // Edits, deletes and reactions wait for the server instead of changing the
  // screen first: they can be refused (too late to edit, deleted meanwhile),
  // and undoing a change the user already saw is worse than a short wait.
  // Offline, they fail straight away with a clear message.
  async editMessage(message, body) {
    await change(() => api.editMessage(message.conversationId, message.id, body));
  },

  async deleteMessage(message) {
    await change(() => api.deleteMessage(message.conversationId, message.id));
  },

  async react(message, emoji) {
    await change(() => api.react(message.conversationId, message.id, emoji));
  },

  showNotice(text) {
    clearTimeout(noticeTimer);
    set({ notice: text });
    noticeTimer = setTimeout(() => set({ notice: null }), NOTICE_MS);
  },

  async sendFile(conversationId, file, caption = "", details) {
    const me = get().me!;
    const problem = checkFile(file);
    const dimensions = await imageSize(file);
    const clientMsgId = crypto.randomUUID();
    const contentType = file.type || "application/octet-stream";
    // Photos and voice notes show (or play) from the local copy while they upload.
    if (dimensions || details) localPreviews.set(clientMsgId, URL.createObjectURL(file));
    const message: ChatMessage = {
      status: problem ? "failed" : "pending",
      error: problem ?? undefined,
      conversationId,
      senderId: me.id,
      clientMsgId,
      body: caption,
      createdAt: new Date().toISOString(),
      file: { name: file.name, contentType, size: file.size, ...dimensions, ...details },
    };
    set((s) => ({ messages: { ...s.messages, [conversationId]: [...(s.messages[conversationId] ?? []), message] } }));
    if (problem) return;
    pendingFiles.set(clientMsgId, file);
    await uploadAndSend(clientMsgId);
  },

  async sendVoice(conversationId, { blob, duration, waveform }) {
    // The server accepts a plain content type: "audio/webm;codecs=opus" → "audio/webm".
    const type = blob.type.split(";")[0] || "audio/webm";
    const extension = type === "audio/mp4" ? "m4a" : type.split("/")[1];
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    const file = new File([blob], `voice-${stamp}.${extension}`, { type });
    await get().sendFile(conversationId, file, "", { duration, waveform });
  },

  async showMessage(conversationId, messageId, seq) {
    await get().openConversation(conversationId);
    // Page back until the message is loaded. Search finds recent messages
    // first, so this is usually one page or none.
    for (;;) {
      const lowest = lowestSeq(get().messages[conversationId] ?? []);
      if (lowest === undefined || lowest <= seq || !get().hasOlder[conversationId]) break;
      await get().loadOlder(conversationId);
    }
    set({ highlight: { conversationId, messageId, at: Date.now() } });
  },

  retry(clientMsgId) {
    const message = findMessage(clientMsgId);
    if (!message || message.status !== "failed") return;
    // A file message whose upload failed, or whose upload the server refused,
    // is uploaded again. The clientMsgId stays the same either way.
    if (pendingFiles.has(clientMsgId)) {
      void uploadAndSend(clientMsgId);
      return;
    }
    if (message.file && !message.attachment) return; // the file is gone (page was reloaded)
    updateMessage(clientMsgId, { status: "pending", error: undefined });
    sendPending({ ...message, status: "pending" });
  },

  notifyTyping(conversationId) {
    const now = Date.now();
    if (now - (lastTypingSent[conversationId] ?? 0) < TYPING_SEND_EVERY_MS) return;
    lastTypingSent[conversationId] = now;
    socket.send({ type: "typing", conversationId });
  },

  markRead(conversationId) {
    const { me, activeId, conversations, messages } = get();
    const conversation = conversations[conversationId];
    if (!me || !conversation || activeId !== conversationId || document.visibilityState !== "visible") return;
    const seq = Math.max(highestSeq(messages[conversationId] ?? []), conversation.lastSeq);
    const mine = conversation.members.find((m) => m.id === me.id);
    if (!mine || mine.lastReadSeq >= seq) return;
    socket.send({ type: "message.read", conversationId, seq });
    updateMember(conversationId, me.id, { lastReadSeq: seq, lastDeliveredSeq: Math.max(mine.lastDeliveredSeq, seq) });
  },
}));

setUnauthorizedHandler(() => useChat.getState().logout());

document.addEventListener("visibilitychange", () => {
  const { activeId, markRead } = useChat.getState();
  if (activeId) markRead(activeId);
});

async function startSession() {
  const { conversations } = await api.conversations();
  useChat.setState({ conversations: Object.fromEntries(conversations.map((c) => [c.id, c])) });
  socket.start();
}

/**
 * Runs every time the socket (re)authenticates. While we were offline we may
 * have missed messages and receipts, and our own sends may not have arrived.
 */
async function resync() {
  const { me } = useChat.getState();
  if (!me) return;

  // 1. Resend everything still pending, oldest first. Same clientMsgId, so a
  //    message that did reach the server before the drop is not stored twice.
  for (const list of Object.values(useChat.getState().messages)) {
    for (const m of list) {
      // A file still uploading is sent by uploadAndSend once the upload is done.
      if (m.status === "pending" && !m.uploading) sendPending(m);
    }
  }

  // 2. Refresh the chat list: new chats, unread counts and everyone's ticks.
  const { conversations } = await api.conversations();
  const current = new Set(conversations.map((c) => c.id));
  for (const id of Object.keys(useChat.getState().conversations)) {
    if (!current.has(id)) forgetConversation(id); // removed from it while offline
  }
  for (const c of conversations) upsertConversation(c);

  // 3. Fetch what we missed in every chat whose history we've loaded.
  await Promise.all(Object.keys(useChat.getState().messages).map(catchUp));

  // 4. Tell senders this device has now received their messages (✓✓).
  for (const c of conversations) {
    const mine = c.members.find((m) => m.id === me.id);
    if (mine && c.lastSeq > mine.lastDeliveredSeq) {
      socket.send({ type: "message.delivered", conversationId: c.id, seq: c.lastSeq });
    }
  }

  const { activeId, markRead } = useChat.getState();
  if (activeId) markRead(activeId);
}

const catchingUp = new Map<string, Promise<void>>();

/**
 * Fetches every message after the last gap-free point in a chat. Runs at most
 * once at a time per chat; a second caller waits for the run in progress.
 */
function catchUp(conversationId: string): Promise<void> {
  const running = catchingUp.get(conversationId);
  if (running) return running;
  const run = (async () => {
    try {
      let after = contiguousSeq(useChat.getState().messages[conversationId] ?? []);
      for (;;) {
        const { messages } = await api.messages(conversationId, { after, limit: 100 });
        addMessages(conversationId, messages);
        if (messages.length < 100) break;
        after = messages[messages.length - 1].seq;
      }
      // Then edits, deletes and reactions to messages we already had.
      let changedAfter = changeCursor.get(conversationId) ?? 0;
      for (;;) {
        const { messages, lastChangeSeq = 0 } = await api.messages(conversationId, { changedAfter, limit: 100 });
        changeMessages(conversationId, messages);
        if (messages.length < 100) {
          // Every change up to lastChangeSeq is applied now, including the
          // ones to messages we can't see and so never receive.
          changeCursor.set(conversationId, Math.max(changeCursor.get(conversationId) ?? 0, lastChangeSeq));
          break;
        }
        changedAfter = messages[messages.length - 1].changeSeq;
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) forgetConversation(conversationId);
      else throw err;
    } finally {
      catchingUp.delete(conversationId);
    }
  })();
  catchingUp.set(conversationId, run);
  return run;
}

async function handleEvent(event: ServerEvent) {
  const { me } = useChat.getState();
  if (!me) return;

  switch (event.type) {
    case "message.ack":
      pendingFiles.delete(event.clientMsgId);
      addMessages(event.message.conversationId, [event.message]);
      bumpConversation(event.message);
      return;

    case "message.new": {
      const { message } = event;
      const id = message.conversationId;
      // Someone started a new chat with us: fetch it so it appears in the list.
      if (!useChat.getState().conversations[id]) {
        try {
          upsertConversation((await api.conversation(id)).conversation);
        } catch {
          return; // already removed from it again
        }
      }
      addMessages(id, [message]);
      bumpConversation(message);
      clearTyping(id, message.senderId);

      // A message arrived with a hole before it (one was lost on a socket that
      // died without us noticing). Fetch the hole now rather than at next reconnect.
      const loaded = useChat.getState().messages[id];
      if (loaded && contiguousSeq(loaded) < highestSeq(loaded)) void catchUp(id);

      if (message.senderId !== me.id) {
        socket.send({ type: "message.delivered", conversationId: id, seq: message.seq });
        useChat.getState().markRead(id); // no-op unless this chat is open and visible
      }
      return;
    }

    case "message.updated": {
      const { message } = event;
      const id = message.conversationId;
      if (!useChat.getState().messages[id]) {
        // Chat not loaded: only the preview in the chat list can be affected.
        updateLastMessage(message);
        return;
      }
      const seen = changeCursor.get(id) ?? 0;
      changeMessages(id, [message]);
      // Change numbers are handed out one at a time. A jump means an update
      // was lost on its way to us: fetch the missing ones now.
      if (message.changeSeq > seen + 1) void catchUp(id);
      return;
    }

    case "receipt": {
      const field = event.kind === "read" ? "lastReadSeq" : "lastDeliveredSeq";
      const member = useChat.getState().conversations[event.conversationId]?.members.find((m) => m.id === event.userId);
      if (!member) return;
      updateMember(event.conversationId, event.userId, {
        [field]: Math.max(member[field], event.seq),
        ...(event.kind === "read" && { lastDeliveredSeq: Math.max(member.lastDeliveredSeq, event.seq) }),
      });
      return;
    }

    case "typing": {
      const until = Date.now() + TYPING_SHOW_MS;
      useChat.setState((s) => ({
        typing: { ...s.typing, [event.conversationId]: { ...s.typing[event.conversationId], [event.userId]: until } },
      }));
      setTimeout(() => {
        if (useChat.getState().typing[event.conversationId]?.[event.userId] === until) {
          clearTyping(event.conversationId, event.userId);
        }
      }, TYPING_SHOW_MS);
      return;
    }

    case "presence":
      // Update this person in every chat they share with us.
      for (const c of Object.values(useChat.getState().conversations)) {
        if (c.members.some((m) => m.id === event.userId)) {
          updateMember(c.id, event.userId, { online: event.online, lastSeenAt: event.lastSeenAt });
        }
      }
      return;

    case "conversation.updated":
      await refreshConversation(event.conversationId);
      return;

    case "conversation.removed":
      forgetConversation(event.conversationId);
      return;

    case "error":
      if (event.ref) updateMessage(event.ref, { status: "failed", error: event.message });
      else console.warn("Server error:", event);
      return;
  }
}

// ---- small state helpers -------------------------------------------------

function addMessages(conversationId: string, incoming: Message[]) {
  useChat.setState((s) => ({
    messages: { ...s.messages, [conversationId]: mergeMessages(s.messages[conversationId] ?? [], incoming) },
  }));
}

/**
 * Applies newer versions of loaded messages and moves the change cursor
 * forward. The cursor only advances without gaps, so a lost update is
 * fetched again rather than skipped.
 */
function changeMessages(conversationId: string, changed: Message[]) {
  if (changed.length === 0) return;
  useChat.setState((s) => {
    const list = s.messages[conversationId];
    return list ? { messages: { ...s.messages, [conversationId]: applyChanges(list, changed) } } : {};
  });
  let cursor = changeCursor.get(conversationId) ?? 0;
  for (const m of [...changed].sort((a, b) => a.changeSeq - b.changeSeq)) {
    if (m.changeSeq === cursor + 1) cursor = m.changeSeq;
  }
  changeCursor.set(conversationId, cursor);
  for (const m of changed) updateLastMessage(m);
}

/** Keeps the chat list preview in step when its last message changes. */
function updateLastMessage(message: Message) {
  const c = useChat.getState().conversations[message.conversationId];
  if (!c?.lastMessage || c.lastMessage.id !== message.id || c.lastMessage.changeSeq >= message.changeSeq) return;
  upsertConversation({ ...c, lastMessage: message, lastChangeSeq: Math.max(c.lastChangeSeq, message.changeSeq) });
}

/** Runs an edit, delete or reaction request and applies the result, or tells the user why it failed. */
async function change(request: () => Promise<{ message: Message }>) {
  const { status, showNotice } = useChat.getState();
  if (status !== "online") return showNotice("You're offline. Try again when you're back online.");
  try {
    const { message } = await request();
    changeMessages(message.conversationId, [message]);
  } catch (err) {
    showNotice(err instanceof ApiError ? err.message : "Couldn't reach the server. Try again.");
  }
}

/** What a reply shows of the message it answers, before the server has stored the reply. */
function quoteOf(m: Message): Quoted {
  const { id, seq, senderId, kind, body, attachment, deletedAt } = m;
  return { id, seq, senderId, kind, body, attachment, deletedAt };
}

async function refreshConversation(id: string) {
  try {
    upsertConversation((await api.conversation(id)).conversation);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) forgetConversation(id);
  }
}

/** Drops a chat we are no longer in, closing it if it is open. */
function forgetConversation(id: string) {
  useChat.setState((s) => {
    const { [id]: _c, ...conversations } = s.conversations;
    const { [id]: _m, ...messages } = s.messages;
    changeCursor.delete(id);
    return { conversations, messages, activeId: s.activeId === id ? null : s.activeId };
  });
}

function upsertConversation(conversation: Conversation) {
  useChat.setState((s) => ({
    conversations: { ...s.conversations, [conversation.id]: mergeConversation(s.conversations[conversation.id], conversation) },
  }));
}

function bumpConversation(message: Message) {
  const { conversations, me } = useChat.getState();
  const c = conversations[message.conversationId];
  if (!c || message.seq < c.lastSeq) return;
  upsertConversation({
    ...c,
    lastSeq: message.seq,
    lastMessage: message,
    updatedAt: message.createdAt,
    // Your own message (from this or another device) is read by definition,
    // matching what the server records.
    members:
      message.senderId === me?.id
        ? c.members.map((m) =>
            m.id === me.id
              ? { ...m, lastReadSeq: Math.max(m.lastReadSeq, message.seq), lastDeliveredSeq: Math.max(m.lastDeliveredSeq, message.seq) }
              : m,
          )
        : c.members,
  });
}

function updateMember(conversationId: string, userId: string, patch: Partial<Conversation["members"][number]>) {
  const c = useChat.getState().conversations[conversationId];
  if (!c) return;
  upsertConversation({ ...c, members: c.members.map((m) => (m.id === userId ? { ...m, ...patch } : m)) });
}

function findMessage(clientMsgId: string) {
  for (const list of Object.values(useChat.getState().messages)) {
    const found = list.find((m) => m.clientMsgId === clientMsgId);
    if (found) return found;
  }
}

type PendingPatch = {
  status: "pending" | "failed";
  error?: string;
  attachment?: Attachment;
  uploading?: boolean;
  progress?: number;
};

function sendPending(m: Extract<ChatMessage, { status: "pending" | "failed" }>) {
  socket.send({
    type: "message.send",
    conversationId: m.conversationId,
    clientMsgId: m.clientMsgId,
    body: m.body,
    ...(m.attachment && { attachment: m.attachment }),
    ...(m.replyToId && { replyToId: m.replyToId }),
  });
}

/**
 * Uploads the file of a pending message, then sends the message. While the
 * upload runs the message is "pending" with uploading set, which keeps
 * resync() from sending it without its attachment.
 */
async function uploadAndSend(clientMsgId: string) {
  const file = pendingFiles.get(clientMsgId);
  const message = findMessage(clientMsgId);
  if (!file || !message || message.status === "sent") return;
  const f = message.file;
  const details = {
    ...(f?.width && f?.height && { width: f.width, height: f.height }),
    ...(f?.duration !== undefined && { duration: f.duration, waveform: f.waveform }),
  };
  updateMessage(clientMsgId, { status: "pending", error: undefined, attachment: undefined, uploading: true, progress: 0 });

  let attachment: Attachment;
  try {
    attachment = await uploadFile(message.conversationId, file, details, (progress) =>
      updateMessage(clientMsgId, { status: "pending", uploading: true, progress }),
    );
  } catch (err) {
    updateMessage(clientMsgId, { status: "failed", uploading: false, error: (err as Error).message });
    return;
  }
  updateMessage(clientMsgId, { status: "pending", uploading: false, progress: 1, attachment });
  const ready = findMessage(clientMsgId);
  if (ready && ready.status === "pending") sendPending(ready);
}

function updateMessage(clientMsgId: string, patch: PendingPatch) {
  const message = findMessage(clientMsgId);
  if (!message || message.status === "sent") return;
  const id = message.conversationId;
  useChat.setState((s) => ({
    messages: { ...s.messages, [id]: s.messages[id].map((m) => (m.clientMsgId === clientMsgId ? { ...message, ...patch } : m)) },
  }));
}

function clearTyping(conversationId: string, userId: string) {
  useChat.setState((s) => {
    const { [userId]: _, ...rest } = s.typing[conversationId] ?? {};
    return { typing: { ...s.typing, [conversationId]: rest } };
  });
}
