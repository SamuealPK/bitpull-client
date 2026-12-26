// BitPull desktop: starts the local agent and shows its dashboard in a native window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, DragDropEvent, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use std::sync::atomic::AtomicUsize;

#[cfg(target_os = "macos")]
mod dock;
#[cfg(windows)]
mod jumplist;
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_updater::UpdaterExt;

/// The agent process started by this app, stopped when the app quits.
struct Agent(Mutex<Option<Child>>);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AgentConfig {
    token: Option<String>,
    control_port: u16,
    control_token: String,
    /// Install new versions when BitPull is not in use; false only when the person turned it off in the panel.
    auto_update: Option<bool>,
    language: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Status {
    logged_in: bool,
    running: bool,
    dashboard_url: Option<String>,
}

/// Root of the BitPull repository this app was built from.
fn repo_root() -> PathBuf {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
    dir.canonicalize().unwrap_or(dir)
}

fn bitpull_home() -> PathBuf {
    if let Some(h) = std::env::var_os("BITPULL_HOME") {
        return PathBuf::from(h);
    }
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).unwrap_or_default();
    PathBuf::from(home).join(".bitpull")
}

fn read_config() -> Option<AgentConfig> {
    let text = std::fs::read_to_string(bitpull_home().join("config.json")).ok()?;
    serde_json::from_str(&text).ok()
}

/// Tells the agent what was dropped on the window. The agent keeps the paths for a few minutes and
/// answers with an id: the page then refers to the drop only by that id, never by a path of its own.
fn post_drop(paths: &[PathBuf]) -> Option<String> {
    let cfg = read_config()?;
    let list: Vec<String> = paths.iter().map(|p| p.to_string_lossy().into_owned()).collect();
    let body = serde_json::json!({ "paths": list }).to_string();
    let addr = SocketAddr::from(([127, 0, 0, 1], cfg.control_port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(2)).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(10))).ok()?;
    // HTTP/1.0: the answer comes whole, never in chunks.
    let request = format!(
        "POST /api/drop HTTP/1.0\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\nx-bitpull-token: {}\r\nContent-Length: {}\r\n\r\n{}",
        cfg.control_port,
        cfg.control_token,
        body.len(),
        body
    );
    stream.write_all(request.as_bytes()).ok()?;
    let mut answer = String::new();
    stream.read_to_string(&mut answer).ok()?;
    let (head, json) = answer.split_once("\r\n\r\n")?;
    if !head.starts_with("HTTP/1.1 200") && !head.starts_with("HTTP/1.0 200") {
        return None;
    }
    // Only what parses as JSON reaches the page.
    serde_json::from_str::<serde_json::Value>(json).ok().map(|v| v.to_string())
}

/// Runs a small call in the page of a window (by its label), if it is there.
fn page_call(app: &AppHandle, label: &str, js: &str) {
    if let Some(w) = app.get_webview_window(label) {
        let _ = w.eval(js);
    }
}

/// A small GET to the agent's local API (HTTP/1.0, so the answer comes whole).
fn agent_get(path: &str) -> Option<serde_json::Value> {
    let cfg = read_config()?;
    let addr = SocketAddr::from(([127, 0, 0, 1], cfg.control_port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(500)).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(3))).ok()?;
    let request = format!("GET {} HTTP/1.0\r\nHost: 127.0.0.1:{}\r\nx-bitpull-token: {}\r\n\r\n", path, cfg.control_port, cfg.control_token);
    stream.write_all(request.as_bytes()).ok()?;
    let mut answer = String::new();
    stream.read_to_string(&mut answer).ok()?;
    let (head, json) = answer.split_once("\r\n\r\n")?;
    if !head.starts_with("HTTP/1.1 200") && !head.starts_with("HTTP/1.0 200") {
        return None;
    }
    serde_json::from_str(json).ok()
}

// ---- more windows, and the Dock and tray menus that open them (owner's request, 2026-12-01: "as Cursor") ----

/// What a menu item opens.
#[derive(Clone)]
pub enum DockAction {
    NewWindow,
    Chat,
    Projects,
    Agent { folder: String, id: String },
}

/// The menus' words in the app's language (config.json "language"), English otherwise.
struct Words {
    new_window: &'static str,
    new_chat: &'static str,
    projects: &'static str,
    recent: &'static str,
    open: &'static str,
    update: &'static str,
    quit: &'static str,
}

