use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItemBuilder, PredefinedMenuItem};
use tauri::{Manager, RunEvent, WindowEvent};

struct Sidecar(Mutex<Option<Child>>);

/// Memory-reclamation state for the background window.
///
/// Closing the red button hides the window, and switching to another app
/// leaves it open behind that app; either way the app keeps its mail sync
/// alive. WebKit keeps the background page's DOM, decoded images and layer
/// backings in memory, which adds up to hundreds of megabytes over a long
/// session. After the window has not been in use for a while, this app
/// reloads the webview once: the fresh document starts from the empty shell,
/// and the web layer restores the remembered mailbox/thread/scroll from
/// `sessionStorage` when the window is used again.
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

/// Set once the shell has asked macOS for notification permission itself.
static AUTHORIZATION_REQUESTED: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "macos")]
extern "C" {
    fn bunmail_notifications_request_authorization();
    fn bunmail_notifications_show(
        title: *const std::ffi::c_char,
        body: *const std::ffi::c_char,
        sound: bool,
    );
    fn bunmail_notifications_play_sound();
    fn bunmail_notifications_authorization_status() -> std::ffi::c_int;
    fn bunmail_notifications_badge_enabled() -> std::ffi::c_int;
    fn bunmail_set_dock_badge(label: *const std::ffi::c_char);
    /// Bitmask from `window_state.m`: visible, minimized, app active, occluded.
    fn bunmail_window_flags(ns_window: *mut std::ffi::c_void) -> std::ffi::c_int;
    /// `NULL`, or a malloc'd NUL-terminated string owned by the caller:
    /// every preferred language joined by `\n`, empty when there is none.
    fn bunmail_preferred_language() -> *mut std::ffi::c_char;
    fn free(pointer: *mut std::ffi::c_void);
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

/// Shows a banner; `sound` asks for the system sound to be played with it.
#[cfg(target_os = "macos")]
fn show_notification(title: &str, body: &str, sound: bool) {
    if !notifications_supported() {
        return;
    }
    let (Ok(title), Ok(body)) = (std::ffi::CString::new(title), std::ffi::CString::new(body))
    else {
        return;
    };
    // SAFETY: both strings are NUL-terminated and outlive the call.
    unsafe { bunmail_notifications_show(title.as_ptr(), body.as_ptr(), sound) };
}

#[cfg(not(target_os = "macos"))]
fn show_notification(_title: &str, _body: &str, _sound: bool) {}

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

// ------------------------------------------------------------------ language
//
// The shell draws a little native UI of its own (the menu bar and the file
// panels). Its language is `zh-CN` or `en`, the same two values the web layer
// resolves and the sidecar persists in `locale.json`. The menu bar is built
// once at launch, so it keeps the startup language until the app restarts;
// everything the commands draw follows the language the web layer last
// reported through `set_app_locale`.

/// The language used before anything else is known (an empty preference list).
const LOCALE_ZH: &str = "zh-CN";
const LOCALE_EN: &str = "en";

/// `Some` for a language the shell ships text for, `None` for anything else.
fn supported_locale(value: &str) -> Option<&'static str> {
    match value {
        LOCALE_ZH => Some(LOCALE_ZH),
        LOCALE_EN => Some(LOCALE_EN),
        _ => None,
    }
}

/// `resolveLocale()` from `shared/i18n/index.ts`, applied to a list of
/// preferred-language tags: the first tag that starts with `zh` gives
/// Chinese and the first that starts with `en` gives English; a list without
/// either falls back to English, and an empty list to the default.
fn resolve_locale<S: AsRef<str>>(preferred: &[S]) -> &'static str {
    let mut any = false;
    for tag in preferred {
        let tag = tag.as_ref().trim().to_lowercase();
        if tag.is_empty() {
            continue;
        }
        any = true;
        if tag.starts_with("zh") {
            return LOCALE_ZH;
        }
        if tag.starts_with("en") {
            return LOCALE_EN;
        }
    }
    if any {
        LOCALE_EN
    } else {
        LOCALE_ZH
    }
}

/// Every string the shell itself puts in front of the user: the four menu
/// items, the file-panel titles and filters, and the default backup file
/// name. Errors are not here: they are codes the web layer phrases.
const SHELL_TEXT: &[(&str, &str, &str)] = &[
    // key, zh-CN, en
    ("menu.check_updates", "检查更新…", "Check for Updates…"),
    ("menu.export_accounts", "加密导出账号", "Export Accounts (Encrypted)"),
    ("menu.import_accounts", "导入账号", "Import Accounts"),
    ("menu.restart", "重新启动", "Restart"),
    ("panel.pick_image", "选择图片", "Choose an Image"),
    ("filter.images", "常见图片格式", "Common image formats"),
    ("panel.export_accounts", "导出 Bun Mail 账号", "Export Bun Mail Accounts"),
    ("panel.import_accounts", "导入 Bun Mail 账号", "Import Bun Mail Accounts"),
    ("filter.accounts_backup", "Bun Mail 账号备份", "Bun Mail accounts backup"),
    ("panel.export_eml", "导出邮件", "Export Mail"),
    ("panel.export_eml_folder", "选择导出文件夹", "Choose Export Folder"),
    ("filter.eml", "邮件文件", "Mail message"),
    ("file.accounts_backup", "Bun Mail 账号备份.bmail", "Bun Mail accounts backup.bmail"),
];

/// One string of `SHELL_TEXT` in `locale`; any other language gets zh-CN.
fn tr(locale: &str, key: &str) -> &'static str {
    match SHELL_TEXT.iter().find(|(name, _, _)| *name == key) {
        Some((_, zh, en)) => {
            if locale == LOCALE_EN {
                en
            } else {
                zh
            }
        }
        None => {
            debug_assert!(false, "no shell text for {key}");
            ""
        }
    }
}

