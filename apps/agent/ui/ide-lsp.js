// Language servers in Projects: go to definition, references, rename, hover, suggestions, signatures and
// errors, from the same programs Cursor and VS Code use (typescript-language-server, pyright, gopls,
// rust-analyzer). They run on this computer, in the project's folder; this page talks to them through the
// dashboard's own server (/api/lsp), which installs each one the first time a file of its language opens.

const LANG_SERVER = { typescript: "typescript", javascript: "typescript", typescriptreact: "typescript", javascriptreact: "typescript", python: "python", go: "go", rust: "rust" };

const CAPS = {
  textDocument: {
    synchronization: { didSave: false, dynamicRegistration: false },
    completion: { completionItem: { snippetSupport: true, documentationFormat: ["markdown", "plaintext"], insertReplaceSupport: false }, contextSupport: true },
    hover: { contentFormat: ["markdown", "plaintext"] },
    definition: { linkSupport: true },
    references: {},
    rename: { prepareSupport: false },
    signatureHelp: { signatureInformation: { documentationFormat: ["markdown", "plaintext"], parameterInformation: { labelOffsetSupport: true } } },
    publishDiagnostics: { relatedInformation: false },
  },
  workspace: { configuration: true, workspaceFolders: true, applyEdit: false },
  window: { workDoneProgress: false },
};