fn words() -> Words {
    #[derive(Deserialize)]
    struct Lang {
        language: Option<String>,
    }
    let lang = std::fs::read_to_string(bitpull_home().join("config.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<Lang>(&t).ok())
        .and_then(|l| l.language)
        .unwrap_or_default();
    let w = |a, b, c, d, e, f, g| Words { new_window: a, new_chat: b, projects: c, recent: d, open: e, update: f, quit: g };
    match lang.as_str() {
        "it" => w("Nuova finestra", "Nuova chat", "Progetti", "Agenti recenti", "Apri BitPull", "Cerca aggiornamenti", "Esci da BitPull (il prestito si ferma fino al prossimo avvio)"),
        "es" => w("Nueva ventana", "Nuevo chat", "Proyectos", "Agentes recientes", "Abrir BitPull", "Buscar actualizaciones", "Salir de BitPull (el préstamo se detiene hasta el próximo inicio)"),
        "fr" => w("Nouvelle fenêtre", "Nouvelle discussion", "Projets", "Agents récents", "Ouvrir BitPull", "Rechercher des mises à jour", "Quitter BitPull (le prêt s'arrête jusqu'au prochain démarrage)"),
        "de" => w("Neues Fenster", "Neuer Chat", "Projekte", "Letzte Agenten", "BitPull öffnen", "Nach Updates suchen", "BitPull beenden (das Verleihen stoppt bis zum nächsten Start)"),
        "pt" => w("Nova janela", "Novo chat", "Projetos", "Agentes recentes", "Abrir o BitPull", "Procurar atualizações", "Sair do BitPull (o empréstimo para até o próximo início)"),
        "ru" => w("Новое окно", "Новый чат", "Проекты", "Недавние агенты", "Открыть BitPull", "Проверить обновления", "Выйти из BitPull (раздача остановится до следующего запуска)"),
        "zh" => w("新建窗口", "新建聊天", "项目", "最近的智能体", "打开 BitPull", "检查更新", "退出 BitPull（出借将停止，直到下次启动）"),
        "hi" => w("नई विंडो", "नई चैट", "प्रोजेक्ट", "हाल के एजेंट", "BitPull खोलें", "अपडेट देखें", "BitPull बंद करें (अगली शुरुआत तक उधार देना रुक जाएगा)"),
        "bn" => w("নতুন উইন্ডো", "নতুন চ্যাট", "প্রজেক্ট", "সাম্প্রতিক এজেন্ট", "BitPull খুলুন", "আপডেট খুঁজুন", "BitPull বন্ধ করুন (পরের বার চালু না হওয়া পর্যন্ত ধার দেওয়া বন্ধ থাকবে)"),
        "ar" => w("نافذة جديدة", "محادثة جديدة", "المشاريع", "الوكلاء الأخيرون", "افتح BitPull", "التحقق من التحديثات", "إنهاء BitPull (تتوقف الإعارة حتى التشغيل التالي)"),
        "id" => w("Jendela baru", "Obrolan baru", "Proyek", "Agen terbaru", "Buka BitPull", "Periksa pembaruan", "Keluar dari BitPull (peminjaman berhenti sampai dibuka lagi)"),
        _ => w("New Window", "New Chat", "Projects", "Recent agents", "Open BitPull", "Check for updates", "Quit BitPull (lending stops until next start)"),
    }
}

/// The latest agents of Projects (title, folder, id, working now), read every 20 seconds for the Dock menu,
/// which must open at once.
static RECENT: Mutex<Vec<(String, String, String, bool)>> = Mutex::new(Vec::new());
static WINDOWS: AtomicUsize = AtomicUsize::new(0);

fn refresh_recent() {
    let Some(v) = agent_get("/api/projects") else { return };
    let mut list: Vec<(f64, String, String, String, bool)> = v["sessions"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter(|s| s.get("parent").is_none())
                .filter_map(|s| {
                    Some((s["updated"].as_f64().unwrap_or(0.0), s["title"].as_str().unwrap_or("").to_string(), s["folder"].as_str()?.to_string(), s["id"].as_str()?.to_string(), s["status"].as_str() == Some("running")))
                })
                .collect()
        })
        .unwrap_or_default();
    list.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    let recent: Vec<(String, String, String, bool)> = list.into_iter().take(5).map(|(_, t, f, i, r)| (t, f, i, r)).collect();
    let changed = *RECENT.lock().unwrap() != recent;
    *RECENT.lock().unwrap() = recent;
    #[cfg(windows)]
    {
        static WRITTEN: AtomicBool = AtomicBool::new(false);
        if changed || !WRITTEN.swap(true, Ordering::SeqCst) {
            write_jump_list();
        }
    }
    let _ = changed;
}

/// An agent's line in a menu: its title and project, ● while it works.
fn agent_line(title: &str, folder: &str, running: bool) -> String {
    let mut t: String = if title.trim().is_empty() { folder_name(folder) } else { format!("{} — {}", title.trim(), folder_name(folder)) };
    if t.chars().count() > 60 {
        t = t.chars().take(59).collect::<String>() + "…";
    }
    if running { format!("● {t}") } else { t }
}

/// What a start with `--bitpull-open=...` asks for (the Windows taskbar menu, a Linux launcher action).
fn action_from_args<I: IntoIterator<Item = String>>(args: I) -> Option<DockAction> {
    let arg = args.into_iter().find_map(|a| a.strip_prefix("--bitpull-open=").map(str::to_string))?;
    match arg.as_str() {
        "new-window" => Some(DockAction::NewWindow),
        "chat" => Some(DockAction::Chat),
        "projects" => Some(DockAction::Projects),
        other => {
            let id = other.strip_prefix("agent:")?.to_string();
            let known = RECENT.lock().unwrap().iter().find(|r| r.2 == id).map(|r| r.1.clone());
            let folder = known.or_else(|| {
                agent_get("/api/projects")?["sessions"].as_array()?.iter().find(|s| s["id"].as_str() == Some(id.as_str()))?["folder"].as_str().map(str::to_string)
            })?;
            Some(DockAction::Agent { folder, id })
        }
    }
}

#[cfg(windows)]
fn write_jump_list() {
    let w = words();
    let tasks = vec![
        (w.new_window.to_string(), "--bitpull-open=new-window".to_string()),
        (w.new_chat.to_string(), "--bitpull-open=chat".to_string()),
        (w.projects.to_string(), "--bitpull-open=projects".to_string()),
    ];
    let recent: Vec<(String, String)> = RECENT.lock().unwrap().iter().map(|(t, f, i, r)| (agent_line(t, f, *r), format!("--bitpull-open=agent:{i}"))).collect();
    // COM wants its own thread; a failure only leaves the menu as it was.
    std::thread::spawn(move || {
        if let Err(e) = jumplist::set(&tasks, w.recent, &recent) {
            eprintln!("BitPull jump list: {e}");
        }
    });
}

fn folder_name(folder: &str) -> String {
    folder.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or(folder).to_string()
}

#[cfg(target_os = "macos")]
fn dock_items() -> Vec<dock::Item<DockAction>> {
    use dock::Item;
    let w = words();
    let mut items = vec![Item::Action(w.new_window.into(), DockAction::NewWindow), Item::Action(w.new_chat.into(), DockAction::Chat), Item::Action(w.projects.into(), DockAction::Projects)];
    let recent = RECENT.lock().unwrap().clone();
    if !recent.is_empty() {
        items.push(Item::Separator);
        items.push(Item::Heading(w.recent.into()));
        for (title, folder, id, running) in recent {
            items.push(Item::Action(agent_line(&title, &folder, running), DockAction::Agent { folder, id }));
        }
    }
    items
}

fn enc(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Opens what a menu item asks for. Each project opened from an agent has one window, found again later.
fn open_action(app: &AppHandle, action: DockAction) {
    let Some(cfg) = read_config().filter(|c| c.token.is_some()) else { return show_window(app) };
    let base = format!("http://127.0.0.1:{}", cfg.control_port);
    let token = enc(&cfg.control_token);
    let (label, url) = match &action {
        DockAction::NewWindow => (format!("w{}", WINDOWS.fetch_add(1, Ordering::SeqCst)), format!("{base}/#token={token}")),
        DockAction::Chat => (format!("w{}", WINDOWS.fetch_add(1, Ordering::SeqCst)), format!("{base}/#token={token}&view=chat")),
        DockAction::Projects => (format!("w{}", WINDOWS.fetch_add(1, Ordering::SeqCst)), format!("{base}/ide#token={token}")),
        DockAction::Agent { folder, id } => {
            let key: u64 = folder.bytes().fold(1469598103934665603u64, |h, b| (h ^ b as u64).wrapping_mul(1099511628211));
            (format!("p{key:x}"), format!("{base}/ide#token={token}&folder={}&agent={}", enc(folder), enc(id)))
        }
    };
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
        return;
    }
    let Ok(parsed) = url.parse() else { return };
    let builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(parsed)).title("BitPull").inner_size(1100.0, 780.0).min_inner_size(380.0, 500.0);
    #[cfg(target_os = "macos")]
    let builder = builder.title_bar_style(tauri::TitleBarStyle::Transparent);
    let _ = builder.build();
}