/// The language the file panels are drawn in right now. Managed at startup
/// with the value the menu was built in, then updated by `set_app_locale`.
struct ShellLocale(Mutex<String>);

/// Records the language the web layer resolved, at startup and on every
/// change. The menu is deliberately left alone: it was built at launch and
/// changes only after a restart. An unsupported value is ignored, so the
/// previous language stays in effect.
#[tauri::command]
fn set_app_locale(state: tauri::State<'_, ShellLocale>, locale: String) {
    let Some(locale) = supported_locale(&locale) else {
        return;
    };
    if let Ok(mut current) = state.0.lock() {
        *current = locale.to_string();
    }
}

/// The current panel language, normalised to one of the two we ship.
fn live_locale(state: &ShellLocale) -> &'static str {
    let current = state.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    supported_locale(&current).unwrap_or(LOCALE_ZH)
}

/// Every entry of `NSLocale.preferredLanguages`, in order and joined by `\n`
/// (`zh-Hans-CN\nen-US`). The shim answers with an empty string when macOS
/// reports no preference, and with NULL only when it cannot allocate.
#[cfg(target_os = "macos")]
fn system_preferred_languages() -> String {
    // SAFETY: the shim returns either NULL or a malloc'd NUL-terminated
    // string; this function owns it and releases it with `free`.
    unsafe {
        let raw = bunmail_preferred_language();
        if raw.is_null() {
            return String::new();
        }
        let joined = std::ffi::CStr::from_ptr(raw).to_string_lossy().into_owned();
        free(raw.cast());
        joined
    }
}

/// No language list to ask for, which the rule treats as an empty list.
#[cfg(not(target_os = "macos"))]
fn system_preferred_languages() -> String {
    String::new()
}

/// The shim's joined list as the rule's input: one tag per entry, without
/// the empty ones.
fn preferred_language_tags(joined: &str) -> Vec<&str> {
    joined.split('\n').filter(|tag| !tag.is_empty()).collect()
}

/// Where the sidecar keeps `locale.json`: `BUN_MAIL_DATA_DIR` when the
/// shell's environment sets it, otherwise the app's Application Support
/// folder (the default `src/config.ts` uses).
fn bunmail_data_dir() -> Option<PathBuf> {
    if let Some(value) = std::env::var_os("BUN_MAIL_DATA_DIR") {
        return Some(PathBuf::from(value));
    }
    let home = std::env::var_os("HOME")?;
    if home.is_empty() {
        return None;
    }
    Some(PathBuf::from(home).join("Library/Application Support/BunMail"))
}

// ------------------------------------------------------------- window size

/// The window's own minimums, mirrored from `tauri.conf.json`: a stored size
/// smaller than these would be snapped by the OS anyway.
const MIN_WINDOW_WIDTH: f64 = 960.0;
const MIN_WINDOW_HEIGHT: f64 = 620.0;

#[derive(serde::Serialize, serde::Deserialize)]
struct PersistedWindowSize {
    width: f64,
    height: f64,
}

fn window_state_path() -> Option<PathBuf> {
    bunmail_data_dir().map(|dir| dir.join("window.json"))
}

/// A stored size is usable only when both sides are real numbers at least as
/// large as the window's minimum.
fn sanitize_window_size(width: f64, height: f64) -> Option<(f64, f64)> {
    if !width.is_finite() || !height.is_finite() {
        return None;
    }
    if width < MIN_WINDOW_WIDTH || height < MIN_WINDOW_HEIGHT {
        return None;
    }
    Some((width.round(), height.round()))
}

/// Reads one stored size; a missing or unreadable file means "no size yet".
fn read_window_size_file(path: &std::path::Path) -> Option<(f64, f64)> {
    let text = std::fs::read_to_string(path).ok()?;
    let saved: PersistedWindowSize = serde_json::from_str(&text).ok()?;
    sanitize_window_size(saved.width, saved.height)
}

/// The size the last session ended with, if one was stored and still usable.
fn persisted_window_size() -> Option<(f64, f64)> {
    read_window_size_file(&window_state_path()?)
}

/// A size saved on a large display has to fit the one the window opens on.
fn fit_window_to_screen(
    window: &tauri::WebviewWindow,
    width: f64,
    height: f64,
) -> (f64, f64) {
    let Some(monitor) = window.current_monitor().ok().flatten() else {
        return (width, height);
    };
    let screen = monitor.size().to_logical::<f64>(monitor.scale_factor());
    (
        width.min(screen.width).max(MIN_WINDOW_WIDTH),
        height.min(screen.height).max(MIN_WINDOW_HEIGHT),
    )
}

/// Remembers the size the user left the window at. A fullscreen window
/// reports the whole screen, which is not the size to come back to.
fn save_window_size(window: &tauri::WebviewWindow) {
    if window.is_fullscreen().unwrap_or(false) {
        return;
    }
    let (Ok(size), Ok(scale)) = (window.inner_size(), window.scale_factor()) else {
        return;
    };
    let logical = size.to_logical::<f64>(scale);
    let Some((width, height)) = sanitize_window_size(logical.width, logical.height) else {
        return;
    };
    let Some(path) = window_state_path() else {
        return;
    };
    write_window_size_file(&path, width, height);
}

/// Writes the stored size, creating the data directory when it is the first
/// launch. Best effort: a window that cannot record its size still opens.
fn write_window_size_file(path: &std::path::Path, width: f64, height: f64) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_vec(&PersistedWindowSize { width, height }) {
        let _ = std::fs::write(path, json);
    }
}

