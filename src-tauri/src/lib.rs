use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItemBuilder, PredefinedMenuItem};
use tauri::{Manager, RunEvent, WindowEvent};

struct Sidecar(Mutex<Option<Child>>);

/// Memory-reclamation state for the hidden window.
///
/// Closing the red button hides the window but keeps the app (and its mail
/// sync) alive. WebKit keeps the hidden page's DOM, decoded images and layer
/// backings in memory, which adds up to hundreds of megabytes over a long
/// session. After the window has been hidden for a while, this app reloads
/// the webview once: the fresh document starts from the empty shell, and the
/// web layer restores the remembered mailbox/thread/scroll from
/// `sessionStorage` when the window is shown again.
///
/// `reload_guard` is set by the web layer while a modal or composer owns
/// unsaved state, so the reload can never discard typed mail.
#[derive(Default)]
struct ShellMemoryState {
    reload_guard: AtomicBool,
}

/// Prefix of the lines the Bun sidecar writes to stdout to request a banner
/// and/or a sound. Everything else on that stream is log output.
const NOTIFY_LINE_PREFIX: &str = "@@BUNMAIL-NOTIFY ";

/// Prefix of the lines that carry the Dock icon's unread count.
const BADGE_LINE_PREFIX: &str = "@@BUNMAIL-BADGE ";

/// "Ping" is the system sound macOS Mail uses for new mail. It ships with
/// every macOS, so nothing has to be bundled or licensed.
#[cfg(target_os = "macos")]
const NOTIFICATION_SOUND: &str = "/System/Library/Sounds/Ping.aiff";

/// Set once the shell has asked macOS for notification permission itself.
static AUTHORIZATION_REQUESTED: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "macos")]
extern "C" {
    fn bunmail_notifications_request_authorization();
    fn bunmail_notifications_show(title: *const std::ffi::c_char, body: *const std::ffi::c_char);
    fn bunmail_notifications_authorization_status() -> std::ffi::c_int;
    fn bunmail_notifications_badge_enabled() -> std::ffi::c_int;
    fn bunmail_set_dock_badge(label: *const std::ffi::c_char);
}

/// What the sidecar asks the shell to present. Title and body are only sent
/// when a banner is wanted; `sound` is independent of them.
#[derive(serde::Deserialize)]
struct ShellNotification {
    title: Option<String>,
    body: Option<String>,
    #[serde(default)]
    sound: bool,
}

/// What the sidecar wants on the Dock icon: 0 clears the badge.
#[derive(serde::Deserialize)]
struct ShellBadge {
    #[serde(default)]
    count: u64,
}

/// UNUserNotificationCenter traps in a process that has no bundle, so the
/// plain binary run by `tauri dev` stays silent instead of crashing.
fn notifications_supported() -> bool {
    cfg!(target_os = "macos") && app_bundle_path().is_some()
}

#[cfg(target_os = "macos")]
fn request_notification_authorization() {
    if !notifications_supported() {
        return;
    }
    // SAFETY: the shim only talks to UNUserNotificationCenter, which accepts
    // calls from any thread.
    unsafe { bunmail_notifications_request_authorization() };
}

#[cfg(not(target_os = "macos"))]
fn request_notification_authorization() {}

#[cfg(target_os = "macos")]
fn show_notification(title: &str, body: &str) {
    if !notifications_supported() {
        return;
    }
    let (Ok(title), Ok(body)) = (std::ffi::CString::new(title), std::ffi::CString::new(body))
    else {
        return;
    };
    // SAFETY: both strings are NUL-terminated and outlive the call.
    unsafe { bunmail_notifications_show(title.as_ptr(), body.as_ptr()) };
}

#[cfg(not(target_os = "macos"))]
fn show_notification(_title: &str, _body: &str) {}

#[cfg(target_os = "macos")]
fn set_dock_badge(count: u64) {
    if !notifications_supported() {
        return;
    }
    let label = if count == 0 { String::new() } else { count.to_string() };
    let Ok(label) = std::ffi::CString::new(label) else {
        return;
    };
    // SAFETY: the string is NUL-terminated and outlives the call.
    unsafe { bunmail_set_dock_badge(label.as_ptr()) };
}

