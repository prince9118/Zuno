// Shapes returned by the server. Kept in step with server/src by hand for now;
// a shared package can replace this once the project grows.

export type User = { id: string; email: string; name: string | null };

export type Member = User & {
  online: boolean;
  lastSeenAt: string | null;
  role: "MEMBER" | "ADMIN";
  lastDeliveredSeq: number;
  lastReadSeq: number;
};

/** An image or file in object storage. Fetch a download link with api.attachmentUrl. */
export type Attachment = {
  key: string;
  name: string;
  contentType: string;
  size: number;
  width?: number;
  height?: number;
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
  updatedAt: string;
  lastMessage: Message | null;
  members: Member[];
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
      file?: { name: string; contentType: string; size: number; width?: number; height?: number };
    };

export type ServerEvent =
  | { type: "auth.ok"; userId: string }
  | { type: "message.ack"; clientMsgId: string; message: Message }
  | { type: "message.new"; message: Message }
  | { type: "receipt"; kind: "delivered" | "read"; conversationId: string; userId: string; seq: number }
  | { type: "typing"; conversationId: string; userId: string }
  | { type: "presence"; userId: string; online: boolean; lastSeenAt: string | null }
  | { type: "conversation.updated"; conversationId: string }
  | { type: "conversation.removed"; conversationId: string }
  | { type: "error"; code: string; message: string; ref?: string };

export type ClientEvent =
  | { type: "message.send"; conversationId: string; clientMsgId: string; body: string; attachment?: Attachment }
  | { type: "message.delivered" | "message.read"; conversationId: string; seq: number }
  | { type: "typing"; conversationId: string };