/// Dragging a window edge fires many resize events; one write every so often
/// is enough to survive a crash, and the final size lands on close.
static WINDOW_SAVE_AT: Mutex<Option<std::time::Instant>> = Mutex::new(None);

fn save_window_size_throttled(window: &tauri::WebviewWindow) {
    let now = std::time::Instant::now();
    if let Ok(mut slot) = WINDOW_SAVE_AT.lock() {
        if let Some(last) = *slot {
            if now.duration_since(last) < std::time::Duration::from_millis(400) {
                return;
            }
        }
        *slot = Some(now);
    }
    save_window_size(window);
}

/// Applies the stored size at launch. The window stays centred, which is what
/// `tauri.conf.json` asks for, so only the size is restored.
fn restore_window_size(window: &tauri::WebviewWindow) {
    let Some((width, height)) = persisted_window_size() else {
        return;
    };
    let (width, height) = fit_window_to_screen(window, width, height);
    let _ = window.set_size(tauri::LogicalSize::new(width, height));
    let _ = window.center();
}

#[derive(serde::Deserialize)]
struct PersistedLocale {
    #[serde(default)]
    locale: Option<String>,
}

/// The language the sidecar persisted, or `None` when `locale.json` is
/// missing, unreadable or does not hold a supported language.
fn persisted_locale() -> Option<&'static str> {
    let path = bunmail_data_dir()?.join("locale.json");
    let text = std::fs::read_to_string(path).ok()?;
    let file: PersistedLocale = serde_json::from_str(&text).ok()?;
    supported_locale(file.locale.as_deref()?)
}

/// The language the menu bar is built in, resolved once at launch: the one
/// the sidecar persisted, or the system's when there is none yet. The system
/// answer is the whole `NSLocale.preferredLanguages` list, so the menu lands
/// on the same language as the web layer from the very first launch.
fn startup_locale() -> &'static str {
    if let Some(locale) = persisted_locale() {
        return locale;
    }
    resolve_locale(&preferred_language_tags(&system_preferred_languages()))
}

/// A failure the web layer phrases itself through `errors.<code>` in the
/// active language. `params.detail` carries text that is not ours to
/// translate (an rfd or OS error); other params are values the message
/// interpolates, such as a size limit.
fn shell_error(code: &str, params: serde_json::Value) -> serde_json::Value {
    serde_json::json!({ "code": code, "params": params })
}

/// A size limit for an error message, e.g. `15 MB`.
fn megabytes_text(megabytes: usize) -> String {
    format!("{megabytes} MB")
}