#[cfg(not(target_os = "macos"))]
fn set_dock_badge(_count: u64) {}

fn play_notification_sound() {
    #[cfg(target_os = "macos")]
    {
        if !Path::new(NOTIFICATION_SOUND).is_file() {
            return;
        }
        let Ok(mut player) = Command::new("/usr/bin/afplay")
            .arg(NOTIFICATION_SOUND)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        else {
            return;
        };
        // Reap the short-lived player so repeated notifications leave no
        // zombie processes behind.
        std::thread::spawn(move || {
            let _ = player.wait();
        });
    }
}

/// Asks macOS for permission to show banners. The web layer calls this when
/// the user turns notifications on and at startup while they are on.
#[tauri::command]
fn request_notification_permission() -> bool {
    if !notifications_supported() {
        return false;
    }
    request_notification_authorization();
    AUTHORIZATION_REQUESTED.store(true, Ordering::SeqCst);
    true
}

/// "granted" | "denied" | "not-determined" | "unknown" | "unsupported".
#[tauri::command]
async fn notification_permission_state() -> Result<String, String> {
    if !notifications_supported() {
        return Ok("unsupported".to_string());
    }
    let status = tauri::async_runtime::spawn_blocking(|| {
        #[cfg(target_os = "macos")]
        {
            // SAFETY: the shim is thread-safe and bounded by its own timeout.
            unsafe { bunmail_notifications_authorization_status() }
        }
        #[cfg(not(target_os = "macos"))]
        {
            -1
        }
    })
    .await
    .map_err(|error| error.to_string())?;
    Ok(match status {
        0 => "not-determined",
        1 => "denied",
        2 | 3 => "granted",
        _ => "unknown",
    }
    .to_string())
}

/// "enabled" | "disabled" | "unknown" | "unsupported": whether macOS draws the
/// Dock badge for this app. Notifications can be allowed while the separate
/// "Badge application icon" switch is off.
#[tauri::command]
async fn notification_badge_state() -> Result<String, String> {
    if !notifications_supported() {
        return Ok("unsupported".to_string());
    }
    let state = tauri::async_runtime::spawn_blocking(|| {
        #[cfg(target_os = "macos")]
        {
            // SAFETY: the shim is thread-safe and bounded by its own timeout.
            unsafe { bunmail_notifications_badge_enabled() }
        }
        #[cfg(not(target_os = "macos"))]
        {
            -1
        }
    })
    .await
    .map_err(|error| error.to_string())?;
    Ok(match state {
        1 => "enabled",
        0 => "disabled",
        _ => "unknown",
    }
    .to_string())
}

/// Reads the sidecar's stdout. A hidden or reloaded webview cannot be relied
/// on to still be listening, so new mail reaches the shell through the pipe
/// the shell owns.
fn spawn_sidecar_reader(stdout: std::process::ChildStdout) {
    std::thread::spawn(move || {
        let mut reader = std::io::BufReader::new(stdout);
        let mut line = String::new();
        loop {
            line.clear();
            match std::io::BufRead::read_line(&mut reader, &mut line) {
                Ok(0) | Err(_) => break,
                Ok(_) => {}
            }
            let text = line.trim_end_matches(['\r', '\n']);
            if let Some(json) = text.strip_prefix(BADGE_LINE_PREFIX) {
                if let Ok(request) = serde_json::from_str::<ShellBadge>(json) {
                    set_dock_badge(request.count);
                }
                continue;
            }
            let Some(json) = text.strip_prefix(NOTIFY_LINE_PREFIX) else {
                // Debug builds used to inherit this stream; keep the sidecar's
                // logs visible in the terminal that started `tauri dev`.
                #[cfg(debug_assertions)]
                eprintln!("[sidecar] {text}");
                continue;
            };
            let Ok(request) = serde_json::from_str::<ShellNotification>(json) else {
                continue;
            };
            if let (Some(title), Some(body)) = (request.title.as_deref(), request.body.as_deref()) {
                // Covers a sidecar that starts before the web layer could ask.
                if !AUTHORIZATION_REQUESTED.swap(true, Ordering::SeqCst) {
                    request_notification_authorization();
                }
                show_notification(title, body);
            }
            if request.sound {
                play_notification_sound();
            }
        }
    });
}

