import { useEffect } from "react";
import { AuthScreen } from "./components/AuthScreen";
import { ChatWindow } from "./components/ChatWindow";
import { ChatIcon } from "./components/Icons";
import { Sidebar } from "./components/Sidebar";
import { onOpenChat, registerServiceWorker, reportActiveChat } from "./lib/push";
import { useChat } from "./lib/store";

export function App() {
  const me = useChat((s) => s.me);
  const booting = useChat((s) => s.booting);
  const activeId = useChat((s) => s.activeId);

  useEffect(() => {
    registerServiceWorker()?.catch((err) => console.warn("Service worker not registered:", err));
    useChat.getState().restoreSession();
    // A click on a notification focuses this tab and asks it to show that chat.
    return onOpenChat((id) => void useChat.getState().openConversation(id));
  }, []);

  // Opened from a notification while no tab was open: /?chat=<id>
  useEffect(() => {
    if (!me) return;
    const params = new URLSearchParams(location.search);
    const chat = params.get("chat");
    if (!chat) return;
    history.replaceState(null, "", location.pathname);
    void useChat.getState().openConversation(chat);
  }, [me]);

  useEffect(() => {
    reportActiveChat(document.visibilityState === "visible" ? activeId : null);
  }, [activeId]);

  if (booting)
    return (
      <div className="splash">
        <span className="wordmark">zuno</span>
      </div>
    );
  if (!me) return <AuthScreen />;

  return (
    <div className={`layout ${activeId ? "has-active" : ""}`}>
      <Sidebar />
      {activeId ? (
        <ChatWindow key={activeId} conversationId={activeId} />
      ) : (
        <main className="empty-state">
          <span className="empty-mark">
            <ChatIcon size={28} />
          </span>
          <h2>Pick a chat</h2>
          <p>Or press + to start a new chat or group.</p>
        </main>
      )}
    </div>
  );
}
