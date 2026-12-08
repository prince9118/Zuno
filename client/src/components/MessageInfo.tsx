import { messageText, receiptsFor } from "../lib/messages";
import type { Conversation, Member, Message } from "../lib/types";
import { Avatar } from "./Avatar";
import { formatClock } from "./format";
import { CloseIcon } from "./Icons";
import { Ticks } from "./Ticks";

/**
 * Who has read and received one of your messages. Updates live: receipts move
 * members' markers, and the lists are worked out from those.
 */
export function MessageInfo({
  conversation,
  message,
  myId,
  onClose,
}: {
  conversation: Conversation;
  message: Message;
  myId: string;
  onClose: () => void;
}) {
  const { read, delivered, waiting } = receiptsFor(conversation, message.seq, myId);
  const everyone = read.length + delivered.length + waiting.length;

  return (
    <aside className="info-panel message-info" aria-label="Message info">
      <header className="chat-header">
        <button className="icon" title="Close" onClick={onClose}>
          <CloseIcon />
        </button>
        <div className="title">Message info</div>
      </header>
      <div className="info-body">
        <div className="info-preview">
          <div className="bubble-row mine run-start run-end">
            <div className="bubble sent">
              <span className="body">{messageText(message) || " "}</span>
              <span className="meta">{formatClock(message.createdAt)}</span>
            </div>
          </div>
        </div>

        {everyone === 0 ? <p className="muted pad">Nobody else was in the chat when you sent this.</p> : null}
        <ReceiptGroup title="Read by" tick="read" members={read} />
        <ReceiptGroup title="Delivered to" tick="delivered" members={delivered} />
        <ReceiptGroup title="Not delivered yet" tick="sent" members={waiting} />
        <p className="info-note">
          Zuno tracks how far each person has read rather than every single message, so it shows who has read this,
          but not exactly when.
        </p>
      </div>
    </aside>
  );
}

function ReceiptGroup({ title, tick, members }: { title: string; tick: "read" | "delivered" | "sent"; members: Member[] }) {
  if (members.length === 0) return null;
  return (
    <section className="receipt-group">
      <h4>
        <Ticks tick={tick} /> {title} <span className="muted">· {members.length}</span>
      </h4>
      <ul className="chat-list">
        {members.map((m) => (
          <li key={m.id} className="member-row">
            <Avatar name={m.name || m.email} online={m.online} />
            <div className="grow clip">
              <div className="title clip">{m.name || m.email}</div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