/// Formats offered by the avatar picker. Anything that is not a common raster
/// image stays unselectable in the native panel, and the web layer validates
/// against the same list before it decodes the bytes.
#[cfg(target_os = "macos")]
const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff"];
#[cfg(target_os = "macos")]
const MAX_IMAGE_BYTES: u64 = 15 * 1024 * 1024;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
struct PickedImage {
    name: String,
    mime: String,
    data_url: String,
    size: u64,
}

#[cfg(target_os = "macos")]
fn mime_for_extension(extension: &str) -> Option<&'static str> {
    match extension {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "tif" | "tiff" => Some("image/tiff"),
        _ => None,
    }
}

/// Open the macOS open panel restricted to common image formats and return the
/// chosen file as a data URL, so the avatar pipeline never touches the
/// filesystem directly.
#[tauri::command]
async fn pick_image() -> Result<Option<PickedImage>, String> {
    #[cfg(target_os = "macos")]
    {
        use base64::{engine::general_purpose::STANDARD, Engine as _};

        let picked = tauri::async_runtime::spawn_blocking(|| {
            rfd::FileDialog::new()
                .set_title("选择图片")
                .add_filter("常见图片格式", IMAGE_EXTENSIONS)
                .pick_file()
        })
        .await
        .map_err(|error| format!("无法打开文件选择框：{error}"))?;

        let Some(path) = picked else {
            return Ok(None);
        };

        let extension = path
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        let mime = mime_for_extension(&extension)
            .ok_or_else(|| "只支持 PNG、JPEG、GIF、WebP、BMP 或 TIFF 图片".to_string())?;

        let metadata =
            std::fs::metadata(&path).map_err(|error| format!("无法读取这张图片：{error}"))?;
        if metadata.len() > MAX_IMAGE_BYTES {
            return Err("图片不能超过 15 MB".to_string());
        }

        let bytes = std::fs::read(&path).map_err(|error| format!("无法读取这张图片：{error}"))?;
        if bytes.len() as u64 > MAX_IMAGE_BYTES {
            return Err("图片不能超过 15 MB".to_string());
        }

        let name = path
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| format!("avatar.{extension}"));

        return Ok(Some(PickedImage {
            name,
            mime: mime.to_string(),
            data_url: format!("data:{mime};base64,{}", STANDARD.encode(&bytes)),
            size: bytes.len() as u64,
        }));
    }

    #[cfg(not(target_os = "macos"))]
    {
        Err("当前平台暂不支持系统文件选择框".to_string())
    }
}

/// Absolute path of the enclosing `.app` bundle, or `None` in `tauri dev`.
fn app_bundle_path() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let macos_dir = exe.parent()?;
    let contents_dir = macos_dir.parent()?;
    if contents_dir.file_name()? != "Contents" {
        return None;
    }
    let bundle = contents_dir.parent()?;
    if bundle.extension()? != "app" {
        return None;
    }
    Some(bundle.to_path_buf())
}

const CHECK_UPDATES_MENU_ID: &str = "check-for-updates";
const EXPORT_ACCOUNTS_MENU_ID: &str = "export-accounts";
const IMPORT_ACCOUNTS_MENU_ID: &str = "import-accounts";
/// Marks the "restart the app" item below the account-backup section.
const RESTART_MENU_ID: &str = "restart-app";

/// Key equivalents of the two menu items that act on the app itself. macOS
/// draws them next to the titles as ⌃⌘C / ⌃⌘R, the same way it shows ⌘H and
/// ⌘Q on the system items below. Control is spelled out instead of
/// `CmdOrCtrl` because the shortcut must stay Control+Command on every
/// platform.
const CHECK_UPDATES_ACCELERATOR: &str = "Ctrl+Cmd+C";
const RESTART_ACCELERATOR: &str = "Ctrl+Cmd+R";