/// Plays the system sound without a banner. A banner carries its own sound
/// instead, so that macOS plays the two together.
fn play_notification_sound() {
    #[cfg(target_os = "macos")]
    {
        // SAFETY: the shim only plays a system sound through NSSound.
        unsafe { bunmail_notifications_play_sound() };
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
                // macOS plays the sound together with the banner.
                show_notification(title, body, request.sound);
            } else if request.sound {
                // Sound without a banner has to be played by the shell itself.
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
const MAX_IMAGE_MB: usize = 15;
#[cfg(target_os = "macos")]
const MAX_IMAGE_BYTES: u64 = MAX_IMAGE_MB as u64 * 1024 * 1024;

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
async fn pick_image(
    locale: tauri::State<'_, ShellLocale>,
) -> Result<Option<PickedImage>, serde_json::Value> {
    let locale = live_locale(&locale);

    #[cfg(target_os = "macos")]
    {
        use base64::{engine::general_purpose::STANDARD, Engine as _};

        let picked = tauri::async_runtime::spawn_blocking(move || {
            rfd::FileDialog::new()
                .set_title(tr(locale, "panel.pick_image"))
                .add_filter(tr(locale, "filter.images"), IMAGE_EXTENSIONS)
                .pick_file()
        })
        .await
        .map_err(|error| {
            shell_error(
                "shell.image_picker_failed",
                serde_json::json!({ "detail": error.to_string() }),
            )
        })?;

        let Some(path) = picked else {
            return Ok(None);
        };

        let extension = path
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        let mime = mime_for_extension(&extension).ok_or_else(|| {
            shell_error("shell.image_unsupported_type", serde_json::json!({}))
        })?;

        let metadata = std::fs::metadata(&path).map_err(|error| {
            shell_error(
                "shell.image_read_failed",
                serde_json::json!({ "detail": error.to_string() }),
            )
        })?;
        if metadata.len() > MAX_IMAGE_BYTES {
            return Err(shell_error(
                "shell.image_too_large",
                serde_json::json!({ "max": megabytes_text(MAX_IMAGE_MB) }),
            ));
        }

        let bytes = std::fs::read(&path).map_err(|error| {
            shell_error(
                "shell.image_read_failed",
                serde_json::json!({ "detail": error.to_string() }),
            )
        })?;
        if bytes.len() as u64 > MAX_IMAGE_BYTES {
            return Err(shell_error(
                "shell.image_too_large",
                serde_json::json!({ "max": megabytes_text(MAX_IMAGE_MB) }),
            ));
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
        let _ = locale;
        Err(shell_error(
            "shell.panel_unsupported",
            serde_json::json!({}),
        ))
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
const MAX_ACCOUNTS_FILE_MB: usize = 32;
const MAX_ACCOUNTS_FILE_BYTES: usize = MAX_ACCOUNTS_FILE_MB * 1024 * 1024;

/// Default macOS menu with a small transfer section below "检查更新…"
/// (shown here in Chinese; the titles are built in `locale`):
///
///   About · 检查更新… (⌃⌘C) | ─ | 加密导出账号 · 导入账号 | ─ | 重新启动 (⌃⌘R) · Services…
///
/// Keeping `Menu::default` as the base preserves Services/Hide/Quit and the
/// Edit menu (copy & paste shortcuts) exactly as macOS expects them.
fn install_app_menu(app: &tauri::AppHandle, locale: &str) -> tauri::Result<()> {
    let menu = Menu::default(app)?;
    let check_updates =
        MenuItemBuilder::with_id(CHECK_UPDATES_MENU_ID, tr(locale, "menu.check_updates"))
            .accelerator(CHECK_UPDATES_ACCELERATOR)
            .build(app)?;
    let top_separator = PredefinedMenuItem::separator(app)?;
    let export_accounts =
        MenuItemBuilder::with_id(EXPORT_ACCOUNTS_MENU_ID, tr(locale, "menu.export_accounts"))
            .build(app)?;
    let import_accounts =
        MenuItemBuilder::with_id(IMPORT_ACCOUNTS_MENU_ID, tr(locale, "menu.import_accounts"))
            .build(app)?;
    let bottom_separator = PredefinedMenuItem::separator(app)?;
    let restart = MenuItemBuilder::with_id(RESTART_MENU_ID, tr(locale, "menu.restart"))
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
fn suggested_accounts_file_name(value: &str, locale: &str) -> String {
    let cleaned: String = value
        .chars()
        .map(|character| match character {
            '/' | '\\' | ':' | '\0' => '_',
            _ => character,
        })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return tr(locale, "file.accounts_backup").to_string();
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
// ------------------------------------------------------------ eml export

/// The folder the export panel just returned. `write_eml_file` writes only
/// inside it, so a webview string can never reach another part of the disk.
struct EmlTarget(Mutex<Option<std::path::PathBuf>>);

/// One exported message may not exceed this; the sidecar checks the same size.
const MAX_EML_MB: usize = 40;
const MAX_EML_BYTES: usize = MAX_EML_MB * 1024 * 1024;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SavedEmlFile {
    name: String,
    path: String,
    size: u64,
}

/// A subject used as a file name: separators, control characters and the
/// path-ish pieces macOS rejects are replaced, and a hopeless name falls back
/// to `mail`.
fn safe_eml_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => ' ',
            c if (c as u32) < 0x20 || c as u32 == 0x7f => ' ',
            c => c,
        })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim_matches('.').trim();
    let shortened: String = trimmed.chars().take(120).collect();
    let stem = if shortened.is_empty() {
        "mail".to_string()
    } else {
        shortened
    };
    if stem.to_lowercase().ends_with(".eml") {
        stem
    } else {
        format!("{stem}.eml")
    }
}

/// `a.eml`, `a (2).eml`, … inside `dir`, so an export never overwrites a file
/// the user already has.
fn unique_eml_path(dir: &std::path::Path, name: &str) -> std::path::PathBuf {
    let candidate = dir.join(name);
    if !candidate.exists() {
        return candidate;
    }
    let stem = name.strip_suffix(".eml").unwrap_or(name);
    for index in 2..10_000 {
        let next = dir.join(format!("{stem} ({index}).eml"));
        if !next.exists() {
            return next;
        }
    }
    candidate
}

fn decode_eml(content: &str) -> Result<Vec<u8>, serde_json::Value> {
    if content.is_empty() {
        return Err(shell_error("shell.eml_empty", serde_json::json!({})));
    }
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let bytes = STANDARD.decode(content).map_err(|error| {
        shell_error(
            "shell.eml_write_failed",
            serde_json::json!({ "detail": error.to_string() }),
        )
    })?;
    if bytes.len() > MAX_EML_BYTES {
        return Err(shell_error(
            "shell.eml_too_large",
            serde_json::json!({ "max": megabytes_text(MAX_EML_MB) }),
        ));
    }
    Ok(bytes)
}

/// Save one message. The panel suggests the name the sidecar already built.
#[tauri::command]
async fn save_eml_file(
    locale: tauri::State<'_, ShellLocale>,
    default_name: String,
    content: String,
) -> Result<Option<SavedEmlFile>, serde_json::Value> {
    let bytes = decode_eml(&content)?;
    let locale = live_locale(&locale);

    #[cfg(target_os = "macos")]
    {
        let suggested = safe_eml_name(&default_name);
        let picked = tauri::async_runtime::spawn_blocking(move || {
            rfd::FileDialog::new()
                .set_title(tr(locale, "panel.export_eml"))
                .add_filter(tr(locale, "filter.eml"), &["eml"])
                .set_file_name(suggested)
                .save_file()
        })
        .await
        .map_err(|error| {
            shell_error(
                "shell.eml_panel_failed",
                serde_json::json!({ "detail": error.to_string() }),
            )
        })?;

        let Some(path) = picked else {
            return Ok(None);
        };
        let path = if path
            .extension()
            .and_then(|extension| extension.to_str())
            .map(|extension| extension.eq_ignore_ascii_case("eml"))
            .unwrap_or(false)
        {
            path
        } else {
            let mut path = path.into_os_string();
            path.push(".eml");
            PathBuf::from(path)
        };

        std::fs::write(&path, &bytes).map_err(|error| {
            shell_error(
                "shell.eml_write_failed",
                serde_json::json!({ "detail": error.to_string() }),
            )
        })?;
        let name = path
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| "mail.eml".to_string());
        return Ok(Some(SavedEmlFile {
            name,
            path: path.to_string_lossy().to_string(),
            size: bytes.len() as u64,
        }));
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (locale, default_name);
        Err(shell_error("shell.panel_unsupported", serde_json::json!({})))
    }
}

/// Let the user pick one folder for a multi-message export.
#[tauri::command]
async fn pick_eml_folder(
    locale: tauri::State<'_, ShellLocale>,
    target: tauri::State<'_, EmlTarget>,
) -> Result<Option<String>, serde_json::Value> {
    let locale = live_locale(&locale);

    #[cfg(target_os = "macos")]
    {
        let picked = tauri::async_runtime::spawn_blocking(move || {
            rfd::FileDialog::new()
                .set_title(tr(locale, "panel.export_eml_folder"))
                .pick_folder()
        })
        .await
        .map_err(|error| {
            shell_error(
                "shell.eml_folder_failed",
                serde_json::json!({ "detail": error.to_string() }),
            )
        })?;
        if let Ok(mut slot) = target.0.lock() {
            *slot = picked.clone();
        }
        return Ok(picked.map(|path| path.to_string_lossy().to_string()));
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = locale;
        Err(shell_error("shell.panel_unsupported", serde_json::json!({})))
    }
}

/// Write one message into the folder the user chose.
#[tauri::command]
async fn write_eml_file(
    target: tauri::State<'_, EmlTarget>,
    folder: String,
    name: String,
    content: String,
) -> Result<SavedEmlFile, serde_json::Value> {
    let bytes = decode_eml(&content)?;
    let dir = PathBuf::from(folder);
    let allowed = target
        .0
        .lock()
        .ok()
        .and_then(|slot| slot.clone())
        .map(|path| path == dir)
        .unwrap_or(false);
    if !allowed {
        return Err(shell_error(
            "shell.eml_folder_not_picked",
            serde_json::json!({}),
        ));
    }
    if !dir.is_dir() {
        return Err(shell_error(
            "shell.eml_write_failed",
            serde_json::json!({ "detail": "folder not found" }),
        ));
    }
    let path = unique_eml_path(&dir, &safe_eml_name(&name));
    std::fs::write(&path, &bytes).map_err(|error| {
        shell_error(
            "shell.eml_write_failed",
            serde_json::json!({ "detail": error.to_string() }),
        )
    })?;
    let written = path
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "mail.eml".to_string());
    Ok(SavedEmlFile {
        name: written,
        path: path.to_string_lossy().to_string(),
        size: bytes.len() as u64,
    })
}

#[tauri::command]
async fn save_accounts_file(
    locale: tauri::State<'_, ShellLocale>,
    default_name: String,
    content: String,
) -> Result<Option<SavedAccountsFile>, serde_json::Value> {
    if content.is_empty() {
        return Err(shell_error("shell.backup_empty", serde_json::json!({})));
    }
    if content.len() > MAX_ACCOUNTS_FILE_BYTES {
        return Err(shell_error(
            "shell.backup_too_large",
            serde_json::json!({ "max": megabytes_text(MAX_ACCOUNTS_FILE_MB) }),
        ));
    }
    let locale = live_locale(&locale);

    #[cfg(target_os = "macos")]
    {
        let suggested = suggested_accounts_file_name(&default_name, locale);
        let picked = tauri::async_runtime::spawn_blocking(move || {
            rfd::FileDialog::new()
                .set_title(tr(locale, "panel.export_accounts"))
                .add_filter(tr(locale, "filter.accounts_backup"), &["bmail"])
                .set_file_name(suggested)
                .save_file()
        })
        .await
        .map_err(|error| {
            shell_error(
                "shell.backup_panel_failed",
                serde_json::json!({ "detail": error.to_string() }),
            )
        })?;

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

        std::fs::write(&path, content.as_bytes()).map_err(|error| {
            shell_error(
                "shell.backup_write_failed",
                serde_json::json!({ "detail": error.to_string() }),
            )
        })?;
        // The backup carries login credentials (encrypted, but still): keep it
        // readable only by the account that just chose the destination.
        let _ = std::fs::set_permissions(
            &path,
            std::os::unix::fs::PermissionsExt::from_mode(0o600),
        );
        let name = path
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| tr(locale, "file.accounts_backup").to_string());
        return Ok(Some(SavedAccountsFile {
            name,
            path: path.to_string_lossy().to_string(),
            size: content.len() as u64,
        }));
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (locale, default_name);
        Err(shell_error(
            "shell.panel_unsupported",
            serde_json::json!({}),
        ))
    }
}

/// Show the macOS open panel restricted to `.bmail` files and return the
/// document text. Size and encoding are checked before it reaches the webview.
#[tauri::command]
async fn pick_accounts_file(
    locale: tauri::State<'_, ShellLocale>,
) -> Result<Option<PickedAccountsFile>, serde_json::Value> {
    let locale = live_locale(&locale);

    #[cfg(target_os = "macos")]
    {
        let picked = tauri::async_runtime::spawn_blocking(move || {
            rfd::FileDialog::new()
                .set_title(tr(locale, "panel.import_accounts"))
                .add_filter(tr(locale, "filter.accounts_backup"), &["bmail"])
                .pick_file()
        })
        .await
        .map_err(|error| {
            shell_error(
                "shell.backup_panel_failed",
                serde_json::json!({ "detail": error.to_string() }),
            )
        })?;

        let Some(path) = picked else {
            return Ok(None);
        };
        let metadata = std::fs::metadata(&path).map_err(|error| {
            shell_error(
                "shell.backup_read_failed",
                serde_json::json!({ "detail": error.to_string() }),
            )
        })?;
        if !metadata.is_file() {
            return Err(shell_error("shell.backup_not_bmail", serde_json::json!({})));
        }
        if metadata.len() > MAX_ACCOUNTS_FILE_BYTES as u64 {
            return Err(shell_error(
                "shell.backup_too_large",
                serde_json::json!({ "max": megabytes_text(MAX_ACCOUNTS_FILE_MB) }),
            ));
        }
        let bytes = std::fs::read(&path).map_err(|error| {
            shell_error(
                "shell.backup_read_failed",
                serde_json::json!({ "detail": error.to_string() }),
            )
        })?;
        if bytes.len() > MAX_ACCOUNTS_FILE_BYTES {
            return Err(shell_error(
                "shell.backup_too_large",
                serde_json::json!({ "max": megabytes_text(MAX_ACCOUNTS_FILE_MB) }),
            ));
        }
        let content = String::from_utf8(bytes)
            .map_err(|_| shell_error("shell.backup_not_utf8", serde_json::json!({})))?;
        let name = path
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| tr(locale, "file.accounts_backup").to_string());
        return Ok(Some(PickedAccountsFile {
            name,
            size: metadata.len(),
            content,
        }));
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = locale;
        Err(shell_error(
            "shell.panel_unsupported",
            serde_json::json!({}),
        ))
    }
}

