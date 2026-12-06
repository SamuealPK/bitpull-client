import { useEffect, useState } from "react";
import { api, post } from "./api.js";

function SignIn({ onDone }) {
  const [mode, setMode] = useState("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  // The ways to sign in that are on for this app (Google, GitHub, Apple, Microsoft, phone): none before publishing.
  const [providers, setProviders] = useState([]);
  useEffect(() => {
    api("/auth/providers").then((r) => setProviders(r.providers || [])).catch(() => setProviders([]));
  }, []);
  const names = { google: "Google", github: "GitHub", apple: "Apple", microsoft: "Microsoft", phone: "phone number" };
  const submit = async (e) => {
    e.preventDefault();
    setError("");
    try {
      await post(`/auth/${mode}`, { email, password });
      onDone();
    } catch (err) {
      setError(err.message);
    }
  };
  return (
    <form className="card" onSubmit={submit}>
      <h2>{mode === "signin" ? "Sign in" : "Create an account"}</h2>
      <input type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} required />
      <input type="password" placeholder="Password (8+ characters)" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} />
      {error && <p className="error">{error}</p>}
      <button type="submit">{mode === "signin" ? "Sign in" : "Sign up"}</button>
      {providers.length > 0 && <div className="or">or</div>}
      {providers.filter((p) => names[p]).map((p) => (
        <a key={p} className="button ghost" href={`/auth/${p}`}>Continue with {names[p]}</a>
      ))}
      <p className="small">
        {mode === "signin" ? "No account yet? " : "Already have an account? "}
        <button type="button" className="link" onClick={() => setMode(mode === "signin" ? "signup" : "signin")}>
          {mode === "signin" ? "Sign up" : "Sign in"}
        </button>
      </p>
    </form>
  );
}

function Notes() {
  const [notes, setNotes] = useState([]);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const load = () => api("/api/notes").then((r) => setNotes(r.notes)).catch((e) => setError(e.message));
  useEffect(() => {
    load();
  }, []);
  const add = async (e) => {
    e.preventDefault();
    try {
      await post("/api/notes", { text });
      setText("");
      load();
    } catch (err) {
      setError(err.message);
    }
  };
  const remove = async (id) => {
    await api(`/api/notes/${id}`, { method: "DELETE" });
    load();
  };
  return (
    <div className="card">
      <h2>Your notes</h2>
      <form className="row" onSubmit={add}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Write a note" />
        <button type="submit">Add</button>
      </form>
      {error && <p className="error">{error}</p>}
      <ul>
        {notes.map((n) => (
          <li key={n.id}>
            <span>{n.text}</span>
            <button className="link" onClick={() => remove(n.id)}>Delete</button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState(undefined);
  const refresh = () => api("/auth/me").then((r) => setUser(r.user)).catch(() => setUser(null));
  useEffect(() => {
    refresh();
  }, []);
  if (user === undefined) return <main><p>Loading…</p></main>;
  return (
    <main>
      <header>
        <h1>__TITLE__</h1>
        {user && (
          <span className="small">
            {user.email} · <button className="link" onClick={() => post("/auth/signout", {}).then(refresh)}>Sign out</button>
          </span>
        )}
      </header>
      {user ? <Notes /> : <SignIn onDone={refresh} />}
    </main>
  );
}