/// Upper bound for a `.bmail` document on its way through the Tauri IPC.
/// The Bun server enforces the same limit when it encrypts/decrypts.
const MAX_ACCOUNTS_FILE_BYTES: usize = 32 * 1024 * 1024;

/// Default macOS menu with a small transfer section below "检查更新…":
///
///   About · 检查更新… (⌃⌘C) | ─ | 加密导出账号 · 导入账号 | ─ | 重新启动 (⌃⌘R) · Services…
///
/// Keeping `Menu::default` as the base preserves Services/Hide/Quit and the
/// Edit menu (copy & paste shortcuts) exactly as macOS expects them.
fn install_app_menu(app: &tauri::AppHandle) -> tauri::Result<()> {
    let menu = Menu::default(app)?;
    let check_updates = MenuItemBuilder::with_id(CHECK_UPDATES_MENU_ID, "检查更新…")
        .accelerator(CHECK_UPDATES_ACCELERATOR)
        .build(app)?;
    let top_separator = PredefinedMenuItem::separator(app)?;
    let export_accounts =
        MenuItemBuilder::with_id(EXPORT_ACCOUNTS_MENU_ID, "加密导出账号").build(app)?;
    let import_accounts =
        MenuItemBuilder::with_id(IMPORT_ACCOUNTS_MENU_ID, "导入账号").build(app)?;
    let bottom_separator = PredefinedMenuItem::separator(app)?;
    let restart = MenuItemBuilder::with_id(RESTART_MENU_ID, "重新启动")
        .accelerator(RESTART_ACCELERATOR)
        .build(app)?;
    let items = menu.items()?;
    if let Some(app_menu) = items.first().and_then(|item| item.as_submenu()) {
        app_menu.insert(&check_updates, 1)?;
        app_menu.insert(&top_separator, 2)?;
        app_menu.insert(&export_accounts, 3)?;
        app_menu.insert(&import_accounts, 4)?;
        app_menu.insert(&bottom_separator, 5)?;
        app_menu.insert(&restart, 6)?;
    }
    app.set_menu(menu)?;
    Ok(())
}

fn show_main_window(app: &tauri::AppHandle) -> Option<tauri::WebviewWindow> {
    let window = app.get_webview_window("main")?;
    let _ = window.show();
    let _ = window.set_focus();
    Some(window)
}

fn dispatch_web_event(app: &tauri::AppHandle, event: &str) {
    if let Some(window) = show_main_window(app) {
        let _ = window.eval(&format!(
            "window.dispatchEvent(new CustomEvent('{event}'));"
        ));
    }
}