/// Native state of the shell window.
///
/// `in_use` is the value the web layer and the idle reclaimer act on: the
/// window is open and on screen, the app is frontmost, and none of the window
/// is occluded. An app that was left open behind another window is visible
/// but not in use, which is what lets a long-running background session
/// release WebKit's memory.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct WindowUseState {
    visible: bool,
    minimized: bool,
    active: bool,
    occluded: bool,
}

impl WindowUseState {
    fn in_use(&self) -> bool {
        self.visible && !self.minimized && self.active && !self.occluded
    }
}

/// Reads the window state from AppKit on macOS. The Objective-C shim hops to
/// the main thread when called from the idle monitor; if no native window is
/// available yet, fall back to the window's focus/minimize state.
#[cfg(target_os = "macos")]
fn window_use_state(window: &tauri::WebviewWindow) -> WindowUseState {
    match window.ns_window() {
        Ok(pointer) => {
            // SAFETY: Tauri hands us the live NSWindow pointer, and the shim
            // reads it on the main thread while the window is alive.
            let flags = unsafe { bunmail_window_flags(pointer) };
            WindowUseState {
                visible: flags & 1 != 0,
                minimized: flags & 2 != 0,
                active: flags & 4 != 0,
                occluded: flags & 8 != 0,
            }
        }
        Err(_) => WindowUseState {
            visible: window.is_visible().unwrap_or(false),
            minimized: window.is_minimized().unwrap_or(false),
            active: window.is_focused().unwrap_or(false),
            occluded: false,
        },
    }
}

