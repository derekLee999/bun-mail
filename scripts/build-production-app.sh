#!/bin/zsh
#
# Bun Mail 生产构建脚本
#
# 流程：前端 + Bun sidecar 编译（由 Tauri 的 beforeBuildCommand 完成）
#       → Tauri 打包 .app → Developer ID 签名（硬化运行时 + sidecar JIT 权限）
#       → Apple 公证（notarytool 提交/轮询）+ 装订票据 → 分发用 .zip / .dmg
#
# 用法：
#   scripts/build-production-app.sh                      完整构建（签名 + 公证 + zip + dmg）
#   scripts/build-production-app.sh --skip-notarization  只签名不公证（本地验证 / 协议未就绪时用）
#   scripts/build-production-app.sh --ad-hoc             ad-hoc 签名（不需要开发者证书）
#
# 常用环境变量：
#   BUNMAIL_CODESIGN_IDENTITY      指定签名身份（证书全名、SHA-1 指纹，或 "-" 表示 ad-hoc）
#   BUNMAIL_SKIP_NOTARIZATION=1    等价于 --skip-notarization
#   BUNMAIL_BUILD_NUMBER=<n>       指定本次 CFBundleVersion（默认读 BUILD_NUMBER 文件再 +1）
#   NOTARY_KEYCHAIN_PROFILE        公证凭据的钥匙串 profile（默认 DerekNotary）
#   BUNMAIL_NOTARY_KEYCHAIN        追加给 notarytool 的 --keychain
#   BUNMAIL_NOTARY_TIMEOUT         公证等待超时（默认 30m，支持 90s / 5m / 2h）
#   BUNMAIL_NOTARY_POLL_INTERVAL_SECONDS  公证状态轮询间隔（默认 15）
#   BUNMAIL_SKIP_NOTARY_PRECHECK=1 跳过公证凭据预检（网络异常时应急用）
#   BUNMAIL_DEVELOPER_DIR          Xcode developer directory
#   BUNMAIL_BUN                    bun 可执行文件路径
#   BUNMAIL_APP_ENTITLEMENTS       自定义主程序 entitlements 文件
#   BUNMAIL_SIDECAR_ENTITLEMENTS   自定义 sidecar entitlements 文件
#
# 产物：
#   dist/release/Bun Mail.app
#   dist/release/Bun Mail.zip
#   dist/release/Bun Mail.dmg
#
# 首次使用公证前，需要把 App 专用密码存进钥匙串（只需一次）：
#   xcrun notarytool store-credentials "DerekNotary" \
#       --apple-id "<你的 Apple ID>" --team-id "<Team ID>" --password "<App 专用密码>"

set -euo pipefail

# zsh 在函数内部会把 $0 改成函数名，这里先记住脚本自身的路径。
SCRIPT_PATH="${0:A}"
ROOT_DIR="$(cd "$(dirname "$SCRIPT_PATH")/.." && pwd)"
TAURI_DIR="$ROOT_DIR/src-tauri"
TAURI_CONF="$TAURI_DIR/tauri.conf.json"
WORK_DIR="$ROOT_DIR/.build"
ENTITLEMENTS_DIR="$WORK_DIR/entitlements"
CONFIG_OVERRIDE_PATH="$WORK_DIR/tauri.build.conf.json"
OUT_DIR="$ROOT_DIR/dist/release"
BUILD_NUMBER_FILE="$ROOT_DIR/BUILD_NUMBER"
DMG_STAGING_DIR="$WORK_DIR/dmg-staging"

PRODUCT_NAME=""
VERSION=""
BUNDLE_ID=""
BUILD_NUMBER=""
APP_PATH=""
ZIP_PATH=""
DMG_PATH=""
DMG_RW_PATH=""
DMG_MOUNT_POINT=""
NOTARY_ZIP_PATH=""
LATEST_JSON_PATH=""
APP_ENTITLEMENTS_PATH=""
SIDECAR_ENTITLEMENTS_PATH=""

SIGN_IDENTITY=""
SIGN_IDENTITY_LABEL=""
SIGN_TEAM_ID=""
SKIP_NOTARIZATION="${BUNMAIL_SKIP_NOTARIZATION:-0}"
NOTARY_PROFILE_LABEL=""
NOTARYTOOL_BIN=""
STAPLER_BIN=""
BUN_BIN=""
NODE_BIN=""
TAURI_CLI=""
typeset -ga NOTARY_AUTH_ARGS
NOTARY_AUTH_ARGS=()

# ---------------------------------------------------------------- 输出辅助

step() { printf '\n==> %s\n' "$*"; }
info() { printf '    %s\n' "$*"; }
warn() { printf '警告: %s\n' "$*" >&2; }
die() { printf '错误: %s\n' "$*" >&2; exit 1; }

usage() {
    /usr/bin/sed -n '2,30p' "$SCRIPT_PATH" | /usr/bin/sed -e 's/^# \{0,1\}//'
}

# ---------------------------------------------------------------- 参数解析

while (( $# > 0 )); do
    case "$1" in
        --skip-notarization)
            SKIP_NOTARIZATION=1
            ;;
        --ad-hoc)
            SKIP_NOTARIZATION=1
            CODESIGN_AD_HOC=1
            ;;
        --help|-h)
            usage
            exit 0
            ;;
        *)
            die "未知参数: $1（用 --help 查看用法）"
            ;;
    esac
    shift
