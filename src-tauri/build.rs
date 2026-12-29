fn main() {
    // New-mail banners go through UNUserNotificationCenter, which this project
    // has no Rust binding for, so a small Objective-C shim is compiled in.
    #[cfg(target_os = "macos")]
    {
        cc::Build::new()
            .file("src/notifications.m")
            .file("src/window_state.m")
            .flag("-fobjc-arc")
            .compile("bunmail_notifications");
        println!("cargo:rustc-link-lib=objc");
        println!("cargo:rustc-link-lib=framework=Foundation");
        println!("cargo:rustc-link-lib=framework=AppKit");
        println!("cargo:rustc-link-lib=framework=UserNotifications");
    }
    tauri_build::build()
}