#[cfg(not(target_os = "macos"))]
fn window_use_state(window: &tauri::WebviewWindow) -> WindowUseState {
    WindowUseState {
        visible: window.is_visible().unwrap_or(false),
        minimized: window.is_minimized().unwrap_or(false),
        active: window.is_focused().unwrap_or(false),
        occluded: false,
    }
}

/// Whether the shell window is currently in use. The web layer uses this
/// instead of relying on `document.hidden` alone: it is the native truth the
/// idle reclaimer compares against.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ShellVisibility {
    visible: bool,
    minimized: bool,
    active: bool,
    occluded: bool,
    in_use: bool,
}

#[tauri::command]
fn shell_visibility(app: tauri::AppHandle) -> ShellVisibility {
    match app.get_webview_window("main") {
        Some(window) => {
            let state = window_use_state(&window);
            ShellVisibility {
                visible: state.visible,
                minimized: state.minimized,
                active: state.active,
                occluded: state.occluded,
                in_use: state.in_use(),
            }
        }
        None => ShellVisibility {
            visible: false,
            minimized: false,
            active: false,
            occluded: true,
            in_use: false,
        },
    }
}

/// Marks the page as holding state a reload must not throw away (an open
/// composer, a modal with typed input, a send in flight).
#[tauri::command]
fn set_reload_guard(state: tauri::State<'_, ShellMemoryState>, busy: bool) {
    state.reload_guard.store(busy, Ordering::Relaxed);
}