done

CODESIGN_AD_HOC="${CODESIGN_AD_HOC:-0}"

# macOS 27 起 hdiutil 被标记为废弃，每条命令都会往 stderr 打一行弃用提示。
# 这里保留 stdout（挂载信息还要解析），只过滤掉这类噪音。
run_hdiutil() {
    local err_file
    local exit_code=0
    err_file="$(/usr/bin/mktemp "${TMPDIR:-/tmp}/bunmail-hdiutil.XXXXXX")"
    /usr/bin/hdiutil "$@" 2>"$err_file" || exit_code=$?
    if (( exit_code != 0 )); then
        /bin/cat "$err_file" >&2
        /bin/rm -f "$err_file"
        return "$exit_code"
    fi
    /usr/bin/grep -v "deprecated" "$err_file" >&2 || true
    /bin/rm -f "$err_file"
    return 0
}

cleanup_dmg_mount() {
    if [[ -n "${DMG_MOUNT_POINT:-}" && -d "$DMG_MOUNT_POINT" ]]; then
        run_hdiutil detach "$DMG_MOUNT_POINT" >/dev/null 2>&1 || true
    fi
}
trap cleanup_dmg_mount EXIT

# ---------------------------------------------------------------- 前置解析

read_tauri_config() {
    local key="$1"
    /usr/bin/plutil -extract "$key" raw -o - "$TAURI_CONF"
}

resolve_bun() {
    local candidate
    for candidate in "${BUNMAIL_BUN:-}" "$(/usr/bin/which bun 2>/dev/null || true)" \
        "$HOME/.bun/bin/bun" /opt/homebrew/bin/bun /usr/local/bin/bun; do
        if [[ -n "$candidate" && -x "$candidate" ]]; then
            printf '%s\n' "$candidate"
            return 0
        fi
    done
    die "找不到 bun，请安装 Bun 1.4+ 或设置 BUNMAIL_BUN"
}

resolve_node() {
    local node_bin
    node_bin="$(/usr/bin/which node 2>/dev/null || true)"
    if [[ -z "$node_bin" ]]; then
        die "找不到 node（Tauri CLI 需要 Node.js 运行），请安装 Node.js"
    fi
    printf '%s\n' "$node_bin"
}

resolve_tauri_cli() {
    TAURI_CLI="$ROOT_DIR/node_modules/.bin/tauri"
    if [[ ! -x "$TAURI_CLI" ]]; then
        info "node_modules 里没有 Tauri CLI，先安装依赖…"
        ( cd "$ROOT_DIR" && "$BUN_BIN" install )
    fi
    [[ -x "$TAURI_CLI" ]] || die "Tauri CLI 不可用: $TAURI_CLI"
    info "Tauri CLI: $("$NODE_BIN" "$ROOT_DIR/node_modules/@tauri-apps/cli/tauri.js" --version 2>/dev/null || printf '%s' 'unknown')"
}

resolve_developer_dir() {
    if [[ -n "${BUNMAIL_DEVELOPER_DIR:-}" ]]; then
        if [[ -d "$BUNMAIL_DEVELOPER_DIR" ]]; then
            printf '%s\n' "$BUNMAIL_DEVELOPER_DIR"
            return 0
        fi
        return 1
    fi
    if [[ -d "/Applications/Xcode.app/Contents/Developer" ]]; then
        printf '%s\n' "/Applications/Xcode.app/Contents/Developer"
        return 0
    fi
    local selected
    selected="$(/usr/bin/xcode-select -p 2>/dev/null || true)"
    if [[ -n "$selected" && -d "$selected" ]]; then
        printf '%s\n' "$selected"
        return 0
    fi
    return 1
}

# notarytool / stapler 都在 Xcode 工具链里，优先交给 xcrun 解析。
resolve_developer_tool() {
    local tool_name="$1"
    local resolved
    resolved="$(/usr/bin/xcrun -f "$tool_name" 2>/dev/null || true)"
    if [[ -n "$resolved" && -x "$resolved" ]]; then
        printf '%s\n' "$resolved"
        return 0
    fi
    local developer_dir
    developer_dir="$(resolve_developer_dir || true)"
    if [[ -n "$developer_dir" && -x "$developer_dir/usr/bin/$tool_name" ]]; then
        printf '%s\n' "$developer_dir/usr/bin/$tool_name"
        return 0
    fi
    die "找不到 $tool_name，请安装 Xcode（或 Command Line Tools）并设置 BUNMAIL_DEVELOPER_DIR"
}

