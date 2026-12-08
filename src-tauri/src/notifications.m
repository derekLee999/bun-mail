#import <Foundation/Foundation.h>
#import <AppKit/AppKit.h>
#import <UserNotifications/UserNotifications.h>
#import <string.h>

// New-mail banners go through UNUserNotificationCenter. The center only exists
// for a bundled, signed app, so the Rust side never calls into this file when
// it runs as a plain `tauri dev` binary.

// "Ping" is the system sound macOS Mail uses for new mail. It ships with
// every macOS, so nothing has to be bundled or licensed.
static NSString *const BunMailSoundName = @"Ping";

@interface BunMailNotificationDelegate : NSObject <UNUserNotificationCenterDelegate>
@end

@implementation BunMailNotificationDelegate

// Without this, macOS drops the banner while Bun Mail is the frontmost app.
// The sound option is what lets a notification's own sound play in the
// foreground; it does nothing for a banner that carries none.
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
        withCompletionHandler:(void (^)(UNNotificationPresentationOptions))completionHandler {
    (void)center;
    (void)notification;
    completionHandler(UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionList |
                      UNNotificationPresentationOptionSound);
}

@end

static BunMailNotificationDelegate *bunmail_delegate = nil;

static UNUserNotificationCenter *bunmail_center(void) {
    UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
    if (bunmail_delegate == nil) {
        bunmail_delegate = [[BunMailNotificationDelegate alloc] init];
        center.delegate = bunmail_delegate;
    }
    return center;
}

// Shows the system prompt once; later calls return the remembered decision.
// The badge option is what lets the Dock draw the unread count.
void bunmail_notifications_request_authorization(void) {
    UNAuthorizationOptions options =
        UNAuthorizationOptionAlert | UNAuthorizationOptionSound | UNAuthorizationOptionBadge;
    [bunmail_center() requestAuthorizationWithOptions:options
                                    completionHandler:^(BOOL granted, NSError *error) {
        (void)granted;
        (void)error;
    }];
}

// One banner, with or without its sound. macOS plays a notification's sound
// together with the banner, so the two cannot drift apart the way they do
// when the sound comes from a separate player process.
void bunmail_notifications_show(const char *title, const char *body, bool sound) {
    if (title == NULL || body == NULL) {
        return;
    }
    @autoreleasepool {
        UNMutableNotificationContent *content = [[UNMutableNotificationContent alloc] init];
        content.title = [NSString stringWithUTF8String:title];
        content.body = [NSString stringWithUTF8String:body];
        if (sound) {
            content.sound = [UNNotificationSound soundNamed:BunMailSoundName];
        }
        UNNotificationRequest *request =
            [UNNotificationRequest requestWithIdentifier:[[NSUUID UUID] UUIDString]
                                                  content:content
                                                  trigger:nil];
        [bunmail_center() addNotificationRequest:request withCompletionHandler:nil];
    }
}

// The sound on its own, for when the user wants sound but no banner: the
// notification center only plays a sound as part of a notification it
// delivers. Playing in-process skips the start-up delay of a helper process.
// The play is started on the main queue, like the Dock badge below, so it
// never depends on which thread read the sidecar's line.
void bunmail_notifications_play_sound(void) {
    dispatch_async(dispatch_get_main_queue(), ^{
        [[NSSound soundNamed:BunMailSoundName] play];
    });
}

// The Dock icon's unread count. An empty label clears the badge. The dock
// tile belongs to the main thread, so the assignment is hopped over to it.
// macOS only draws the badge while the app is authorised for notifications.
void bunmail_set_dock_badge(const char *label) {
    if (label == NULL) {
        return;
    }
    NSString *text = [NSString stringWithUTF8String:label];
    dispatch_async(dispatch_get_main_queue(), ^{
        NSApp.dockTile.badgeLabel = text.length > 0 ? text : nil;
    });
}

// 0 = not determined, 1 = denied, 2 = authorized, 3 = provisional, -1 = no
// answer within 1.5 s. Blocks the calling thread, so call it off the main one.
int bunmail_notifications_authorization_status(void) {
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    __block UNAuthorizationStatus status = UNAuthorizationStatusNotDetermined;
    [bunmail_center() getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
        status = settings.authorizationStatus;
        dispatch_semaphore_signal(done);
    }];
    dispatch_time_t deadline = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1500 * NSEC_PER_MSEC));
    if (dispatch_semaphore_wait(done, deadline) != 0) {
        return -1;
    }
    switch (status) {
        case UNAuthorizationStatusNotDetermined:
            return 0;
        case UNAuthorizationStatusDenied:
            return 1;
        case UNAuthorizationStatusAuthorized:
            return 2;
        case UNAuthorizationStatusProvisional:
            return 3;
        default:
            return -1;
    }
}

// 1 = macOS draws the Dock badge for this app, 0 = it does not ("Badge
// application icon" is off), -1 = no answer within 1.5 s. Blocks the calling
// thread, so call it off the main one.
int bunmail_notifications_badge_enabled(void) {
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    __block UNNotificationSetting setting = UNNotificationSettingNotSupported;
    [bunmail_center() getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
        setting = settings.badgeSetting;
        dispatch_semaphore_signal(done);
    }];
    dispatch_time_t deadline = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1500 * NSEC_PER_MSEC));
    if (dispatch_semaphore_wait(done, deadline) != 0) {
        return -1;
    }
    switch (setting) {
        case UNNotificationSettingEnabled:
            return 1;
        case UNNotificationSettingDisabled:
            return 0;
        default:
            return -1;
    }
}

// Every entry of the user's preferred-language list (e.g. "zh-Hans-CN",
// "en-US"), in order and joined by "\n". The Rust shell reads the list at
// launch to choose the menu bar's language when none has been persisted yet,
// so it resolves from the same list the web layer sees. The returned string
// is a copy the caller releases with free(): "" when macOS reports no
// preference, NULL only when the copy could not be allocated.
char *bunmail_preferred_language(void) {
    @autoreleasepool {
        NSString *joined = [[NSLocale preferredLanguages] componentsJoinedByString:@"\n"];
        const char *utf8 = joined.UTF8String;
        return strdup(utf8 != NULL ? utf8 : "");
    }
}