fn port_open(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(300)).is_ok()
}

/// The agent bundled inside the app (single executable), if present.
fn bundled_agent() -> Option<PathBuf> {
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    let name = if cfg!(windows) { "bitpull-agent.exe" } else { "bitpull-agent" };
    let p = dir.join(name);
    p.exists().then_some(p)
}

/// Runs the agent: the bundled executable in the released app, or the repository's
/// TypeScript sources through a login shell during development.
/// The agent, told where this app is (for the morning warm-up of group models, which starts the app on Windows).
fn agent_command(args: &[&str]) -> Command {
    let mut c = agent_command_bare(args);
    if let Ok(exe) = std::env::current_exe() {
        c.env("BITPULL_APP_PATH", exe);
    }
    c
}

fn agent_command_bare(args: &[&str]) -> Command {
    if let Some(exe) = bundled_agent() {
        let mut c = Command::new(exe);
        c.args(args);
        return c;
    }
    let root = repo_root();
    #[cfg(windows)]
    {
        let mut c = Command::new("cmd");
        c.args(["/C", "npx", "tsx", "apps\\agent\\src\\cli.ts"]).args(args).current_dir(&root);
        c
    }
    #[cfg(not(windows))]
    {
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
        let script = "export PATH=\"/opt/homebrew/bin:/usr/local/bin:$PATH\"; cd \"$BITPULL_ROOT\" && exec npx tsx apps/agent/src/cli.ts \"$@\"";
        let mut c = Command::new(shell);
        c.arg("-lc").arg(script).arg("bitpull").args(args).env("BITPULL_ROOT", &root).current_dir(&root);
        c
    }
}