# 与参考脚本一致：签名身份用 SHA-1 指纹传给 codesign，避免同名证书
# 分布在多个钥匙串时出现 "ambiguous" 报错。
resolve_signing_identity() {
    if (( CODESIGN_AD_HOC )); then
        SIGN_IDENTITY="-"
        SIGN_IDENTITY_LABEL="ad-hoc"
        return 0
    fi

    if [[ -n "${BUNMAIL_CODESIGN_IDENTITY:-}" ]]; then
        SIGN_IDENTITY="$BUNMAIL_CODESIGN_IDENTITY"
        if [[ "$SIGN_IDENTITY" == "-" ]]; then
            SIGN_IDENTITY_LABEL="ad-hoc"
        else
            SIGN_IDENTITY_LABEL="$BUNMAIL_CODESIGN_IDENTITY"
        fi
    else
        local detected
        detected="$(
            /usr/bin/security find-identity -v -p codesigning \
                | /usr/bin/sed -n 's/^ *[0-9][0-9]*) \([0-9A-F]\{40\}\) "\(Developer ID Application: [^"]*\)"$/\1|\2/p' \
                | /usr/bin/head -n 1
        )"
        if [[ -z "$detected" ]]; then
            die "钥匙串中没有 Developer ID Application 签名身份。请安装开发者证书，或用 --ad-hoc 做本地签名，或用 BUNMAIL_CODESIGN_IDENTITY 指定身份"
        fi
        SIGN_IDENTITY="${detected%%|*}"
        SIGN_IDENTITY_LABEL="${detected#*|}"
    fi

    if [[ "$SIGN_IDENTITY" != "-" ]]; then
        SIGN_TEAM_ID="$(printf '%s' "$SIGN_IDENTITY_LABEL" | /usr/bin/sed -n 's/.*(\([0-9A-Z]*\)).*/\1/p')"
    fi
}

resolve_notary_auth() {
    NOTARY_AUTH_ARGS=()
    NOTARY_PROFILE_LABEL="${NOTARY_KEYCHAIN_PROFILE:-DerekNotary}"
    [[ -n "$NOTARY_PROFILE_LABEL" ]] || die "NOTARY_KEYCHAIN_PROFILE 不能为空"
    NOTARY_AUTH_ARGS=(--keychain-profile "$NOTARY_PROFILE_LABEL")
    if [[ -n "${BUNMAIL_NOTARY_KEYCHAIN:-}" ]]; then
        NOTARY_AUTH_ARGS+=(--keychain "$BUNMAIL_NOTARY_KEYCHAIN")
    fi
}

hint_notarization_failure() {
    local log_file="$1"
    [[ -f "$log_file" ]] || return 0
    if /usr/bin/grep -q "A required agreement is missing or has expired" "$log_file" 2>/dev/null; then
        warn "Apple 开发者协议未签署或已过期，公证会被拒绝。请到 https://developer.apple.com/account/ 或"
        warn "App Store Connect 的「协议、税务和银行业务」页面签署最新协议，然后重新运行本脚本。"
        warn "只想先在本地打出已签名的包，可以加 --skip-notarization。"
    elif /usr/bin/grep -q "No Keychain password item found" "$log_file" 2>/dev/null; then
        warn "钥匙串里没有公证凭据 profile \"$NOTARY_PROFILE_LABEL\"。先运行："
        warn "  xcrun notarytool store-credentials \"$NOTARY_PROFILE_LABEL\" --apple-id <Apple ID> --team-id <Team ID> --password <App 专用密码>"
    elif /usr/bin/grep -q "HTTP status code: 401" "$log_file" 2>/dev/null; then
        warn "公证凭据被拒绝（401），请重新执行 notarytool store-credentials。"
    else
        warn "公证提交失败，完整日志：$log_file"
    fi
    return 0
}

# 构建前就把公证凭据问题暴露出来，避免白等一次完整构建。
check_notary_credentials() {
    if [[ "${BUNMAIL_SKIP_NOTARY_PRECHECK:-0}" == "1" ]]; then
        info "已按 BUNMAIL_SKIP_NOTARY_PRECHECK=1 跳过公证凭据预检"
        return 0
    fi

    local check_log
    check_log="$(/usr/bin/mktemp "${TMPDIR:-/tmp}/bunmail-notary-check.XXXXXX")"
    local -a check_args
    check_args=(history)
    if [[ -n "${BUNMAIL_NOTARY_KEYCHAIN:-}" ]]; then
        check_args+=(--keychain "$BUNMAIL_NOTARY_KEYCHAIN")
    fi
    check_args+=(--keychain-profile "$NOTARY_PROFILE_LABEL" --output-format json)

    if ! "$NOTARYTOOL_BIN" "${check_args[@]}" >"$check_log" 2>&1; then
        if /usr/bin/grep -q "A required agreement is missing or has expired" "$check_log" 2>/dev/null; then
            /bin/rm -f "$check_log"
            warn "Apple 开发者协议未签署或已过期，公证一定失败。"
            warn "请先到 https://developer.apple.com/account/ 签署协议；或加 --skip-notarization 只做本地签名打包。"
            die "公证前置检查未通过"
        fi
        if /usr/bin/grep -q "No Keychain password item found" "$check_log" 2>/dev/null; then
            /bin/rm -f "$check_log"
            warn "找不到公证凭据 profile \"$NOTARY_PROFILE_LABEL\"，先执行："
            warn "  xcrun notarytool store-credentials \"$NOTARY_PROFILE_LABEL\" --apple-id <Apple ID> --team-id <Team ID> --password <App 专用密码>"
            die "公证前置检查未通过"
        fi
        # 其余情况（网络抖动等）只警告，不阻塞构建
        warn "公证凭据预检失败（可能是网络问题），继续构建："
        /usr/bin/grep -v -E "NetworkStorageDB|Cache\.db|SQL cache" "$check_log" >&2 || true
        /bin/rm -f "$check_log"
        return 0
    fi
    /bin/rm -f "$check_log"
    info "公证凭据可用（profile: $NOTARY_PROFILE_LABEL）"
}

