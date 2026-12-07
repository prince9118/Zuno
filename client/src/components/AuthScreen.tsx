import { useState, type FormEvent } from "react";
import { useChat } from "../lib/store";
import { DeliveryDemo } from "./DeliveryDemo";

export function AuthScreen() {
  const authenticate = useChat((s) => s.authenticate);
  const [mode, setMode] = useState<"login" | "register">("login");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await authenticate(mode, {
        email: String(form.get("email")),
        password: String(form.get("password")),
        ...(mode === "register" && form.get("name") && { name: String(form.get("name")) }),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth">
      <section className="auth-intro">
        <span className="wordmark">zuno</span>
        <h1>Messages that always arrive.</h1>
        <p>
          Chats stay in order and show when each message is delivered and read, even when your connection drops
          and comes back.
        </p>
        <DeliveryDemo />
      </section>

      <form className="auth-card" onSubmit={onSubmit} key={mode}>
        <h2>{mode === "login" ? "Welcome back" : "Create your account"}</h2>
        <p className="muted">{mode === "login" ? "Sign in to pick up where you left off." : "It takes less than a minute."}</p>

        {mode === "register" && (
          <label>
            Name
            <input name="name" autoComplete="name" maxLength={100} />
          </label>
        )}
        <label>
          Email
          <input name="email" type="email" autoComplete="email" required />
        </label>
        <label>
          Password
          <input
            name="password"
            type="password"
            autoComplete={mode === "login" ? "current-password" : "new-password"}
            minLength={mode === "register" ? 8 : undefined}
            required
          />
        </label>

        {error && <p className="error">{error}</p>}

        <button type="submit" disabled={busy}>
          {busy ? "Please wait…" : mode === "login" ? "Sign in" : "Create account"}
        </button>

        <button
          type="button"
          className="link"
          onClick={() => {
            setMode(mode === "login" ? "register" : "login");
            setError(null);
          }}
        >
          {mode === "login" ? "New here? Create an account" : "Already have an account? Sign in"}
        </button>
      </form>
    </div>
  );
}