/// Replace path separators in the suggested save name and always end it in
/// `.bmail`; macOS appends the filter extension when the user omits it, but a
/// name containing `:` or `/` would otherwise confuse the panel.
fn suggested_accounts_file_name(value: &str) -> String {
    let cleaned: String = value
        .chars()
        .map(|character| match character {
            '/' | '\\' | ':' | '\0' => '_',
            _ => character,
        })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return "Bun Mail 账号备份.bmail".to_string();
    }
    if trimmed.to_ascii_lowercase().ends_with(".bmail") {
        trimmed.to_string()
    } else {
        format!("{trimmed}.bmail")
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SavedAccountsFile {
    name: String,
    path: String,
    size: u64,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct PickedAccountsFile {
    name: String,
    content: String,
    size: u64,
}

/// Show the real macOS save panel and write the encrypted backup produced by
/// the Bun server. `Ok(None)` means the user cancelled.
#[tauri::command]
async fn save_accounts_file(
    default_name: String,
    content: String,
) -> Result<Option<SavedAccountsFile>, String> {
    if content.is_empty() {
        return Err("备份内容为空".to_string());
    }
    if content.len() > MAX_ACCOUNTS_FILE_BYTES {
        return Err("账号备份超过 32 MB，无法保存".to_string());
    }

    #[cfg(target_os = "macos")]
    {
        let suggested = suggested_accounts_file_name(&default_name);
        let picked = tauri::async_runtime::spawn_blocking(move || {
            rfd::FileDialog::new()
                .set_title("导出 Bun Mail 账号")
                .add_filter("Bun Mail 账号备份", &["bmail"])
                .set_file_name(suggested)
                .save_file()
        })
        .await
        .map_err(|error| format!("无法打开保存面板：{error}"))?;

        let Some(path) = picked else {
            return Ok(None);
        };
        let has_extension = path
            .extension()
            .and_then(|extension| extension.to_str())
            .map(|extension| extension.eq_ignore_ascii_case("bmail"))
            .unwrap_or(false);
        let path = if has_extension {
            path
        } else {
            let mut path = path.into_os_string();
            path.push(".bmail");
            PathBuf::from(path)
        };

        std::fs::write(&path, content.as_bytes())
            .map_err(|error| format!("无法写入备份文件：{error}"))?;
        // The backup carries login credentials (encrypted, but still): keep it
        // readable only by the account that just chose the destination.
        let _ = std::fs::set_permissions(
            &path,
            std::os::unix::fs::PermissionsExt::from_mode(0o600),
        );
        let name = path
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| "账号备份.bmail".to_string());
        return Ok(Some(SavedAccountsFile {
            name,
            path: path.to_string_lossy().to_string(),
            size: content.len() as u64,
        }));
    }

    #[cfg(not(target_os = "macos"))]
    {
        Err("当前平台暂不支持系统保存面板".to_string())
    }
}

/// Show the macOS open panel restricted to `.bmail` files and return the
/// document text. Size and encoding are checked before it reaches the webview.
#[tauri::command]
async fn pick_accounts_file() -> Result<Option<PickedAccountsFile>, String> {
    #[cfg(target_os = "macos")]
    {
        let picked = tauri::async_runtime::spawn_blocking(|| {
            rfd::FileDialog::new()
                .set_title("导入 Bun Mail 账号")
                .add_filter("Bun Mail 账号备份", &["bmail"])
                .pick_file()
        })
        .await
        .map_err(|error| format!("无法打开文件面板：{error}"))?;

        let Some(path) = picked else {
            return Ok(None);
        };
        let metadata =
            std::fs::metadata(&path).map_err(|error| format!("无法读取备份文件：{error}"))?;
        if !metadata.is_file() {
            return Err("请选择 .bmail 备份文件".to_string());
        }
        if metadata.len() > MAX_ACCOUNTS_FILE_BYTES as u64 {
            return Err("备份文件超过 32 MB，无法导入".to_string());
        }
        let bytes = std::fs::read(&path).map_err(|error| format!("无法读取备份文件：{error}"))?;
        if bytes.len() > MAX_ACCOUNTS_FILE_BYTES {
            return Err("备份文件超过 32 MB，无法导入".to_string());
        }
        let content = String::from_utf8(bytes)
            .map_err(|_| "备份文件不是有效的 UTF-8 文本".to_string())?;
        let name = path
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| "账号备份.bmail".to_string());
        return Ok(Some(PickedAccountsFile {
            name,
            size: metadata.len(),
            content,
        }));
    }

    #[cfg(not(target_os = "macos"))]
    {
        Err("当前平台暂不支持系统文件面板".to_string())
    }
}

/// Whether the shell window is currently on screen. The web layer uses this
/// instead of relying on `document.hidden` alone: it is the native truth the
/// idle reclaimer compares against.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ShellVisibility {
    visible: bool,
    minimized: bool,
}

#[tauri::command]
fn shell_visibility(app: tauri::AppHandle) -> ShellVisibility {
    match app.get_webview_window("main") {
        Some(window) => {
            let visible = window.is_visible().unwrap_or(true);
            let minimized = window.is_minimized().unwrap_or(false);
            ShellVisibility {
                visible: visible && !minimized,
                minimized,
            }
        }
        None => ShellVisibility {
            visible: false,
            minimized: false,
        },
    }
}