resolve_build_number() {
    local current=0
    local next

    if [[ -f "$BUILD_NUMBER_FILE" ]]; then
        current="$(/bin/cat "$BUILD_NUMBER_FILE" | /usr/bin/tr -d '[:space:]')"
        [[ "$current" =~ ^[0-9]+$ ]] || die "BUILD_NUMBER 文件内容不是数字: $BUILD_NUMBER_FILE"
    fi

    if [[ -n "${BUNMAIL_BUILD_NUMBER:-}" ]]; then
        next="${BUNMAIL_BUILD_NUMBER}"
        [[ "$next" =~ ^[0-9]+$ ]] || die "BUNMAIL_BUILD_NUMBER 必须是整数"
    else
        next="$(( current + 1 ))"
    fi

    printf '%s\n' "$next" > "$BUILD_NUMBER_FILE"
    printf '%s\n' "$next"
}

should_notarize() {
    if [[ "$SIGN_IDENTITY" == "-" ]]; then
        return 1
    fi
    if [[ "$SKIP_NOTARIZATION" == "1" ]]; then
        return 1
    fi
    return 0
}

# ---------------------------------------------------------------- 公证 / 装订

duration_to_seconds() {
    local duration="$1"
    local value="$duration"
    local multiplier=1

    case "$duration" in
        *s) value="${duration%s}" ;;
        *m) value="${duration%m}"; multiplier=60 ;;
        *h) value="${duration%h}"; multiplier=3600 ;;
    esac

    case "$value" in
        ''|*[!0-9]*)
            die "无效的公证超时时间: $duration"
            ;;
    esac

    printf '%s\n' "$(( value * multiplier ))"
}

notarize_archive() {
    local archive_path="$1"
    local archive_label="$2"
    local timeout="${BUNMAIL_NOTARY_TIMEOUT:-30m}"
    local poll_interval="${BUNMAIL_NOTARY_POLL_INTERVAL_SECONDS:-15}"
    local timeout_seconds
    local submit_plist
    local info_plist
    local submit_log
    local submission_id
    local notary_status
    local deadline

    timeout_seconds="$(duration_to_seconds "$timeout")"
    submit_plist="$(/usr/bin/mktemp "${TMPDIR:-/tmp}/bunmail-notary-submit.XXXXXX")"
    info_plist="$(/usr/bin/mktemp "${TMPDIR:-/tmp}/bunmail-notary-info.XXXXXX")"
    submit_log="$(/usr/bin/mktemp "${TMPDIR:-/tmp}/bunmail-notary-submit-log.XXXXXX")"

    info "提交 $archive_label 公证…"
    if ! "$NOTARYTOOL_BIN" submit \
        "$archive_path" \
        "${NOTARY_AUTH_ARGS[@]}" \
        --output-format plist >"$submit_plist" 2>"$submit_log"; then
        /usr/bin/grep -E "Error:|error:" "$submit_log" >&2 || /bin/cat "$submit_log" >&2
        hint_notarization_failure "$submit_log"
        /bin/rm -f "$submit_plist" "$info_plist" "$submit_log"
        return 1
    fi
    /bin/rm -f "$submit_log"

    submission_id="$(/usr/bin/plutil -extract id raw -o - "$submit_plist" 2>/dev/null || true)"
    if [[ -z "$submission_id" ]]; then
        warn "无法解析 $archive_label 的公证提交 ID"
        /bin/rm -f "$submit_plist" "$info_plist"
        return 1
    fi
    info "提交 ID: $submission_id"

    deadline="$(( SECONDS + timeout_seconds ))"
    while true; do
        if ! "$NOTARYTOOL_BIN" info \
            "$submission_id" \
            "${NOTARY_AUTH_ARGS[@]}" \
            --output-format plist >"$info_plist" 2>/dev/null; then
            if (( SECONDS >= deadline )); then
                warn "等待 $archive_label 公证结果超时（提交 ID: $submission_id）"
                /bin/rm -f "$submit_plist" "$info_plist"
                return 1
            fi
            info "获取 $archive_label 公证状态失败，${poll_interval}s 后重试…"
            sleep "$poll_interval"
            continue
        fi

        notary_status="$(/usr/bin/plutil -extract status raw -o - "$info_plist" 2>/dev/null || true)"
        case "$notary_status" in
            Accepted)
                info "$archive_label 公证状态: Accepted"
                /bin/rm -f "$submit_plist" "$info_plist"
                return 0
                ;;
            "In Progress")
                if (( SECONDS >= deadline )); then
                    warn "等待 $archive_label 公证结果超时（提交 ID: $submission_id）"
                    /bin/rm -f "$submit_plist" "$info_plist"
                    return 1
                fi
                info "$archive_label 公证状态: In Progress（提交 ID: $submission_id）"
                sleep "$poll_interval"
                ;;
            Invalid)
                warn "$archive_label 公证状态: Invalid（提交 ID: $submission_id）"
                "$NOTARYTOOL_BIN" log "$submission_id" "${NOTARY_AUTH_ARGS[@]}" >&2 || true
                /bin/rm -f "$submit_plist" "$info_plist"
                return 1
                ;;
            *)
                if (( SECONDS >= deadline )); then
                    warn "等待 $archive_label 公证结果超时（提交 ID: $submission_id）"
                    /bin/rm -f "$submit_plist" "$info_plist"
                    return 1
                fi
                info "$archive_label 公证状态: ${notary_status:-unknown}（提交 ID: $submission_id）"
                sleep "$poll_interval"
                ;;
        esac
    done
}

