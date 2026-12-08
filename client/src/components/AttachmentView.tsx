import { useEffect, useState } from "react";
import type { ChatMessage } from "../lib/types";
import { DownloadIcon, FileIcon } from "./Icons";
import { attachmentUrl, formatBytes, isInlineImage, isVoiceNote, localPreviews } from "../lib/uploads";
import { VoiceNote } from "./VoiceNote";

const MAX_W = 280;
const MAX_H = 320;

/** Fits an image into the bubble while keeping its shape, so space is reserved before it loads. */
function boxFor(width?: number, height?: number) {
  if (!width || !height) return { width: MAX_W, height: 200 };
  const scale = Math.min(1, MAX_W / width, MAX_H / height);
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

/** The photo or file of a message, while it uploads and after it is sent. */
export function AttachmentView({ message }: { message: ChatMessage }) {
  const info = message.attachment ?? (message.status !== "sent" ? message.file : undefined);
  const sentId = message.status === "sent" ? message.id : null;
  const local = localPreviews.get(message.clientMsgId);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!sentId || !info) return;
    let live = true;
    attachmentUrl(message.conversationId, sentId)
      .then((u) => live && setUrl(u))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [sentId, message.conversationId, info]);

  if (!info) return null;
  const uploading = message.status !== "sent" && message.uploading;
  const progress = message.status !== "sent" ? message.progress ?? 0 : 1;

  if (isVoiceNote(info)) {
    return (
      <div className="attachment-voice">
        <VoiceNote src={url ?? local ?? null} duration={info.duration!} waveform={info.waveform} />
        {uploading && <Progress value={progress} />}
      </div>
    );
  }

  if (isInlineImage(info.contentType)) {
    const box = boxFor(info.width, info.height);
    const src = url ?? local;
    return (
      <div className="attachment-image" style={box}>
        {src ? (
          <a href={url ?? undefined} target="_blank" rel="noreferrer" onClick={(e) => !url && e.preventDefault()}>
            <img src={src} alt={info.name} width={box.width} height={box.height} />
          </a>
        ) : (
          <div className="attachment-placeholder">{failed ? "Photo unavailable" : "Loading…"}</div>
        )}
        {uploading && <Progress value={progress} />}
      </div>
    );
  }

  return (
    <div className="attachment-file">
      <span className="attachment-icon">
        <FileIcon size={22} />
      </span>
      <span className="attachment-name">
        <strong title={info.name}>{info.name}</strong>
        <small>{formatBytes(info.size)}</small>
      </span>
      {url && (
        <a className="attachment-download" href={url} download={info.name} title="Download">
          <DownloadIcon size={18} />
        </a>
      )}
      {uploading && <Progress value={progress} />}
    </div>
  );
}

function Progress({ value }: { value: number }) {
  return (
    <div className="upload-progress" role="progressbar" aria-valuenow={Math.round(value * 100)} aria-label="Uploading">
      <div style={{ width: `${Math.round(value * 100)}%` }} />
    </div>
  );
}