/// Marks the page as holding state a reload must not throw away (an open
/// composer, a modal with typed input, a send in flight).
#[tauri::command]
fn set_reload_guard(state: tauri::State<'_, ShellMemoryState>, busy: bool) {
    state.reload_guard.store(busy, Ordering::Relaxed);
}

/// How long the window may stay hidden before the webview is reloaded.
/// `BUN_MAIL_IDLE_RELOAD_MS=0` disables the reclaimer; the value only exists
/// so the desktop shell can be exercised with a short delay.
fn hidden_reload_after() -> Duration {
    let millis = std::env::var("BUN_MAIL_IDLE_RELOAD_MS")
        .ok()
        .and_then(|value| value.trim().parse::<u64>().ok())
        .unwrap_or(20 * 60_000);
    Duration::from_millis(millis)
}

fn idle_check_every() -> Duration {
    let millis = std::env::var("BUN_MAIL_IDLE_CHECK_MS")
        .ok()
        .and_then(|value| value.trim().parse::<u64>().ok())
        .unwrap_or(30_000);
    Duration::from_millis(millis.max(500))
}

/// Watches the window and reloads the hidden webview once per hidden period.
/// The app-state report reaches the Bun sidecar separately; this thread only
/// handles the renderer, which a hidden page cannot clean up itself (WebKit
/// suspends its timers, so JavaScript cannot schedule the reload).
fn spawn_idle_reclaimer(app: tauri::AppHandle) {
    let reload_after = hidden_reload_after();
    if reload_after.is_zero() {
        return;
    }
    let check_every = idle_check_every();
    let spawned = std::thread::Builder::new()
        .name("bunmail-idle".to_string())
        .spawn(move || {
            let mut hidden_since: Option<Instant> = None;
            let mut reclaimed = false;
            loop {
                std::thread::sleep(check_every);
                let Some(window) = app.get_webview_window("main") else {
                    continue;
                };
                let visible = window.is_visible().unwrap_or(true)
                    && !window.is_minimized().unwrap_or(false);
                if visible {
                    hidden_since = None;
                    reclaimed = false;
                    continue;
                }
                let since = *hidden_since.get_or_insert_with(Instant::now);
                if reclaimed || since.elapsed() < reload_after {
                    continue;
                }
                if app
                    .state::<ShellMemoryState>()
                    .reload_guard
                    .load(Ordering::Relaxed)
                {
                    continue;
                }
                match window.reload() {
                    Ok(()) => {
                        reclaimed = true;
                        eprintln!(
                            "[idle] reloaded the hidden webview after {}s to release memory",
                            since.elapsed().as_secs()
                        );
                    }
                    Err(error) => {
                        // Retried on the next tick; a transient failure must not
                        // leave a hidden renderer holding the session forever.
                        eprintln!("[idle] could not reload the hidden webview: {error}");
                    }
                }
            }
        });
    if let Err(error) = spawned {
        eprintln!("[idle] could not start the memory reclaimer: {error}");
    }
}