staple_path() {
    local target_path="$1"
    local target_label="$2"

    info "为 $target_label 装订公证票据…"
    "$STAPLER_BIN" staple "$target_path" >/dev/null
    "$STAPLER_BIN" validate "$target_path" >/dev/null
    info "$target_label 票据已装订"
}

# ---------------------------------------------------------------- 签名

is_macho() {
    /usr/bin/file -b "$1" 2>/dev/null | /usr/bin/grep -q "Mach-O"
}

# sign_item <路径> [entitlements 文件] [codesign identifier]
sign_item() {
    local target="$1"
    local entitlements="${2:-}"
    local identifier="${3:-}"
    local -a code_sign_args
    code_sign_args=(--force --sign "$SIGN_IDENTITY" --options runtime --timestamp)
    if [[ -n "$entitlements" ]]; then
        code_sign_args+=(--entitlements "$entitlements")
    fi
    if [[ -n "$identifier" ]]; then
        code_sign_args+=(--identifier "$identifier")
    fi
    /usr/bin/codesign "${code_sign_args[@]}" "$target" >/dev/null
}

write_entitlements() {
    /bin/mkdir -p "$ENTITLEMENTS_DIR"

    if [[ -n "${BUNMAIL_APP_ENTITLEMENTS:-}" ]]; then
        [[ -f "$BUNMAIL_APP_ENTITLEMENTS" ]] || die "BUNMAIL_APP_ENTITLEMENTS 指向的文件不存在: $BUNMAIL_APP_ENTITLEMENTS"
        APP_ENTITLEMENTS_PATH="$BUNMAIL_APP_ENTITLEMENTS"
    else
        APP_ENTITLEMENTS_PATH="$ENTITLEMENTS_DIR/BunMail.entitlements"
        /bin/cat > "$APP_ENTITLEMENTS_PATH" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict/>
</plist>
PLIST
    fi

    if [[ -n "${BUNMAIL_SIDECAR_ENTITLEMENTS:-}" ]]; then
        [[ -f "$BUNMAIL_SIDECAR_ENTITLEMENTS" ]] || die "BUNMAIL_SIDECAR_ENTITLEMENTS 指向的文件不存在: $BUNMAIL_SIDECAR_ENTITLEMENTS"
        SIDECAR_ENTITLEMENTS_PATH="$BUNMAIL_SIDECAR_ENTITLEMENTS"
    else
        SIDECAR_ENTITLEMENTS_PATH="$ENTITLEMENTS_DIR/BunMailSidecar.entitlements"
        # Bun 内嵌 JavaScriptCore：硬化运行时会禁止可执行内存，必须给 sidecar
        # JIT 权限，否则服务端起不来。
        /bin/cat > "$SIDECAR_ENTITLEMENTS_PATH" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>com.apple.security.cs.allow-jit</key>
    <true/>
    <key>com.apple.security.cs.allow-unsigned-executable-memory</key>
    <true/>
</dict>
</plist>
PLIST
    fi
}

