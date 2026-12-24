// Plugs the terminal into the Projects editor: the bottom panel's "Terminal" tab, ⌘J/Ctrl+J, a shell in
// the project's folder, and the agent's commands shown read-only in an "Agent" tab. Its shells keep running
// while the person is in the chats or the panel, and are there again on coming back. On the computer, what
// a phone runs in its terminal shows up too, read-only, in a tab of its own. Moving to another project keeps
// the shells of the one left running: they are there again on coming back to it. The agent never types
// into a shell: its commands run through the Projects path, with its approvals, and only appear here.
import { mountTerminal } from "./terminal.js";

function register() {
  const ide = window.BitPullIDE;
  if (!ide || !ide.terminal) return setTimeout(register, 50);
  let host = null;
  let opts = null;
  let term = null;
  let current = null;
  let note = null;
  const start = () => {
    if (term || !host || !opts) return;
    // No folder: say what is missing instead of an empty box.
    if (!opts.folder) {
      if (!note) {
        note = document.createElement("div");
        note.className = "bp-term-msg";
        note.style.padding = "14px";
        note.textContent = opts.t ? opts.t("term.nofolder") : "term.nofolder";
        host.appendChild(note);
      }
      return;
    }
    if (note) {
      note.remove();
      note = null;
    }
    term = mountTerminal(host, { cwd: opts.folder, token: opts.token, t: opts.t, fontSize: opts.phone ? 12 : 13, keep: true, watch: !opts.phone, onPhone: opts.onPhone, onAsk: opts.ask });
  };
  ide.terminal.register({
    mount(container, o) {
      host = container;
      opts = { ...o };
    },
    open() {
      start();
      if (term) term.fit();
    },
    close() {
      /* the panel hides it; shells keep running, and wait for the page when it goes away */
    },
    /** Shows the copy of what a phone runs; false when there is none. */
    showPhone() {
      start();
      return term ? term.showPhone() : false;
    },
    newTab() {
      start();
      if (term) term.newTab();
    },
    input(d) {
      start();
      if (term) term.input(d);
    },
    ctrl(on, done) {
      start();
      if (term) term.ctrl(on, done);
    },
    selection() {
      return term ? term.selection() : "";
    },
    text() {
      return term ? term.text() : "";
    },
    paste(s) {
      start();
      return term ? term.paste(s) : false;
    },
    runVisible(command) {
      start();
      current = term ? term.runVisible(command) : null;
      return current;
    },
    agentOutput(text) {
      if (current) current.write(String(text).replace(/\r?\n/g, "\r\n"));
    },
    agentDone(code) {
      if (current) current.done(code);
      current = null;
    },
    folderChanged(folder, visible = true) {
      if (!opts) return;
      opts.folder = folder;
      // Another project: its shells show here, and those of the project left keep running on the computer
      // (an AI assistant working in one goes on), back as they were when that project opens again.
      // Only where the terminal was already shown (open, or saying a folder was missing).
      // and still is in this project: with its panel closed, no shell starts until it is opened.
      const shown = visible && (!!term || !!note);
      if (term) {
        term.dispose(false);
        term = null;
        current = null;
      }
      if (shown) start();
    },
  });
}
register();
