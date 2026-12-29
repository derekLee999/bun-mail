#import <AppKit/AppKit.h>
#import <dispatch/dispatch.h>

// Returns the window's current activity as a bitmask:
//   bit 0: the window is ordered in (isVisible)
//   bit 1: the window is miniaturized
//   bit 2: the application is active (frontmost)
//   bit 3: the window is occluded (none of it is on screen)
//
// A window that is merely open is not "in use": it can sit behind another
// application for days while its WebView keeps every decoded image and layer
// alive. The shell combines these flags with the existing minimize/close
// rules before handing a background webview to the idle reclaimer.
//
// AppKit window and application state is only safe to read on the main
// thread. The Rust shell calls this both from Tauri's command executor and
// from the idle monitor thread, so hop to the main queue when necessary.
int bunmail_window_flags(void *ns_window) {
    if (ns_window == NULL) {
        return 0;
    }
    __block int flags = 0;
    void (^read)(void) = ^{
        NSWindow *window = (__bridge NSWindow *)ns_window;
        NSApplication *application = [NSApplication sharedApplication];
        if (window.isVisible) {
            flags |= 1;
        }
        if (window.isMiniaturized) {
            flags |= 2;
        }
        if (application.isActive) {
            flags |= 4;
        }
        if ((window.occlusionState & NSWindowOcclusionStateVisible) == 0) {
            flags |= 8;
        }
    };
    if ([NSThread isMainThread]) {
        read();
    } else {
        dispatch_sync(dispatch_get_main_queue(), read);
    }
    return flags;
}