# 按由内到外的顺序签名 bundle 里的嵌套代码，最后再签整个 .app。
sign_nested_code() {
    local contents_dir="$1"
    local main_executable="$2"
    local -a bundle_items
    local -a search_dirs
    local dir item

    bundle_items=()
    search_dirs=("$contents_dir/Frameworks" "$contents_dir/PlugIns" "$contents_dir/Helpers")

    # 1. 嵌套 bundle（.framework/.xpc/.app 等）：find -depth 保证先内层后外层
    for dir in "${search_dirs[@]}"; do
        [[ -d "$dir" ]] || continue
        while IFS= read -r item; do
            [[ -n "$item" ]] || continue
            bundle_items+=("$item")
        done < <(/usr/bin/find "$dir" -depth -type d \
            \( -name "*.framework" -o -name "*.app" -o -name "*.appex" \
               -o -name "*.xpc" -o -name "*.bundle" \) -print)
    done

    if (( ${#bundle_items[@]} > 0 )); then
        for item in "${bundle_items[@]}"; do
            info "签名嵌套 bundle: ${item#$contents_dir/}"
            sign_item "$item"
        done
    fi

    # 2. Frameworks/PlugIns/Helpers 里散落的 Mach-O（在已签名 bundle 之外的）
    for dir in "${search_dirs[@]}"; do
        [[ -d "$dir" ]] || continue
        while IFS= read -r item; do
            [[ -n "$item" ]] || continue
            case "$item" in
                *".framework/"*|*".app/"*|*".appex/"*|*".xpc/"*|*".bundle/"*) continue ;;
            esac
            if is_macho "$item"; then
                info "签名嵌套二进制: ${item#$contents_dir/}"
                sign_item "$item"
            fi
        done < <(/usr/bin/find "$dir" -type f -print)
    done

    # 3. Contents/MacOS 下的 sidecar（Tauri externalBin）：需要 JIT 权限
    while IFS= read -r item; do
        [[ -n "$item" ]] || continue
        if [[ "$item" == "$main_executable" ]]; then
            continue
        fi
        if is_macho "$item"; then
            local sidecar_name
            sidecar_name="$(/usr/bin/basename "$item")"
            info "签名 sidecar: ${item#$contents_dir/}"
            sign_item "$item" "$SIDECAR_ENTITLEMENTS_PATH" "$BUNDLE_ID.$sidecar_name"
        fi
    done < <(/usr/bin/find "$contents_dir/MacOS" -type f -print)
}

verify_signed_app() {
    local contents_dir="$1"
    local main_executable="$2"

    step "校验签名"
    /usr/bin/codesign --verify --deep --strict --verbose=2 "$APP_PATH"
    info "签名结构校验通过"

    if [[ "$SIGN_IDENTITY" == "-" ]]; then
        return 0
    fi

    local app_info team_id
    app_info="$(/usr/bin/codesign --display --verbose=4 "$APP_PATH" 2>&1)"
    team_id="$(printf '%s\n' "$app_info" | /usr/bin/awk -F= '/^TeamIdentifier=/{print $2}')"
    if [[ -z "$team_id" ]]; then
        die "签名结果里没有 TeamIdentifier，检查证书是否为 Developer ID Application"
    fi
    if [[ -n "$SIGN_TEAM_ID" && "$team_id" != "$SIGN_TEAM_ID" ]]; then
        die "TeamIdentifier 不匹配：期望 $SIGN_TEAM_ID，实际 $team_id"
    fi
    SIGN_TEAM_ID="$team_id"
    printf '%s\n' "$app_info" | /usr/bin/grep -q "flags=.*runtime" || die "主程序没有启用硬化运行时"
    info "硬化运行时已启用，Team ID: $team_id"

    local item
    while IFS= read -r item; do
        [[ -n "$item" ]] || continue
        if [[ "$item" == "$main_executable" ]]; then
            continue
        fi
        if is_macho "$item"; then
            /usr/bin/codesign --verify --strict "$item"
            if ! /usr/bin/codesign --display --entitlements :- "$item" 2>/dev/null \
                | /usr/bin/grep -q "com.apple.security.cs.allow-jit"; then
                die "sidecar 缺少 JIT 权限（硬化运行时下 Bun 无法启动）: ${item#$APP_PATH/}"
            fi
            info "sidecar 签名与 JIT 权限校验通过: ${item#$APP_PATH/}"
        fi
    done < <(/usr/bin/find "$contents_dir/MacOS" -type f -print)
}

verify_bundle_layout() {
    local contents_dir="$1"
    local macos_dir="$contents_dir/MacOS"

    if /usr/bin/grep -q '"externalBin"[[:space:]]*:[[:space:]]*\[' "$TAURI_CONF"; then
        local file_count
        file_count="$(/usr/bin/find "$macos_dir" -maxdepth 1 -type f -print | /usr/bin/wc -l | /usr/bin/tr -d '[:space:]')"
        if (( file_count < 2 )); then
            die "tauri.conf.json 声明了 externalBin，但 $macos_dir 里只有主程序（sidecar 没被打包）"
        fi
    fi
    info "Contents/MacOS: $(/bin/ls -1 "$macos_dir" | /usr/bin/tr '\n' ' ')"
}

# ---------------------------------------------------------------- 构建 / 打包

write_tauri_config_override() {
    /bin/mkdir -p "$WORK_DIR"
    /bin/cat > "$CONFIG_OVERRIDE_PATH" <<JSON
{
  "bundle": {
    "macOS": {
      "bundleVersion": "$BUILD_NUMBER"
    }
  }
}
JSON
}

build_app_bundle() {
    step "构建 $PRODUCT_NAME $VERSION（build $BUILD_NUMBER）"
    info "前端 + sidecar 由 tauri build 的 beforeBuildCommand（bun run build）完成"

    /bin/rm -rf "$OUT_DIR"
    /bin/mkdir -p "$OUT_DIR"

    # 签名与公证都由本脚本显式完成，避免 Tauri 内置签名流程的差异。
    unset APPLE_SIGNING_IDENTITY APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD \
        APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID APPLE_API_KEY APPLE_API_ISSUER \
        APPLE_API_KEY_PATH APPLE_PROVIDER_SHORT_NAME

    ( cd "$ROOT_DIR" && "$TAURI_CLI" build --bundles app --ci --config "$CONFIG_OVERRIDE_PATH" )

    local built_app=""
    local expected_path="$TAURI_DIR/target/release/bundle/macos/$PRODUCT_NAME.app"
    if [[ -d "$expected_path" ]]; then
        built_app="$expected_path"
    else
        built_app="$(/usr/bin/find "$TAURI_DIR/target" -maxdepth 6 -type d \
            -path "*/bundle/macos/*.app" -print -quit 2>/dev/null || true)"
    fi
    [[ -n "$built_app" && -d "$built_app" ]] || die "tauri build 结束后找不到 .app 产物"

    info "Tauri 产物: ${built_app#$ROOT_DIR/}"
    /usr/bin/ditto "$built_app" "$APP_PATH"
}

sign_app_bundle() {
    step "签名 $PRODUCT_NAME.app"
    local contents_dir="$APP_PATH/Contents"
    [[ -d "$contents_dir" ]] || die "App bundle 结构异常，缺少 Contents 目录: $APP_PATH"

    local main_executable_name main_executable
    main_executable_name="$(/usr/bin/plutil -extract CFBundleExecutable raw -o - "$contents_dir/Info.plist")"
    main_executable="$contents_dir/MacOS/$main_executable_name"
    [[ -x "$main_executable" ]] || die "找不到主程序: $main_executable"

    write_entitlements
    verify_bundle_layout "$contents_dir"

    if [[ "$SIGN_IDENTITY" == "-" ]]; then
        info "ad-hoc 签名（不写时间戳、不公证）…"
        /usr/bin/codesign --force --sign - --identifier "$BUNDLE_ID" "$APP_PATH" >/dev/null
    else
        info "签名 sidecar 等嵌套代码…"
        sign_nested_code "$contents_dir" "$main_executable"
        info "签名主程序 bundle（硬化运行时）…"
        sign_item "$APP_PATH" "$APP_ENTITLEMENTS_PATH"
    fi

    verify_signed_app "$contents_dir" "$main_executable"
}

notarize_app_bundle() {
    step "公证 $PRODUCT_NAME.app"
    /bin/rm -f "$NOTARY_ZIP_PATH"
    /usr/bin/ditto -c -k --keepParent "$APP_PATH" "$NOTARY_ZIP_PATH"
    notarize_archive "$NOTARY_ZIP_PATH" "$PRODUCT_NAME.app"
    /bin/rm -f "$NOTARY_ZIP_PATH"
    staple_path "$APP_PATH" "$PRODUCT_NAME.app"
}

package_zip() {
    step "打包 $PRODUCT_NAME.zip"
    /bin/rm -f "$ZIP_PATH"
    /usr/bin/ditto -c -k --keepParent "$APP_PATH" "$ZIP_PATH"
    info "${ZIP_PATH#$ROOT_DIR/}"
}

create_dmg() {
    step "制作 $PRODUCT_NAME.dmg"

    /bin/rm -f "$DMG_RW_PATH"
    /bin/rm -rf "$DMG_STAGING_DIR"
    /bin/mkdir -p "$DMG_STAGING_DIR"
    /usr/bin/ditto "$APP_PATH" "$DMG_STAGING_DIR/$PRODUCT_NAME.app"
    /bin/ln -s /Applications "$DMG_STAGING_DIR/Applications"

    run_hdiutil create \
        -volname "$PRODUCT_NAME" \
        -srcfolder "$DMG_STAGING_DIR" \
        -ov \
        -format UDRW \
        "$DMG_RW_PATH" >/dev/null
    /bin/rm -rf "$DMG_STAGING_DIR"

    DMG_MOUNT_POINT="$(
        run_hdiutil attach -readwrite -noverify -noautoopen "$DMG_RW_PATH" \
            | /usr/bin/awk '/\/Volumes\// {print substr($0, index($0, "/Volumes/")); exit}'
    )"
    if [[ -z "$DMG_MOUNT_POINT" || ! -d "$DMG_MOUNT_POINT" ]]; then
        die "挂载 DMG 失败，无法设置 Finder 布局"
    fi

    /usr/bin/osascript <<APPLESCRIPT || warn "DMG 布局设置失败，使用默认布局"
set dmgFolder to POSIX file "$DMG_MOUNT_POINT" as alias
tell application "Finder"
    open dmgFolder
    set dmgWindow to container window of folder dmgFolder
    set current view of dmgWindow to icon view
    set toolbar visible of dmgWindow to false
    set statusbar visible of dmgWindow to false
    set bounds of dmgWindow to {120, 120, 780, 520}
    set arrangement of icon view options of dmgWindow to not arranged
    set icon size of icon view options of dmgWindow to 128
    set text size of icon view options of dmgWindow to 16
    set position of item "$PRODUCT_NAME.app" of folder dmgFolder to {180, 175}
    set position of item "Applications" of folder dmgFolder to {500, 175}
    update folder dmgFolder without registering applications
    delay 1
    close dmgWindow
end tell
APPLESCRIPT

    /bin/sync
    run_hdiutil detach "$DMG_MOUNT_POINT" >/dev/null
    DMG_MOUNT_POINT=""

    /bin/rm -f "$DMG_PATH"
    run_hdiutil convert "$DMG_RW_PATH" \
        -format UDZO \
        -imagekey zlib-level=9 \
        -o "$DMG_PATH" >/dev/null
    /bin/rm -f "$DMG_RW_PATH"

    if [[ "$SIGN_IDENTITY" != "-" ]]; then
        info "签名 DMG…"
        /usr/bin/codesign --force --sign "$SIGN_IDENTITY" --timestamp "$DMG_PATH" >/dev/null

        if should_notarize; then
            step "公证 $PRODUCT_NAME.dmg"
            notarize_archive "$DMG_PATH" "$PRODUCT_NAME.dmg"
            staple_path "$DMG_PATH" "$PRODUCT_NAME.dmg"
        fi
    fi

    run_hdiutil verify "$DMG_PATH" >/dev/null
    info "DMG 校验通过"
}

verify_gatekeeper() {
    step "Gatekeeper 校验"
    local app_result dmg_result

    app_result="$(/usr/sbin/spctl --assess --type execute --verbose=4 "$APP_PATH" 2>&1 || true)"
    printf '%s\n' "$app_result"
    printf '%s\n' "$app_result" | /usr/bin/grep -q "accepted" || die "Gatekeeper 拒绝了 $PRODUCT_NAME.app"

    dmg_result="$(/usr/sbin/spctl --assess --type open --context context:primary-signature --verbose=4 "$DMG_PATH" 2>&1 || true)"
    printf '%s\n' "$dmg_result"
    printf '%s\n' "$dmg_result" | /usr/bin/grep -q "accepted" || die "Gatekeeper 拒绝了 $PRODUCT_NAME.dmg"

    info "Gatekeeper 校验通过（已公证且票据已装订）"
}

print_summary() {
    step "构建完成"
    printf '    应用      %s\n' "$APP_PATH"
    printf '    压缩包    %s\n' "$ZIP_PATH"
    printf '    磁盘映像  %s\n' "$DMG_PATH"
    if [[ -f "$LATEST_JSON_PATH" ]]; then
        printf '    更新信息  %s\n' "$LATEST_JSON_PATH"
    fi
    printf '    版本      %s（build %s）\n' "$VERSION" "$BUILD_NUMBER"
    printf '    签名身份  %s\n' "$SIGN_IDENTITY_LABEL"
    if should_notarize; then
        printf '    公证      已通过并装订票据\n'
    else
        printf '    公证      已跳过（未装订票据，Gatekeeper 会提示“未公证”）\n'
    fi
    if /usr/bin/git -C "$ROOT_DIR" rev-parse --short HEAD >/dev/null 2>&1; then
        printf '    提交      %s\n' "$(/usr/bin/git -C "$ROOT_DIR" rev-parse --short HEAD)"
        if [[ -n "$(/usr/bin/git -C "$ROOT_DIR" status --porcelain 2>/dev/null)" ]]; then
            printf '    注意      工作区有未提交改动\n'
        fi
    fi
    /usr/bin/du -sh "$APP_PATH" "$ZIP_PATH" "$DMG_PATH" 2>/dev/null || true

    if [[ -f "$LATEST_JSON_PATH" ]]; then
        printf '\n发布到 GitHub Release：\n'
        printf '  提交并推送后运行：bun run release:publish\n'
    fi
}

# ---------------------------------------------------------------- 主流程

cd "$ROOT_DIR"

[[ "$(/usr/bin/uname -s)" == "Darwin" ]] || die "本脚本只支持 macOS"
[[ -f "$TAURI_CONF" ]] || die "找不到 Tauri 配置: $TAURI_CONF"

PRODUCT_NAME="$(read_tauri_config productName)"
BUNDLE_ID="$(read_tauri_config identifier)"
[[ -n "$PRODUCT_NAME" && -n "$BUNDLE_ID" ]] \
    || die "tauri.conf.json 缺少 productName / identifier"

APP_PATH="$OUT_DIR/$PRODUCT_NAME.app"
ZIP_PATH="$OUT_DIR/$PRODUCT_NAME.zip"
DMG_PATH="$OUT_DIR/$PRODUCT_NAME.dmg"
DMG_RW_PATH="$WORK_DIR/$PRODUCT_NAME-rw.dmg"
NOTARY_ZIP_PATH="$WORK_DIR/$PRODUCT_NAME-notary.zip"
LATEST_JSON_PATH="$OUT_DIR/latest.json"

BUN_BIN="$(resolve_bun)"
export PATH="$(/usr/bin/dirname "$BUN_BIN"):$PATH"
NODE_BIN="$(resolve_node)"
export PATH="$(/usr/bin/dirname "$NODE_BIN"):$PATH"

# The public version lives in shared/version.ts; the manifests are generated
# copies. A build never bumps the version; it only verifies the copies match.
VERSION="$("$BUN_BIN" "$ROOT_DIR/scripts/version.ts" current)" \
    || die "无法读取 shared/version.ts 的 APP_VERSION"
"$BUN_BIN" "$ROOT_DIR/scripts/version.ts" check >/dev/null \
    || die "版本文件与 shared/version.ts 不一致；请先运行 bun run version:sync"

step "环境检查"
info "Bun: $BUN_BIN（$("$BUN_BIN" --version)）"
info "Node: $NODE_BIN"

resolve_tauri_cli
resolve_signing_identity
BUILD_NUMBER="$(resolve_build_number)"

if should_notarize; then
    NOTARYTOOL_BIN="$(resolve_developer_tool notarytool)"
    STAPLER_BIN="$(resolve_developer_tool stapler)"
    resolve_notary_auth
fi

info "签名身份: $SIGN_IDENTITY_LABEL"
if [[ "$SIGN_IDENTITY" != "-" ]]; then
    info "证书指纹: $SIGN_IDENTITY"
fi
if should_notarize; then
    info "公证 profile: $NOTARY_PROFILE_LABEL"
    check_notary_credentials
else
    info "公证: 跳过"
fi
info "版本: $VERSION（build $BUILD_NUMBER）"
info "输出目录: ${OUT_DIR#$ROOT_DIR/}"

write_tauri_config_override
build_app_bundle
sign_app_bundle
if should_notarize; then
    notarize_app_bundle
fi
package_zip
create_dmg
step "生成更新信息 latest.json"
"$BUN_BIN" "$ROOT_DIR/scripts/make-update-feed.ts" --dmg "$DMG_PATH" --out "$LATEST_JSON_PATH"
if should_notarize; then
    verify_gatekeeper
fi
print_summary