/// How long the window may stay out of use before the webview is reloaded.
/// `BUN_MAIL_IDLE_RELOAD_MS=0` disables the reclaimer; the value only exists
/// so the desktop shell can be exercised with a short delay.
fn idle_reload_after() -> Duration {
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

/// Watches the window and reloads the webview once per background period.
/// The app can be hidden, minimized, occluded or simply behind another app;
/// all four count as not in use. The app-state report reaches the Bun sidecar
/// separately; this thread only handles the renderer, because WebKit suspends
/// the timers of a background page, so JavaScript cannot schedule the reload.
fn spawn_idle_reclaimer(app: tauri::AppHandle) {
    let reload_after = idle_reload_after();
    if reload_after.is_zero() {
        return;
    }
    let check_every = idle_check_every();
    let spawned = std::thread::Builder::new()
        .name("bunmail-idle".to_string())
        .spawn(move || {
            let mut inactive_since: Option<Instant> = None;
            let mut reclaimed = false;
            loop {
                std::thread::sleep(check_every);
                let Some(window) = app.get_webview_window("main") else {
                    continue;
                };
                if window_use_state(&window).in_use() {
                    inactive_since = None;
                    reclaimed = false;
                    continue;
                }
                let since = *inactive_since.get_or_insert_with(Instant::now);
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
                            "[idle] reloaded the background webview after {}s to release memory",
                            since.elapsed().as_secs()
                        );
                    }
                    Err(error) => {
                        // Retried on the next tick; a transient failure must not
                        // leave a background renderer holding the session forever.
                        eprintln!("[idle] could not reload the background webview: {error}");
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

/// Program the detached relaunch helper runs. It waits for this process to
/// exit, then opens the bundle as an ordinary launch.
///
/// `$1` is the pid to wait for, `$2` the bundle to open, and `$3` the
/// executable name used to confirm that the new instance came up. `open` is
/// retried a few times because LaunchServices can still consider the app
/// running for a moment after its process is gone; `-n` is only the last
/// resort, so a relaunch never leaves the user without the app.
const RELAUNCH_SCRIPT: &str = r#"
i=0
while kill -0 "$1" 2>/dev/null && [ "$i" -lt 150 ]; do
    sleep 0.1
    i=$((i + 1))
done
sleep 0.5
n=0
while [ "$n" -lt 3 ]; do
    /usr/bin/open "$2"
    sleep 1.5
    if pgrep -x "$3" >/dev/null 2>&1; then
        exit 0
    fi
    n=$((n + 1))
done
/usr/bin/open -n "$2"
"#;

/// Starts a detached helper that reopens `bundle` once this process is gone.
/// The caller exits right after; the helper is not tied to this process.
///
/// Launching with `open -n` while the old instance is still registered forces
/// a second application instance, and macOS gives that instance its own Dock
/// tile next to the pinned one. Waiting for the exit and opening the bundle
/// without `-n` makes LaunchServices treat it as the app's normal launch, so
/// the Dock keeps a single tile.
fn spawn_relaunch_helper(bundle: &Path) -> std::io::Result<()> {
    let executable = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.file_name().map(|name| name.to_os_string()))
        .unwrap_or_else(|| "bun-mail".into());

    Command::new("/bin/sh")
        .arg("-c")
        .arg(RELAUNCH_SCRIPT)
        .arg("bun-mail-relaunch")
        .arg(std::process::id().to_string())
        .arg(bundle)
        .arg(executable)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    Ok(())
}

/// Quits the current build and launches the freshly installed bundle. The
/// sidecar is stopped first so the new instance can bind its port.
#[tauri::command]
fn restart_to_update(app: tauri::AppHandle) -> Result<(), serde_json::Value> {
    let bundle = app_bundle_path()
        .ok_or_else(|| shell_error("shell.restart_not_bundle", serde_json::json!({})))?;

    stop_sidecar(&app);

    spawn_relaunch_helper(&bundle).map_err(|error| {
        shell_error(
            "shell.restart_failed",
            serde_json::json!({ "detail": error.to_string() }),
        )
    })?;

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
/// LaunchServices once this process is gone, which also brings the new window
/// to the front.
fn restart_app(app: &tauri::AppHandle) {
    stop_sidecar(app);

    // `tauri dev` runs from a plain binary instead of an .app bundle.
    let Some(bundle) = app_bundle_path() else {
        app.restart();
    };

    if let Err(error) = spawn_relaunch_helper(&bundle) {
        eprintln!("failed to relaunch Bun Mail: {error}");
        app.restart();
    }

    app.exit(0);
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
            if window.label() != "main" {
                return;
            }
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    // macOS convention: the red button closes the window, the
                    // app (and its mail sync sidecar) keeps running. Cmd+Q or
                    // the app menu still quits for real.
                    api.prevent_close();
                    let _ = window.hide();
                    if let Some(webview) = window.app_handle().get_webview_window("main") {
                        save_window_size(&webview);
                    }
                }
                WindowEvent::Resized(_) => {
                    if let Some(webview) = window.app_handle().get_webview_window("main") {
                        save_window_size_throttled(&webview);
                    }
                }
                _ => {}
            }
        })
        .setup(|app| {
            // The menu bar keeps this language until the app restarts; the
            // file panels follow whatever the web layer reports later.
            let locale = startup_locale();
            app.manage(ShellLocale(Mutex::new(locale.to_string())));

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

            install_app_menu(app.handle(), locale)?;

            app.manage(ShellMemoryState::default());
            app.manage(EmlTarget(Mutex::new(None)));
            if let Some(window) = app.get_webview_window("main") {
                restore_window_size(&window);
            }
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
            save_eml_file,
            pick_eml_folder,
            write_eml_file,
            restart_to_update,
            set_app_theme,
            set_app_locale,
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
                if let Some(window) = app_handle.get_webview_window("main") {
                    save_window_size(&window);
                }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn eml_names_drop_what_macos_rejects() {
        assert_eq!(safe_eml_name("2026-12-13 1031 hello.eml"), "2026-12-13 1031 hello.eml");
        // A slash would turn the name into a path; a colon is a Finder separator.
        assert_eq!(safe_eml_name("Re: a/b"), "Re a b.eml");
        assert_eq!(safe_eml_name("  ...  "), "mail.eml");
        assert_eq!(safe_eml_name("no extension"), "no extension.eml");
        // Control characters never reach the file system.
        assert_eq!(safe_eml_name("a\u{0}b"), "a b.eml");
    }

    #[test]
    fn eml_names_never_overwrite_an_existing_file() {
        let dir = std::env::temp_dir().join(format!("bunmail-eml-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let first = unique_eml_path(&dir, "code.eml");
        std::fs::write(&first, b"x").unwrap();
        let second = unique_eml_path(&dir, "code.eml");
        assert_eq!(second.file_name().unwrap().to_string_lossy(), "code (2).eml");
        std::fs::write(&second, b"x").unwrap();
        let third = unique_eml_path(&dir, "code.eml");
        assert_eq!(third.file_name().unwrap().to_string_lossy(), "code (3).eml");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn resolve_locale_matches_the_shared_rule() {
        assert_eq!(resolve_locale::<&str>(&[]), LOCALE_ZH);
        assert_eq!(resolve_locale(&["", "  "]), LOCALE_ZH);
        assert_eq!(resolve_locale(&["zh-Hans-CN", "en-US"]), LOCALE_ZH);
        assert_eq!(resolve_locale(&["en-US", "zh-CN"]), LOCALE_EN);
        assert_eq!(resolve_locale(&["ja-JP", "zh-CN"]), LOCALE_ZH);
        assert_eq!(resolve_locale(&["ja-JP", "fr-FR"]), LOCALE_EN);
    }

    /// The shim's `\n`-joined list is split into the same tags the web layer
    /// feeds to `resolveLocale()`, so both pick the same language.
    #[test]
    fn the_whole_preferred_list_decides_the_language() {
        assert_eq!(
            preferred_language_tags("ja\nzh-Hans-CN"),
            ["ja", "zh-Hans-CN"]
        );
        assert_eq!(
            resolve_locale(&preferred_language_tags("ja\nzh-Hans-CN")),
            LOCALE_ZH
        );
        assert_eq!(
            resolve_locale(&preferred_language_tags("en-US\nzh-Hans-CN")),
            LOCALE_EN
        );
        assert_eq!(
            resolve_locale(&preferred_language_tags("ja-JP\nfr-FR")),
            LOCALE_EN
        );
        assert_eq!(
            resolve_locale(&preferred_language_tags("")),
            LOCALE_ZH
        );
        assert_eq!(
            resolve_locale(&preferred_language_tags("\n\n")),
            LOCALE_ZH
        );
    }

    #[test]
    fn every_shell_string_has_both_languages() {
        for (key, zh, en) in SHELL_TEXT {
            assert!(!zh.is_empty() && !en.is_empty(), "{key}");
            assert_eq!(tr(LOCALE_ZH, key), *zh);
            assert_eq!(tr(LOCALE_EN, key), *en);
        }
    }

    #[test]
    fn only_the_two_shipped_locales_are_accepted() {
        assert_eq!(supported_locale("zh-CN"), Some(LOCALE_ZH));
        assert_eq!(supported_locale("en"), Some(LOCALE_EN));
        assert_eq!(supported_locale("en-US"), None);
        assert_eq!(supported_locale(""), None);
    }

    #[test]
    fn window_sizes_outside_the_minimums_are_refused() {
        assert_eq!(sanitize_window_size(1280.4, 924.6), Some((1280.0, 925.0)));
        assert_eq!(sanitize_window_size(960.0, 620.0), Some((960.0, 620.0)));
        assert_eq!(sanitize_window_size(959.0, 900.0), None);
        assert_eq!(sanitize_window_size(1280.0, 619.0), None);
        assert_eq!(sanitize_window_size(f64::NAN, 900.0), None);
        assert_eq!(sanitize_window_size(1280.0, f64::INFINITY), None);
    }

    #[test]
    fn a_stored_window_size_is_read_back_or_ignored() {
        let dir = std::env::temp_dir().join(format!("bunmail-window-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("window.json");

        // Nothing stored yet: the configured default stands.
        assert_eq!(read_window_size_file(&file), None);

        std::fs::write(&file, "{\"width\":1440,\"height\":960}").unwrap();
        assert_eq!(read_window_size_file(&file), Some((1440.0, 960.0)));

        // A window dragged smaller than the app's minimum is not restored.
        std::fs::write(&file, "{\"width\":400,\"height\":300}").unwrap();
        assert_eq!(read_window_size_file(&file), None);

        std::fs::write(&file, "not json").unwrap();
        assert_eq!(read_window_size_file(&file), None);

        let _ = std::fs::remove_file(&file);
        let _ = std::fs::remove_dir(&dir);
    }

    #[test]
    fn a_written_window_size_reads_back_unchanged() {
        let dir = std::env::temp_dir().join(format!("bunmail-window-w-{}", std::process::id()));
        let file = dir.join("nested/window.json");
        write_window_size_file(&file, 1312.0, 845.0);
        assert_eq!(read_window_size_file(&file), Some((1312.0, 845.0)));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_window_open_behind_another_app_is_not_in_use() {
        // The common case: the window is still on screen behind another app,
        // so the old `is_visible && !is_minimized` check kept it "visible"
        // forever and the idle reclaimer never ran.
        let background = WindowUseState {
            visible: true,
            minimized: false,
            active: false,
            occluded: false,
        };
        assert!(!background.in_use());
    }

    #[test]
    fn a_window_is_in_use_only_when_foreground_visible_and_not_occluded() {
        let in_use = WindowUseState {
            visible: true,
            minimized: false,
            active: true,
            occluded: false,
        };
        assert!(in_use.in_use());

        for state in [
            WindowUseState { visible: false, ..in_use },
            WindowUseState { minimized: true, ..in_use },
            WindowUseState { active: false, ..in_use },
            WindowUseState { occluded: true, ..in_use },
        ] {
            assert!(!state.in_use(), "{state:?}");
        }
    }

    /// The sidecar's `locale.json` (see `src/i18n.ts`) decides the menu's
    /// language; anything else in its place falls back to the system.
    #[test]
    fn persisted_locale_reads_the_sidecars_file() {
        let dir = std::env::temp_dir().join(format!("bunmail-locale-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::env::set_var("BUN_MAIL_DATA_DIR", &dir);
        let file = dir.join("locale.json");

        std::fs::write(&file, "{\"locale\":\"en\"}\n").unwrap();
        assert_eq!(persisted_locale(), Some(LOCALE_EN));
        std::fs::write(&file, "{\"locale\":\"zh-CN\"}\n").unwrap();
        assert_eq!(persisted_locale(), Some(LOCALE_ZH));
        std::fs::write(&file, "{\"locale\":\"fr\"}").unwrap();
        assert_eq!(persisted_locale(), None);
        std::fs::write(&file, "{\"locale\":7}").unwrap();
        assert_eq!(persisted_locale(), None);
        std::fs::write(&file, "not json").unwrap();
        assert_eq!(persisted_locale(), None);
        std::fs::remove_file(&file).unwrap();
        assert_eq!(persisted_locale(), None);

        std::env::remove_var("BUN_MAIL_DATA_DIR");
        let _ = std::fs::remove_dir(&dir);
    }
}