fn dashboard_url(cfg: &AgentConfig) -> String {
    format!("http://127.0.0.1:{}/#token={}", cfg.control_port, cfg.control_token)
}

/// Coordinator the app talks to: the one in the agent's settings, or the built-in default.
#[tauri::command]
fn coordinator_url() -> String {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Partial {
        coordinator_url: Option<String>,
    }
    std::fs::read_to_string(bitpull_home().join("config.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<Partial>(&t).ok())
        .and_then(|c| c.coordinator_url)
        .unwrap_or_else(|| option_env!("BITPULL_COORDINATOR").unwrap_or("https://bitpull.cloud").to_string())
}

#[tauri::command]
fn status() -> Status {
    match read_config() {
        Some(cfg) => Status {
            logged_in: cfg.token.is_some(),
            running: port_open(cfg.control_port),
            dashboard_url: Some(dashboard_url(&cfg)),
        },
        None => Status { logged_in: false, running: false, dashboard_url: None },
    }
}

/// Creates an account or logs in.
#[tauri::command]
fn login(email: String, password: String, register: bool) -> Result<(), String> {
    if !email.contains('@') || email.len() > 254 {
        return Err("Invalid email".into());
    }
    let action = if register { "register" } else { "login" };
    // The password goes through an environment variable, never the command line.
    let output = agent_command(&[action, &email])
        .env("BITPULL_PASSWORD", &password)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("Could not start the agent: {e}"))?;
    if output.status.success() {
        Ok(())
    } else {
        let err = String::from_utf8_lossy(&output.stderr);
        Err(err.lines().rev().find(|l| l.contains("Error")).unwrap_or("Login failed").replace("Error: ", ""))
    }
}

/// Logs in through the website: the browser opens on bitpull.cloud, where the person signs in with
/// GitHub, Google, Apple, Microsoft or email and approves this computer. No password is typed in the app.
#[tauri::command]
async fn login_browser(via: String) -> Result<(), String> {
    if !["github", "google", "apple", "microsoft", "email"].contains(&via.as_str()) {
        return Err("Unknown login method".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let output = agent_command(&["login", "--device", "--via", &via])
            .stdin(Stdio::null())
            .output()
            .map_err(|e| format!("Could not start the agent: {e}"))?;
        if output.status.success() {
            Ok(())
        } else {
            let err = String::from_utf8_lossy(&output.stderr);
            Err(err.lines().rev().find(|l| l.contains("Error")).unwrap_or("Login failed").replace("Error: ", ""))
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// This computer belongs to a company (BitPull Business): it joins with the one-time code of the company's dashboard.
#[tauri::command]
async fn company_join(code: String) -> Result<(), String> {
    let code: String = code.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    if code.len() != 12 {
        return Err("company_code_invalid".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let output = agent_command(&["company-computer", &code])
            .stdin(Stdio::null())
            .output()
            .map_err(|e| format!("Could not start the agent: {e}"))?;
        if output.status.success() {
            Ok(())
        } else {
            let err = String::from_utf8_lossy(&output.stderr);
            Err(err.lines().rev().find(|l| l.contains("Error")).unwrap_or("company_code_invalid").replace("Error: ", ""))
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Set when the user chose "Quit": the watchdog then stops restarting the agent.
static QUITTING: AtomicBool = AtomicBool::new(false);

/// Only one start at a time (the window and the watchdog may ask together).
static START_LOCK: Mutex<()> = Mutex::new(());

/// The agent left running by a previous version of the app (e.g. before an update) is replaced.
fn stop_outdated_agent(app_version: &str, port: u16) {
    #[derive(Deserialize)]
    struct Running {
        pid: u32,
        version: String,
    }
    let Some(running) = std::fs::read_to_string(bitpull_home().join("agent.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<Running>(&t).ok())
    else {
        // No version file: an agent from an app older than 0.1.5. Replace it if one is running.
        if port_open(port) {
            kill_agent_on_port(port);
        }
        return;
    };
    if running.version != app_version && port_open(port) {
        kill_pid(running.pid);
    }
}

fn kill_pid(pid: u32) {
    #[cfg(windows)]
    let _ = Command::new("taskkill").args(["/PID", &pid.to_string(), "/F"]).output();
    #[cfg(not(windows))]
    let _ = Command::new("kill").arg(pid.to_string()).output();
}

/// Finds the old agent by the port it listens on (agents older than the version file).
fn kill_agent_on_port(port: u16) {
    #[cfg(not(windows))]
    if let Ok(out) = Command::new("lsof").args(["-t", &format!("-iTCP:{port}"), "-sTCP:LISTEN"]).output() {
        for pid in String::from_utf8_lossy(&out.stdout).split_whitespace().filter_map(|p| p.parse::<u32>().ok()) {
            kill_pid(pid);
        }
    }
    #[cfg(windows)]
    if let Ok(out) = Command::new("netstat").args(["-ano", "-p", "TCP"]).output() {
        let needle = format!("127.0.0.1:{port}");
        for line in String::from_utf8_lossy(&out.stdout).lines().filter(|l| l.contains(&needle) && l.contains("LISTENING")) {
            if let Some(pid) = line.split_whitespace().last().and_then(|p| p.parse::<u32>().ok()) {
                kill_pid(pid);
            }
        }
    }
}

/// The agent's log, empty, that only this person can read (it was readable by the computer's other users, 2026-12-25).
fn private_log(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    let mut how = std::fs::OpenOptions::new();
    how.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        how.mode(0o600);
    }
    let file = how.open(path)?;
    // One left by an earlier version keeps its old permissions until they are changed.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(file)
}

/// Starts the agent if it is not running and returns the dashboard address.
fn ensure_agent(agent: &Agent, app_version: &str) -> Result<String, String> {
    let _guard = START_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let cfg = read_config().ok_or("No configuration found: log in first")?;
    if cfg.token.is_none() {
        return Err("Log in first".into());
    }
    // An agent we did not start ourselves (left by the previous version) must match our version.
    if agent.0.lock().unwrap().is_none() {
        stop_outdated_agent(app_version, cfg.control_port);
        let wait = Instant::now();
        while port_open(cfg.control_port) && wait.elapsed() < Duration::from_secs(10) {
            std::thread::sleep(Duration::from_millis(200));
        }
    }
    if !port_open(cfg.control_port) {
        let log = private_log(&bitpull_home().join("agent.log")).map_err(|e| e.to_string())?;
        let child = agent_command(&["start"])
            .stdin(Stdio::null())
            .stdout(log.try_clone().map_err(|e| e.to_string())?)
            .stderr(log)
            .spawn()
            .map_err(|e| format!("Could not start the agent: {e}"))?;
        if let Some(mut old) = agent.0.lock().unwrap().replace(child) {
            let _ = old.kill();
        }
        let start = Instant::now();
        while !port_open(cfg.control_port) {
            if start.elapsed() > Duration::from_secs(40) {
                return Err(format!("The agent does not respond. Details in {}", bitpull_home().join("agent.log").display()));
            }
            std::thread::sleep(Duration::from_millis(250));
        }
    }
    Ok(dashboard_url(&cfg))
}

#[tauri::command]
fn start_agent(app: AppHandle, agent: State<Agent>) -> Result<String, String> {
    ensure_agent(&agent, &app.package_info().version.to_string())
}

/// Progress of an update, shown in the dashboard (written to update-status.json).
fn update_status(state: &str, version: Option<&str>, message: Option<&str>) {
    let body = serde_json::json!({ "state": state, "version": version, "message": message, "at": std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) });
    let _ = std::fs::write(bitpull_home().join("update-status.json"), body.to_string());
}

/// An update already downloaded, waiting for a moment when installing it does not interrupt the person.
static PENDING_UPDATE: Mutex<Option<(tauri_plugin_updater::Update, Vec<u8>)>> = Mutex::new(None);

/// Asks the agent whether BitPull may restart now (nobody used it for a while, no shell, agent, answer or
/// lent job running). Without an agent to ask, only when the window is not on screen.
fn safe_to_restart(app: &AppHandle) -> bool {
    let window_shown = app.get_webview_window("main").map(|w| w.is_visible().unwrap_or(false)).unwrap_or(false);
    let Some(cfg) = read_config() else { return !window_shown };
    let addr = SocketAddr::from(([127, 0, 0, 1], cfg.control_port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(500)) else { return !window_shown };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let req = format!(
        "GET /api/update/safe HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nx-bitpull-token: {}\r\nConnection: close\r\n\r\n",
        cfg.control_port, cfg.control_token
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut body = String::new();
    let _ = stream.read_to_string(&mut body);
    // An agent too old to know the question answers 404: then only with the window away.
    if body.starts_with("HTTP/1.1 404") {
        return !window_shown;
    }
    body.contains("\"safe\":true")
}

/// Installs the downloaded update and starts the new version.
fn install_and_restart(app: &AppHandle, update: &tauri_plugin_updater::Update, bytes: &[u8]) {
    let version = update.version.clone();
    update_status("installing", Some(&version), None);
    // Stop the agent first: a running job is handed to another computer by the network.
    if let Some(mut child) = app.state::<Agent>().0.lock().unwrap().take() {
        let _ = child.kill();
    }
    match update.install(bytes) {
        Ok(()) => {
            update_status("restarting", Some(&version), None);
            app.restart();
        }
        Err(e) => update_status("error", Some(&version), Some(&e.to_string())),
    }
}

/// Checks the downloads repository for a newer signed version and downloads it. `now` (the person pressed
/// "Update"): installs it and restarts at once. Otherwise it waits (see the loop in main) until BitPull is not
/// in use, or until the person quits: an update never restarts the app in the middle of their work.
async fn update_if_available(app: &AppHandle, now: bool) {
    if now {
        let pending = PENDING_UPDATE.lock().unwrap().take();
        if let Some((update, bytes)) = pending {
            return install_and_restart(app, &update, &bytes);
        }
    } else if PENDING_UPDATE.lock().unwrap().is_some() {
        return;
    }
    update_status("checking", None, None);
    let updater = match app.updater() {
        Ok(u) => u,
        Err(e) => return update_status("error", None, Some(&e.to_string())),
    };
    let update = match updater.check().await {
        Ok(Some(u)) => u,
        Ok(None) => return update_status("up_to_date", Some(&app.package_info().version.to_string()), None),
        Err(e) => return update_status("error", None, Some(&e.to_string())),
    };
    let version = update.version.clone();
    update_status("downloading", Some(&version), None);
    let bytes = match update.download(|_, _| {}, || {}).await {
        Ok(b) => b,
        Err(e) => return update_status("error", Some(&version), Some(&e.to_string())),
    };
    if now {
        return install_and_restart(app, &update, &bytes);
    }
    update_status("ready", Some(&version), None);
    *PENDING_UPDATE.lock().unwrap() = Some((update, bytes));
}

/// Whether new versions install by themselves (the panel's switch, on until the person turns it off).
fn auto_update_on() -> bool {
    read_config().and_then(|c| c.auto_update).unwrap_or(true)
}

/// A downloaded update, installed when BitPull is not in use (checked every minute).
fn install_pending_if_idle(app: &AppHandle) {
    if PENDING_UPDATE.lock().unwrap().is_none() || !auto_update_on() || !safe_to_restart(app) {
        return;
    }
    let pending = PENDING_UPDATE.lock().unwrap().take();
    if let Some((update, bytes)) = pending {
        install_and_restart(app, &update, &bytes);
    }
}

/// "Quit": a downloaded update is installed on the way out, so the next start is the new version.
fn install_pending_on_quit() {
    if !auto_update_on() {
        return;
    }
    let pending = PENDING_UPDATE.lock().unwrap().take();
    if let Some((update, bytes)) = pending {
        update_status("installing", Some(&update.version), None);
        let _ = update.install(&bytes);
    }
}

#[derive(Deserialize)]
struct WindowTheme {
    dark: bool,
    color: String,
}

/// Volo's circle on Windows and Linux (the Mac has its own, in BitPull Computer): a small window always on top. The
/// agent says when to show it. On Windows its page is also Volo's microphone and voice (computervoice.ts).
const CIRCLE: &str = "circle";
const CIRCLE_SIZE: f64 = 64.0;

fn sync_circle(app: &AppHandle, show: bool) {
    let window = app.get_webview_window(CIRCLE);
    if !show {
        if let Some(w) = window {
            let _ = w.destroy();
        }
        return;
    }
    if window.is_some() {
        return;
    }
    let Some(cfg) = read_config().filter(|c| c.token.is_some()) else { return };
    let language = cfg.language.clone().unwrap_or_else(|| "en".into());
    let url = format!("http://127.0.0.1:{}/circle#token={}&lang={}", cfg.control_port, enc(&cfg.control_token), enc(&language));
    let Ok(parsed) = url.parse() else { return };
    let mut builder = WebviewWindowBuilder::new(app, CIRCLE, WebviewUrl::External(parsed))
        .title("BitPull Volo")
        .inner_size(CIRCLE_SIZE, CIRCLE_SIZE)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .shadow(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .focused(false)
        // Not in what Volo sees of the screen (Windows).
        .content_protected(true)
        // Turning Live on in BitPull's panel is the person's yes: only the microphone, only for this window.
        .on_permission_request(|_, kind| match kind {
            tauri::webview::PermissionKind::Microphone => tauri::webview::PermissionResponse::Allow,
            _ => tauri::webview::PermissionResponse::Deny,
        });
    if let Ok(Some(m)) = app.primary_monitor() {
        let (scale, at, size) = (m.scale_factor(), m.position(), m.size());
        let x = (at.x as f64 + size.width as f64) / scale - CIRCLE_SIZE - 24.0;
        let y = (at.y as f64 + size.height as f64) / scale - CIRCLE_SIZE - 120.0;
        builder = builder.position(x, y);
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.transparent(true);
    }
    let _ = builder.build();
}

/// "#rrggbb" to the window's colour, and dark or light for the bar's text and buttons.
fn apply_window_theme(app: &AppHandle, text: &str) {
    let Ok(theme) = serde_json::from_str::<WindowTheme>(text) else { return };
    let hex = theme.color.trim_start_matches('#');
    if hex.len() != 6 {
        return;
    }
    let Ok(rgb) = u32::from_str_radix(hex, 16) else { return };
    let color = tauri::window::Color(((rgb >> 16) & 0xff) as u8, ((rgb >> 8) & 0xff) as u8, (rgb & 0xff) as u8, 255);
    // Every window of BitPull, the ones opened from the menus too.
    for w in app.webview_windows().values().filter(|w| w.label() != CIRCLE) {
        let _ = w.set_theme(Some(if theme.dark { tauri::Theme::Dark } else { tauri::Theme::Light }));
        let _ = w.set_background_color(Some(color));
    }
}

fn show_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn main() {
    let app = tauri::Builder::default()
        // First: a second start hands its request to this app (taskbar menu, launcher action) and ends.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| match action_from_args(argv) {
            Some(action) => open_action(app, action),
            None => show_window(app),
        }))
        // State first: the watchdog started in setup() uses it.
        .manage(Agent(Mutex::new(None)))
        .plugin(tauri_plugin_updater::Builder::new().build())
        // Starts with the computer, hidden; the saved login is reused.
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec!["--hidden"])))
        .setup(|app| {
            let handle = app.handle().clone();

            // Start at login. Written at every start so it always points to the installed app
            // (also after an update or a move); the user can turn it off in the system settings.
            let _ = app.autolaunch().enable();
            if std::env::args().any(|a| a == "--hidden") {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.hide();
                }
            }

            // Menu-bar / system-tray icon: BitPull keeps running when the window is closed.
            let w = words();
            let open = MenuItem::with_id(app, "open", w.open, true, None::<&str>)?;
            let new_window = MenuItem::with_id(app, "new-window", w.new_window, true, None::<&str>)?;
            let check = MenuItem::with_id(app, "update", w.update, true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", w.quit, true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &new_window, &check, &quit])?;

            // macOS: the Dock icon's menu (right click), with the latest agents read in the background.
            #[cfg(target_os = "macos")]
            {
                let h = handle.clone();
                dock::install(Box::new(dock_items), Box::new(move |action| open_action(&h, action)));
            }
            // Started by a taskbar or launcher item while BitPull was closed: that window opens once the agent answers.
            if std::env::args().any(|a| a.starts_with("--bitpull-open=")) {
                let h = handle.clone();
                std::thread::spawn(move || {
                    for _ in 0..60 {
                        if agent_get("/api/projects").is_some() {
                            if let Some(action) = action_from_args(std::env::args()) {
                                let h2 = h.clone();
                                let _ = h.run_on_main_thread(move || open_action(&h2, action));
                            }
                            break;
                        }
                        std::thread::sleep(Duration::from_secs(1));
                    }
                });
            }
            std::thread::spawn(|| loop {
                if QUITTING.load(Ordering::SeqCst) {
                    break;
                }
                refresh_recent();
                std::thread::sleep(Duration::from_secs(20));
            });
            if !cfg!(target_os = "macos") {
                let h = handle.clone();
                std::thread::spawn(move || {
                    let mut misses = 0;
                    while !QUITTING.load(Ordering::SeqCst) {
                        // An agent that restarts does not make the circle blink: it goes after three missed answers.
                        let show = agent_get("/api/computer/circle").and_then(|v| v["show"].as_bool());
                        misses = if show.is_none() { misses + 1 } else { 0 };
                        if show.is_some() || misses == 3 {
                            let h2 = h.clone();
                            let _ = h.run_on_main_thread(move || sync_circle(&h2, show.unwrap_or(false)));
                        }
                        std::thread::sleep(Duration::from_secs(3));
                    }
                });
            }
            TrayIconBuilder::with_id("bitpull")
                .icon(app.default_window_icon().cloned().expect("app icon"))
                .tooltip("BitPull")
                .menu(&menu)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "open" => show_window(app),
                    "new-window" => open_action(app, DockAction::NewWindow),
                    "update" => {
                        let h = app.clone();
                        tauri::async_runtime::spawn(async move { update_if_available(&h, true).await });
                    }
                    "quit" => {
                        QUITTING.store(true, Ordering::SeqCst);
                        if let Some(mut child) = app.state::<Agent>().0.lock().unwrap().take() {
                            let _ = child.kill();
                        }
                        install_pending_on_quit();
                        app.exit(0);
                    }
                    _ => {}
                })
                .build(app)?;

            // Watchdog: keeps the agent running while the user is logged in.
            let watch = handle.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(5));
                loop {
                    if QUITTING.load(Ordering::SeqCst) {
                        break;
                    }
                    if read_config().map(|c| c.token.is_some()).unwrap_or(false) {
                        if let Some(agent) = watch.try_state::<Agent>() {
                            if let Err(e) = ensure_agent(&agent, &watch.package_info().version.to_string()) {
                                eprintln!("BitPull watchdog: {e}");
                            }
                        }
                    }
                    std::thread::sleep(Duration::from_secs(30));
                }
            });

            // The window's bar takes BitPull's colours (owner's request, 2026-11-29): the page tells the agent its
            // theme, the agent writes it here, and the bar (transparent on macOS) shows the window's colour.
            let themed = handle.clone();
            tauri::async_runtime::spawn(async move {
                let file = bitpull_home().join("window-theme.json");
                let mut last = String::new();
                loop {
                    if let Ok(text) = std::fs::read_to_string(&file) {
                        if text != last {
                            last = text.clone();
                            apply_window_theme(&themed, &text);
                        }
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(700)).await;
                }
            });

            // "Check for updates" pressed in the dashboard: the agent leaves a request file here.
            let requests = handle.clone();
            tauri::async_runtime::spawn(async move {
                let request = bitpull_home().join("update-request");
                loop {
                    if request.exists() {
                        let _ = std::fs::remove_file(&request);
                        update_if_available(&requests, true).await;
                    }
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                }
            });

            // Every 6 hours: look for a new version and download it; it is installed when BitPull is not in use.
            let idle = handle.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    // Off: nothing is downloaded; the panel and the notice still say that a new version is out.
                    if auto_update_on() {
                        update_if_available(&handle, false).await;
                    }
                    tokio::time::sleep(std::time::Duration::from_secs(6 * 3600)).await;
                }
            });
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                    let h = idle.clone();
                    let _ = tauri::async_runtime::spawn_blocking(move || install_pending_if_idle(&h)).await;
                }
            });
            Ok(())
        })
        // Closing the window hides it: BitPull stays in the menu bar / system tray.
        .on_window_event(|window, event| match event {
            // The other windows (opened from the menus) close for real.
            WindowEvent::CloseRequested { api, .. } => {
                if window.label() == "main" && !QUITTING.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
            // Something dragged over the window: the page shows where it can go.
            WindowEvent::DragDrop(DragDropEvent::Enter { .. }) => page_call(window.app_handle(), window.label(), "window.bitpullDragging && window.bitpullDragging(true)"),
            WindowEvent::DragDrop(DragDropEvent::Leave) => page_call(window.app_handle(), window.label(), "window.bitpullDragging && window.bitpullDragging(false)"),
            // Dropped: a folder to work on, or files for the chat. The page asks the person what to do.
            WindowEvent::DragDrop(DragDropEvent::Drop { paths, position }) => {
                let app = window.app_handle().clone();
                let label = window.label().to_string();
                let paths = paths.clone();
                let scale = window.scale_factor().unwrap_or(1.0);
                let (x, y) = (position.x / scale, position.y / scale);
                // Said at once, so the page does not also take the same drop as an ordinary web drop.
                page_call(&app, &label, "window.__bpNativeDropAt = Date.now(); window.bitpullDragging && window.bitpullDragging(false)");
                std::thread::spawn(move || {
                    let js = match post_drop(&paths) {
                        Some(json) => format!("window.bitpullDropped && window.bitpullDropped({json}, {x}, {y})"),
                        None => "window.bitpullDropped && window.bitpullDropped(null, 0, 0)".to_string(),
                    };
                    page_call(&app, &label, &js);
                });
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![status, login, login_browser, company_join, start_agent, coordinator_url])
        .build(tauri::generate_context!())
        .expect("error while building BitPull");

    app.run(|handle, event| match event {
        // macOS only: clicking the Dock icon shows the window again (elsewhere: the tray menu).
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => show_window(handle),
        RunEvent::ExitRequested { api, code, .. } => {
            // Only "Quit" (or an update restart) ends the app; closing the last window does not.
            if code.is_none() && !QUITTING.load(Ordering::SeqCst) {
                api.prevent_exit();
            }
        }
        RunEvent::Exit => {
            if let Some(mut child) = handle.state::<Agent>().0.lock().unwrap().take() {
                let _ = child.kill();
            }
        }
        _ => {}
    });
}
