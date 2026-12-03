import { useEffect } from "react";
import { AuthScreen } from "./components/AuthScreen";
import { ChatWindow } from "./components/ChatWindow";
import { Sidebar } from "./components/Sidebar";
import { useChat } from "./lib/store";

export function App() {
  const me = useChat((s) => s.me);
  const booting = useChat((s) => s.booting);
  const activeId = useChat((s) => s.activeId);

  useEffect(() => {
    useChat.getState().restoreSession();
  }, []);

  if (booting) return <div className="splash">Zuno</div>;
  if (!me) return <AuthScreen />;

  return (
    <div className={`layout ${activeId ? "has-active" : ""}`}>
      <Sidebar />
      {activeId ? (
        <ChatWindow key={activeId} conversationId={activeId} />
      ) : (
        <main className="empty-state">
          <h2>Zuno</h2>
          <p>Pick a chat, or start a new one with the + button.</p>
        </main>
      )}
    </div>
  );
}
