use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::{Manager, RunEvent};

struct Sidecar(Mutex<Option<Child>>);

fn spawn_server() -> std::io::Result<Child> {
    // Debug builds always run the TypeScript entrypoint so `tauri dev` picks
    // up server changes. Release builds use the bundled sidecar.
    #[cfg(debug_assertions)]
    {
        let manifest_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let root = manifest_dir.parent().ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::NotFound, "project root not found")
        })?;
        Command::new("bun")
            .arg("run")
            .arg("src/main.ts")
            .current_dir(root)
            .env("BUN_MAIL_PORT", "43117")
            .stdout(Stdio::inherit())
            .stderr(Stdio::inherit())
            .spawn()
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
        Command::new(sidecar)
            .env("BUN_MAIL_PORT", "43117")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
    }
}

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            match spawn_server() {
                Ok(child) => {
                    app.manage(Sidecar(Mutex::new(Some(child))));
                }
                Err(error) => {
                    eprintln!("failed to start Bun Mail server: {error}");
                    app.manage(Sidecar(Mutex::new(None)));
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            if matches!(event, RunEvent::Exit | RunEvent::ExitRequested { .. }) {
                if let Some(state) = app_handle.try_state::<Sidecar>() {
                    if let Ok(mut guard) = state.0.lock() {
                        if let Some(mut child) = guard.take() {
                            let _ = child.kill();
                            let _ = child.wait();
                        }
                    }
                }
            }
        });
}