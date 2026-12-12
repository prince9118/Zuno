// Shapes returned by the server. Kept in step with server/src by hand for now;
// a shared package can replace this once the project grows.

export type User = { id: string; email: string; name: string | null };

export type Member = User & {
  online: boolean;
  lastSeenAt: string | null;
  role: "MEMBER" | "ADMIN";
  lastDeliveredSeq: number;
  lastReadSeq: number;
  /** Messages up to this seq were sent before they joined. */
  joinedSeq: number;
};

/** An image or file in object storage. Fetch a download link with api.attachmentUrl. */
export type Attachment = {
  key: string;
  name: string;
  contentType: string;
  size: number;
  width?: number;
  height?: number;
  /** Voice notes: length in seconds, measured while recording. */
  duration?: number;
  /** Voice notes: loudness over time, up to 64 bars from 0 to 31. */
  waveform?: number[];
};

export type Reaction = { userId: string; emoji: string };

/**
 * The message a reply quotes, as the server sent it with the reply.
 * `unavailable` means it is from before you joined, so its text is hidden.
 */
export type Quoted = {
  id: string;
  seq: number;
  senderId: string;
  kind: "TEXT" | "SYSTEM";
  body: string;
  attachment: Attachment | null;
  deletedAt: string | null;
  unavailable?: boolean;
};

export type Message = {
  id: string;
  conversationId: string;
  senderId: string;
  seq: number;
  clientMsgId: string;
  kind: "TEXT" | "SYSTEM";
  body: string;
  meta: SystemMeta | null;
  attachment: Attachment | null;
  replyToId: string | null;
  replyTo: Quoted | null;
  editedAt: string | null;
  /** Deleted for everyone: body and attachment are empty. */
  deletedAt: string | null;
  /** The conversation's change number when this message last changed; 0 if it never did. */
  changeSeq: number;
  reactions: Reaction[];
  createdAt: string;
};

/** What a SYSTEM message describes. "names" snapshots everyone it mentions. */
export type SystemMeta = { names: Record<string, string> } & (
  | { action: "created"; title: string }
  | { action: "added" | "removed"; userIds: string[] }
  | { action: "left" }
  | { action: "renamed"; title: string }
);

export type Conversation = {
  id: string;
  type: "DIRECT" | "GROUP";
  title: string | null;
  lastSeq: number;
  /** Highest change number (edit, delete, reaction) handed out in this chat. */
  lastChangeSeq: number;
  updatedAt: string;
  lastMessage: Message | null;
  members: Member[];
  /** Your own settings for this chat; nobody else sees them. */
  pinnedAt: string | null;
  /** Muted until then (year 9999 means always); null when not muted. */
  mutedUntil: string | null;
  archived: boolean;
};

export type ChatSettings = {
  pinned?: boolean;
  mute?: "8h" | "1w" | "always" | null;
  archived?: boolean;
};

/**
 * A message as the UI holds it. Until the server acks it, a message the user
 * sent has no id or seq yet: it is "pending", keyed only by its clientMsgId.
 */
export type ChatMessage =
  | (Message & { status: "sent" })
  | {
      status: "pending" | "failed";
      conversationId: string;
      senderId: string;
      clientMsgId: string;
      body: string;
      createdAt: string;
      error?: string;
      /** Set once the file is uploaded; the message is then sent like any other. */
      attachment?: Attachment;
      /** True while the file is still being uploaded to storage. */
      uploading?: boolean;
      /** Upload progress, 0 to 1. */
      progress?: number;
      /** Shown while uploading, so a photo appears instantly. */
      file?: Omit<Attachment, "key">;
      replyToId?: string;
      /** Shown while sending, so the quote appears instantly. */
      replyTo?: Quoted;
    };

export type ServerEvent =
  | { type: "auth.ok"; userId: string }
  | { type: "message.ack"; clientMsgId: string; message: Message }
  | { type: "message.new"; message: Message }
  | { type: "message.updated"; message: Message }
  | { type: "receipt"; kind: "delivered" | "read"; conversationId: string; userId: string; seq: number }
  | { type: "typing"; conversationId: string; userId: string }
  | { type: "presence"; userId: string; online: boolean; lastSeenAt: string | null }
  | { type: "conversation.updated"; conversationId: string }
  | { type: "conversation.removed"; conversationId: string }
  | { type: "error"; code: string; message: string; ref?: string };

export type ClientEvent =
  | {
      type: "message.send";
      conversationId: string;
      clientMsgId: string;
      body: string;
      attachment?: Attachment;
      replyToId?: string;
    }
  | { type: "message.delivered" | "message.read"; conversationId: string; seq: number }
  | { type: "typing"; conversationId: string };