export function startLsp(env) {
  const { monaco } = env;
  const clients = new Map(); // "folder|server" → client
  let on = true;

  // ---- paths: the editor names files "/<path in the project>", the servers want real file: URIs ----
  const slash = (p) => p.replace(/\\/g, "/").replace(/\/$/, "");
  const rootUri = (folder) => {
    let p = slash(folder);
    if (!p.startsWith("/")) p = `/${p}`; // C:/x → /C:/x
    return `file://${p.split("/").map((s, i) => (i === 1 && /^[a-zA-Z]:$/.test(s) ? s : encodeURIComponent(s))).join("/")}`;
  };
  const fileUri = (folder, rel) => `${rootUri(folder)}/${rel.split("/").map(encodeURIComponent).join("/")}`;
  const relOf = (folder, uri) => {
    const root = decodeURIComponent(rootUri(folder)).toLowerCase();
    const u = decodeURIComponent(uri);
    if (!u.toLowerCase().startsWith(`${root}/`)) return null;
    return u.slice(root.length + 1);
  };
  const modelUri = (rel) => monaco.Uri.from({ scheme: "file", path: `/${rel}` });
  const relOfModel = (model) => (model.uri.scheme === "file" ? model.uri.path.replace(/^\//, "") : null);
  const pos = (p) => ({ line: p.lineNumber - 1, character: p.column - 1 });
  const range = (r) => new monaco.Range(r.start.line + 1, r.start.character + 1, r.end.line + 1, r.end.character + 1);

  // ---- one connection per project and server -----------------------------------------------------------
  function connect(folder, server) {
    const key = `${folder}|${server}`;
    if (clients.has(key)) return clients.get(key);
    const c = { folder, server, id: 0, pending: new Map(), docs: new Map(), dead: false, caps: {} };
    const ws = new WebSocket(`${location.origin.replace(/^http/, "ws")}/api/lsp`);
    const sendRaw = (data) => { if (ws.readyState === 1) ws.send(JSON.stringify({ t: "msg", data })); };
    c.request = (method, params) => new Promise((resolve, reject) => {
      const id = ++c.id;
      c.pending.set(id, { resolve, reject });
      sendRaw({ jsonrpc: "2.0", id, method, params });
      setTimeout(() => { if (c.pending.delete(id)) reject(new Error("timeout")); }, 20000);
    });
    c.notify = (method, params) => sendRaw({ jsonrpc: "2.0", method, params });
    c.close = () => { try { ws.close(); } catch { /* gone */ } };
    const handle = (msg) => {
      if (msg.id !== undefined && !msg.method) {
        const p = c.pending.get(msg.id);
        if (p) { c.pending.delete(msg.id); if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result); }
        return;
      }
      if (msg.method && msg.id !== undefined) {
        // The server asks: settings (none: its defaults), the folders, progress bars.
        let result = null;
        if (msg.method === "workspace/configuration") result = ((msg.params && msg.params.items) || []).map(() => null);
        else if (msg.method === "workspace/workspaceFolders") result = [{ uri: rootUri(folder), name: folder.split(/[\\/]/).pop() }];
        sendRaw({ jsonrpc: "2.0", id: msg.id, result });
        return;
      }
      if (msg.method === "textDocument/publishDiagnostics") diagnostics(c, msg.params);
    };
    c.ready = new Promise((resolve, reject) => {
      ws.onopen = () => ws.send(JSON.stringify({ t: "auth", token: env.token, folder, server }));
      ws.onmessage = (e) => {
        let m;
        try { m = JSON.parse(e.data); } catch { return; }
        if (m.t === "status") {
          env.onStatus(server, m.state, m.detail);
          if (m.state === "ready") initialize(m.initializationOptions).then(resolve, reject);
          else if (m.state === "failed") reject(new Error(m.detail || "failed"));
        } else if (m.t === "msg" && m.data) handle(m.data);
      };
      ws.onclose = () => {
        c.dead = true;
        clients.delete(key);
        for (const p of c.pending.values()) p.reject(new Error("closed"));
        c.pending.clear();
        for (const m of monaco.editor.getModels()) monaco.editor.setModelMarkers(m, `lsp-${server}`, []);
        if (server === "typescript" && !c.worked) tsServerWorked(false);
        reject(new Error("closed"));
      };
    });
    c.ready.catch(() => {});
    async function initialize(initializationOptions) {
      const root = rootUri(folder);
      const r = await c.request("initialize", { processId: null, clientInfo: { name: "BitPull" }, rootUri: root, rootPath: folder, workspaceFolders: [{ uri: root, name: folder.split(/[\\/]/).pop() }], initializationOptions: initializationOptions || undefined, capabilities: CAPS });
      c.caps = (r && r.capabilities) || {};
      c.notify("initialized", {});
      c.worked = true;
      if (server === "typescript") tsServerWorked(true);
    }
    clients.set(key, c);
    return c;
  }

  /**
   * Monaco's own TypeScript helpers read their settings once, when the first TypeScript file opens: the page
   * turns them off before that (prepareBuiltinTs) while the language server is on. If the server could not
   * start, this is noted and the next opening of Projects uses Monaco's helpers again.
   */
  const TS_FAILED = "bitpull.ide.tsLspFailed";
  function tsServerWorked(ok) { try { if (ok) localStorage.removeItem(TS_FAILED); else localStorage.setItem(TS_FAILED, String(Date.now())); } catch { /* private mode */ } }

  // ---- the open files, kept in step with the server ------------------------------------------------------
  function track(model) {
    if (!on || model.isDisposed()) return;
    const rel = relOfModel(model);
    const folder = env.folder();
    const server = LANG_SERVER[model.getLanguageId()];
    if (!rel || !folder || !server || env.isSecret(rel)) return;
    const c = connect(folder, server);
    if (c.docs.has(rel)) return;
    const doc = { version: 1, model, timer: null };
    c.docs.set(rel, doc);
    c.ready.then(() => {
      if (model.isDisposed() || c.dead) return;
      const uri = fileUri(folder, rel);
      c.notify("textDocument/didOpen", { textDocument: { uri, languageId: model.getLanguageId(), version: doc.version, text: model.getValue() } });
      const sub = model.onDidChangeContent(() => {
        clearTimeout(doc.timer);
        doc.timer = setTimeout(() => { if (!c.dead && !model.isDisposed()) c.notify("textDocument/didChange", { textDocument: { uri, version: ++doc.version }, contentChanges: [{ text: model.getValue() }] }); }, 150);
      });
      model.onWillDispose(() => { sub.dispose(); clearTimeout(doc.timer); c.docs.delete(rel); if (!c.dead) c.notify("textDocument/didClose", { textDocument: { uri } }); });
    }).catch(() => c.docs.delete(rel));
  }
  monaco.editor.onDidCreateModel(track);
  for (const m of monaco.editor.getModels()) track(m);

  /** The client of a model whose server is ready, or null (then the editor's own help answers). */
  async function clientFor(model) {
    const rel = relOfModel(model);
    const server = LANG_SERVER[model.getLanguageId()];
    const folder = env.folder();
    if (!on || !rel || !server || !folder) return null;
    const c = clients.get(`${folder}|${server}`);
    if (!c || c.dead || !c.docs.has(rel)) return null;
    try { await Promise.race([c.ready, new Promise((_, no) => setTimeout(() => no(new Error("slow")), 3000))]); } catch { return null; }
    return { c, uri: fileUri(folder, rel), folder };
  }

  function diagnostics(c, params) {
    const rel = relOf(c.folder, params.uri);
    if (!rel) return;
    const model = monaco.editor.getModel(modelUri(rel));
    if (!model) return;
    // The project's server speaks for this file now: the one-file checker's late words go away.
    if (c.server === "typescript") for (const owner of ["typescript", "javascript"]) monaco.editor.setModelMarkers(model, owner, []);
    const sev = { 1: monaco.MarkerSeverity.Error, 2: monaco.MarkerSeverity.Warning, 3: monaco.MarkerSeverity.Info, 4: monaco.MarkerSeverity.Hint };
    monaco.editor.setModelMarkers(model, `lsp-${c.server}`, (params.diagnostics || []).slice(0, 500).map((d) => ({
      ...rangeFields(d.range), severity: sev[d.severity] || monaco.MarkerSeverity.Error, message: String(d.message || ""), source: d.source, code: d.code === undefined ? undefined : String(typeof d.code === "object" ? d.code.value : d.code),
    })));
  }
  const rangeFields = (r) => ({ startLineNumber: r.start.line + 1, startColumn: r.start.character + 1, endLineNumber: r.end.line + 1, endColumn: r.end.character + 1 });

  // ---- what the servers answer, in the editor's terms ----------------------------------------------------
  const md = (v) => (typeof v === "string" ? { value: v } : v && v.kind === "plaintext" ? { value: v.value.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, "\\$&") } : v && "language" in v ? { value: `\`\`\`${v.language}\n${v.value}\n\`\`\`` } : { value: (v && v.value) || "" });
  const K = monaco.languages.CompletionItemKind;
  const KINDS = [null, K.Text, K.Method, K.Function, K.Constructor, K.Field, K.Variable, K.Class, K.Interface, K.Module, K.Property, K.Unit, K.Value, K.Enum, K.Keyword, K.Snippet, K.Color, K.File, K.Reference, K.Folder, K.EnumMember, K.Constant, K.Struct, K.Event, K.Operator, K.TypeParameter];

  /** Locations inside the project, with their files ready in the editor (for "peek" and the jump). */
  async function locations(folder, result) {
    const list = (Array.isArray(result) ? result : result ? [result] : []).slice(0, 60);
    const out = [];
    for (const l of list) {
      const uri = l.targetUri || l.uri;
      const r = l.targetSelectionRange || l.range;
      const rel = uri && r ? relOf(folder, uri) : null;
      if (!rel || env.isSecret(rel)) continue;
      if (!monaco.editor.getModel(modelUri(rel))) await env.loadModel(rel).catch(() => null);
      if (monaco.editor.getModel(modelUri(rel))) out.push({ uri: modelUri(rel), range: range(r) });
    }
    return out;
  }

  const disposables = [];
  for (const lang of Object.keys(LANG_SERVER)) {
    disposables.push(monaco.languages.registerCompletionItemProvider(lang, {
      triggerCharacters: [".", ":", "<", "\"", "'", "/", "@", "#", "("],
      async provideCompletionItems(model, p, context) {
        const x = await clientFor(model);
        if (!x) return { suggestions: [] };
        const r = await x.c.request("textDocument/completion", { textDocument: { uri: x.uri }, position: pos(p), context: { triggerKind: context.triggerKind === 1 ? 2 : 1, ...(context.triggerCharacter ? { triggerCharacter: context.triggerCharacter } : {}) } }).catch(() => null);
        const items = Array.isArray(r) ? r : (r && r.items) || [];
        const word = model.getWordUntilPosition(p);
        const here = new monaco.Range(p.lineNumber, word.startColumn, p.lineNumber, word.endColumn);
        return {
          incomplete: !!(r && r.isIncomplete),
          suggestions: items.slice(0, 300).map((it) => {
            const edit = it.textEdit && (it.textEdit.range || it.textEdit.insert);
            return {
              label: it.label, kind: KINDS[it.kind] ?? K.Text, detail: it.detail, documentation: it.documentation ? md(it.documentation) : undefined,
              sortText: it.sortText, filterText: it.filterText, preselect: it.preselect,
              insertText: it.textEdit ? it.textEdit.newText : it.insertText || it.label,
              insertTextRules: it.insertTextFormat === 2 ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
              range: edit && edit.start.line === p.lineNumber - 1 ? range(edit) : here,
            };
          }),
        };
      },
    }));
    disposables.push(monaco.languages.registerHoverProvider(lang, {
      async provideHover(model, p) {
        const x = await clientFor(model);
        if (!x) return null;
        const r = await x.c.request("textDocument/hover", { textDocument: { uri: x.uri }, position: pos(p) }).catch(() => null);
        if (!r || !r.contents) return null;
        const contents = (Array.isArray(r.contents) ? r.contents : [r.contents]).map(md).filter((c) => c.value);
        return contents.length ? { contents, ...(r.range ? { range: range(r.range) } : {}) } : null;
      },
    }));
    disposables.push(monaco.languages.registerDefinitionProvider(lang, {
      async provideDefinition(model, p) {
        const x = await clientFor(model);
        if (!x) return null;
        return locations(x.folder, await x.c.request("textDocument/definition", { textDocument: { uri: x.uri }, position: pos(p) }).catch(() => null));
      },
    }));
    disposables.push(monaco.languages.registerReferenceProvider(lang, {
      async provideReferences(model, p) {
        const x = await clientFor(model);
        if (!x) return null;
        return locations(x.folder, await x.c.request("textDocument/references", { textDocument: { uri: x.uri }, position: pos(p), context: { includeDeclaration: true } }).catch(() => null));
      },
    }));
    disposables.push(monaco.languages.registerRenameProvider(lang, {
      async provideRenameEdits(model, p, newName) {
        const x = await clientFor(model);
        if (!x) return null;
        const r = await x.c.request("textDocument/rename", { textDocument: { uri: x.uri }, position: pos(p), newName });
        const byUri = new Map();
        if (r && r.changes) for (const [u, e] of Object.entries(r.changes)) byUri.set(u, e);
        if (r && r.documentChanges) for (const d of r.documentChanges) if (d.textDocument && d.edits) byUri.set(d.textDocument.uri, d.edits);
        const edits = [];
        for (const [u, list] of byUri) {
          const rel = relOf(x.folder, u);
          if (!rel || env.isSecret(rel)) continue;
          // Every changed file opens as a tab, so the change can be seen, saved or undone.
          const model2 = await env.loadTab(rel).catch(() => null);
          if (!model2) continue;
          for (const e of list) edits.push({ resource: model2.uri, versionId: undefined, textEdit: { range: range(e.range), text: e.newText } });
        }
        return { edits };
      },
    }));
    disposables.push(monaco.languages.registerSignatureHelpProvider(lang, {
      signatureHelpTriggerCharacters: ["(", ","],
      signatureHelpRetriggerCharacters: [")"],
      async provideSignatureHelp(model, p) {
        const x = await clientFor(model);
        if (!x) return null;
        const r = await x.c.request("textDocument/signatureHelp", { textDocument: { uri: x.uri }, position: pos(p) }).catch(() => null);
        if (!r || !r.signatures || !r.signatures.length) return null;
        return {
          value: {
            activeSignature: r.activeSignature || 0, activeParameter: r.activeParameter || 0,
            signatures: r.signatures.map((s) => ({ label: s.label, documentation: s.documentation ? md(s.documentation) : undefined, parameters: (s.parameters || []).map((q) => ({ label: q.label, documentation: q.documentation ? md(q.documentation) : undefined })) })),
          },
          dispose() {},
        };
      },
    }));
  }

  // "Go to definition" in a file that is not open: the editor opens it as a tab.
  if (monaco.editor.registerEditorOpener) {
    disposables.push(monaco.editor.registerEditorOpener({
      openCodeEditor(_source, resource, selection) {
        if (resource.scheme !== "file") return false;
        const line = selection ? (selection.startLineNumber || selection.lineNumber) : undefined;
        env.openFile(resource.path.replace(/^\//, ""), line);
        return true;
      },
    }));
  }

  return {
    /** Another project: the servers of the previous one stop. */
    reset() { for (const c of [...clients.values()]) c.close(); clients.clear(); for (const m of monaco.editor.getModels()) track(m); },
    setEnabled(v) { on = v; if (!v) { for (const c of [...clients.values()]) c.close(); clients.clear(); } else for (const m of monaco.editor.getModels()) track(m); },
    /** A model whose language changed (an extension's grammar arrived). */
    track,
  };
}

/** Before any file opens: Monaco's TypeScript helpers off while the language server answers instead. */
export async function prepareBuiltinTs(monaco, lspOn) {
  let failed = false;
  try { failed = Date.now() - Number(localStorage.getItem("bitpull.ide.tsLspFailed") || 0) < 24 * 3600_000; } catch { /* private mode */ }
  if (!lspOn || failed) return false;
  const ts = (monaco.languages && monaco.languages.typescript) || monaco.typescript || (await new Promise((resolve) => {
    try { window.require(["vs/language/typescript/monaco.contribution"], resolve, () => resolve(null)); } catch { resolve(null); }
  }));
  if (!ts) return false;
  const mode = { completionItems: false, hovers: false, documentSymbols: true, definitions: false, references: false, documentHighlights: true, rename: false, diagnostics: false, documentRangeFormattingEdits: true, signatureHelp: false, onTypeFormattingEdits: true, codeActions: false, inlayHints: false };
  for (const d of [ts.typescriptDefaults, ts.javascriptDefaults]) { try { d.setModeConfiguration(mode); } catch { /* older editor */ } }
  return true;
}