/// Stops the Bun sidecar so the port is free for the next instance before this
/// process goes away.
fn stop_sidecar(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<Sidecar>() {
        if let Ok(mut guard) = state.0.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

fn spawn_server(version: &str, bundle: Option<&Path>) -> std::io::Result<Child> {
    // Debug builds always run the TypeScript entrypoint so `tauri dev` picks
    // up server changes. Release builds use the bundled sidecar.
    #[cfg(debug_assertions)]
    {
        let manifest_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let root = manifest_dir.parent().ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::NotFound, "project root not found")
        })?;

        // LaunchServices does not necessarily inherit the user's shell PATH,
        // so `open "Bun Mail.app"` can start the debug shell without finding
        // `bun` on PATH. Try the common install locations explicitly instead
        // of leaving the app without a sidecar.
        let mut candidates: Vec<String> = Vec::new();
        if let Ok(value) = std::env::var("BUN_MAIL_BUN") {
            if !value.trim().is_empty() {
                candidates.push(value);
            }
        }
        if let Ok(home) = std::env::var("HOME") {
            candidates.push(format!("{home}/.bun/bin/bun"));
        }
        candidates.push("/opt/homebrew/bin/bun".to_string());
        candidates.push("/usr/local/bin/bun".to_string());
        candidates.push("bun".to_string());

        let mut last_error: Option<std::io::Error> = None;
        for candidate in candidates {
            if candidate != "bun" && !std::path::Path::new(&candidate).is_file() {
                continue;
            }
            let mut command = Command::new(&candidate);
            command
                .arg("run")
                .arg("src/main.ts")
                .current_dir(root)
                .env("BUN_MAIL_PORT", "43117")
                .env("BUN_MAIL_APP_VERSION", version)
                .stdout(Stdio::piped())
                .stderr(Stdio::inherit());
            if let Some(bundle) = bundle {
                command.env("BUN_MAIL_APP_BUNDLE", bundle);
            }
            let result = command.spawn();
            match result {
                Ok(child) => return Ok(child),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    last_error = Some(error);
                }
                Err(error) => return Err(error),
            }
        }

        Err(last_error.unwrap_or_else(|| {
            std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "bun executable not found; set BUN_MAIL_BUN to its absolute path",
            )
        }))
    }

    #[cfg(not(debug_assertions))]
    {
        let exe = std::env::current_exe()?;
        let dir = exe.parent().ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::NotFound, "executable directory not found")
        })?;
        let sidecar = dir.join("bun-mail-server");
        if !sidecar.exists() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "bundled bun-mail-server sidecar not found",
            ));
        }
        let mut command = Command::new(sidecar);
        command
            .env("BUN_MAIL_PORT", "43117")
            .env("BUN_MAIL_APP_VERSION", version)
            // The shell reads notification requests from this stream.
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if let Some(bundle) = bundle {
            command.env("BUN_MAIL_APP_BUNDLE", bundle);
        }
        command.spawn()
    }
}

/// Quits the current build and launches the freshly installed bundle. The
/// sidecar is stopped first so the new instance can bind its port.
#[tauri::command]
fn restart_to_update(app: tauri::AppHandle) -> Result<(), String> {
    let bundle = app_bundle_path().ok_or_else(|| "当前不是 .app 包，无法自动重启".to_string())?;

    stop_sidecar(&app);

    Command::new("/usr/bin/open")
        .arg("-n")
        .arg(&bundle)
        .spawn()
        .map_err(|error| format!("启动新版本失败：{error}"))?;

    app.exit(0);
    Ok(())
}

/// Applies the appearance chosen in Settings to the native shell, so window
/// vibrancy, the menu bar and the traffic lights follow the page. `None`
/// restores the system appearance.
#[tauri::command]
fn set_app_theme(app: tauri::AppHandle, theme: Option<String>) {
    let theme = match theme.as_deref() {
        Some("light") => Some(tauri::Theme::Light),
        Some("dark") => Some(tauri::Theme::Dark),
        _ => None,
    };
    app.set_theme(theme);
}

/// Full quit followed by a fresh launch. The sidecar is stopped first so the
/// new instance can bind the port, then the bundle is reopened through
/// LaunchServices without `-g`, which also brings the new window to the front.
fn restart_app(app: &tauri::AppHandle) {
    stop_sidecar(app);

    // `tauri dev` runs from a plain binary instead of an .app bundle.
    let Some(bundle) = app_bundle_path() else {
        app.restart();
    };

    match Command::new("/usr/bin/open")
        .arg("-n")
        .arg(&bundle)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(_) => app.exit(0),
        Err(error) => {
            eprintln!("failed to relaunch Bun Mail: {error}");
            app.restart();
        }
    }
}

/// WKWebView keeps a disk network cache keyed by the app's custom scheme.
/// Without invalidation, a freshly installed build can keep serving the
/// previous index.html (and its hashed JS/CSS), so an update appears to do
/// nothing. Clear only the network cache when CFBundleVersion changes; the
/// WebKit website data store (localStorage, theme choices) is left alone.
fn refresh_webview_cache_for_new_build() {
    #[cfg(target_os = "macos")]
    {
        let Some(bundle) = app_bundle_path() else {
            return;
        };
        let plist = bundle.join("Contents/Info.plist");
        let read_plist = |key: &str| -> Option<String> {
            let output = Command::new("/usr/bin/plutil")
                .args(["-extract", key, "raw", "-o", "-"])
                .arg(&plist)
                .output()
                .ok()?;
            let value = String::from_utf8_lossy(&output.stdout).trim().to_string();
            (!value.is_empty()).then_some(value)
        };
        let Some(build) = read_plist("CFBundleVersion") else {
            return;
        };
        let Some(identifier) = read_plist("CFBundleIdentifier") else {
            return;
        };
        let Ok(home) = std::env::var("HOME") else {
            return;
        };
        let cache_root = PathBuf::from(home).join("Library/Caches").join(identifier);
        let marker = cache_root.join("webview-cache-build.txt");
        let previous = std::fs::read_to_string(&marker)
            .ok()
            .map(|value| value.trim().to_string());
        if previous.as_deref() == Some(build.as_str()) {
            return;
        }
        let network_cache = cache_root.join("WebKit/NetworkCache");
        if network_cache.exists() {
            let _ = std::fs::remove_dir_all(&network_cache);
        }
        if std::fs::create_dir_all(&cache_root).is_ok() {
            let _ = std::fs::write(&marker, &build);
        }
    }
}

pub fn run() {
    refresh_webview_cache_for_new_build();

    tauri::Builder::default()
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    // macOS convention: the red button closes the window, the
                    // app (and its mail sync sidecar) keeps running. Cmd+Q or
                    // the app menu still quits for real.
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .setup(|app| {
            let version = app.package_info().version.to_string();
            let bundle = app_bundle_path();
            match spawn_server(&version, bundle.as_deref()) {
                Ok(mut child) => {
                    if let Some(stdout) = child.stdout.take() {
                        spawn_sidecar_reader(stdout);
                    }
                    app.manage(Sidecar(Mutex::new(Some(child))));
                }
                Err(error) => {
                    eprintln!("failed to start Bun Mail server: {error}");
                    app.manage(Sidecar(Mutex::new(None)));
                }
            }

            install_app_menu(app.handle())?;

            app.manage(ShellMemoryState::default());
            spawn_idle_reclaimer(app.handle().clone());
            Ok(())
        })
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if id == CHECK_UPDATES_MENU_ID {
                // The web layer owns the update UI; it listens for this event
                // and asks the sidecar to check for updates.
                dispatch_web_event(app, "bunmail:check-updates");
            } else if id == EXPORT_ACCOUNTS_MENU_ID {
                dispatch_web_event(app, "bunmail:export-accounts");
            } else if id == IMPORT_ACCOUNTS_MENU_ID {
                dispatch_web_event(app, "bunmail:import-accounts");
            } else if id == RESTART_MENU_ID {
                restart_app(app);
            }
        })
        .invoke_handler(tauri::generate_handler![
            pick_image,
            pick_accounts_file,
            save_accounts_file,
            restart_to_update,
            set_app_theme,
            shell_visibility,
            set_reload_guard,
            request_notification_permission,
            notification_permission_state,
            notification_badge_state
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| match event {
            RunEvent::Reopen {
                has_visible_windows,
                ..
            } => {
                if !has_visible_windows {
                    if let Some(window) = app_handle.get_webview_window("main") {
                        let _ = window.show();
                        let _ = window.set_focus();
                    }
                }
            }
            RunEvent::Exit | RunEvent::ExitRequested { .. } => {
                if let Some(state) = app_handle.try_state::<Sidecar>() {
                    if let Ok(mut guard) = state.0.lock() {
                        if let Some(mut child) = guard.take() {
                            let _ = child.kill();
                            let _ = child.wait();
                        }
                    }
                }
            }
            _ => {}
        });
}