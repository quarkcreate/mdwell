#!/usr/bin/env bash
# 本机一键更新：拉最新代码 → 打包 → 替换 /Applications/mdwell.app → 重新打开。
# 只操作仓库与 /Applications/mdwell.app，不使用 sudo，不删除无关文件。
set -euo pipefail

APP_NAME="mdwell"
DEST="/Applications/${APP_NAME}.app"
APP_SRC="target/universal-apple-darwin/release/bundle/macos/${APP_NAME}.app"
LOG_FILE="target/update-mac.log"

NO_OPEN=0
FORCE=0
DRY=0

usage() {
  cat <<'EOF'
用法：bash scripts/update-mac.sh [选项]

拉取 origin 最新代码、打包 macOS universal 版，并把新 App 安装到
/Applications/mdwell.app（旧版本会移到废纸篓保留）。

选项：
  --no-open    安装完成后不自动启动 mdwell
  --force      已是最新提交时也强制重新打包安装（否则默认退出）
  --dry-run    只打印将执行的步骤，不执行 pull/build/替换/打开
  -h, --help   显示本帮助

注意：
  - 工作区有未提交改动时会停止（不会 stash，不会丢改动）。
  - 私有仓库拉取优先用 `gh auth git-credential`（一次性，不改 git 配置）；
    未安装/未登录 gh 时退回普通 git。
  - 运行中的 mdwell 会先请求正常退出（会弹保存确认），最多等 30 秒，不强杀。
  - 构建日志：target/update-mac.log
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --no-open) NO_OPEN=1 ;;
    --force) FORCE=1 ;;
    --dry-run) DRY=1 ;;
    -h|--help) usage; exit 0 ;;
    *)
      echo "未知参数：$1" >&2
      usage >&2
      exit 1
      ;;
  esac
  shift
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR/.."

trap 'echo "❌ 命令失败：${BASH_COMMAND}（第 $LINENO 行）" >&2' ERR

die() {
  echo "❌ $*" >&2
  exit 1
}

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  die "当前目录不是 git 仓库：$PWD"
fi

BRANCH="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
[ -n "$BRANCH" ] && [ "$BRANCH" != "HEAD" ] || die "当前处于 detached HEAD，请先切回分支再更新。"

# ── dry-run：只打印计划，不执行任何写操作 ──
if [ "$DRY" = 1 ]; then
  echo "== dry-run：只打印将执行的步骤（不 pull / build / 替换 / 打开） =="
  echo "仓库：$PWD"
  echo "当前分支：$BRANCH"
  echo "当前提交：$(git log -1 --format='%h %s' 2>/dev/null || echo '（读取失败）')"
  if [ -n "$(git status --porcelain 2>/dev/null || true)" ]; then
    echo "⚠️  工作区有未提交改动：正式运行会在这里停止（dry-run 继续打印）。"
  else
    echo "工作区干净。"
  fi
  echo
  echo "计划步骤："
  echo "  1) git fetch origin"
  echo "  2) git pull --ff-only origin ${BRANCH}（gh 可用时使用一次性 credential.helper）"
  echo "  3) package-lock.json 有变化或 node_modules 不存在时执行 npm ci"
  echo "  4) npm run build:mac  （日志：${LOG_FILE}）"
  echo "  5) 校验 $APP_SRC 是否存在"
  echo "  6) 若 mdwell 正在运行：osascript 请求退出，最多等 30 秒（不强杀）"
  echo "  7) 旧 App 移到 ~/.Trash 备份，ditto 新 App 到 /Applications"
  echo "     xattr -dr com.apple.quarantine（失败忽略）"
  echo "     若存在旧版 /Applications/MD Studio.app，仅提示手动移除（不自动删除）"
  if [ "$NO_OPEN" = 1 ]; then
    echo "  8) 跳过启动（--no-open）"
  else
    echo "  8) open -a \"$APP_NAME\""
  fi
  echo "  9) 打印新版本号（CFBundleShortVersionString）与 commit"
  if [ "$FORCE" = 1 ]; then
    echo "已指定 --force：即使已是最新也会继续打包。"
  fi
  echo "== dry-run 结束 =="
  exit 0
fi

# ── 1. 工作区必须干净 ──
if [ -n "$(git status --porcelain)" ]; then
  die "工作区有未提交改动，已停止。请先提交或清理后再运行（脚本不会 stash，不会丢改动）。"
fi

# ── 2. 拉取最新代码（一次性凭据，不改 git 配置） ──
BEFORE="$(git rev-parse HEAD)"
echo "更新前：$(git log -1 --format='%h %s' "$BEFORE")"

if command -v gh >/dev/null 2>&1; then
  GIT_AUTH=(git -c credential.helper= -c 'credential.helper=!gh auth git-credential')
else
  echo "⚠️  未找到 gh CLI，退回普通 git；私有仓库可能需要手动输入凭据。"
  GIT_AUTH=(git)
fi

echo "拉取 origin/$BRANCH …"
if ! "${GIT_AUTH[@]}" fetch origin; then
  die "git fetch 失败：请确认网络与仓库权限（私有仓库建议先运行 gh auth login）。"
fi
if ! "${GIT_AUTH[@]}" pull --ff-only origin "$BRANCH"; then
  die "git pull --ff-only 失败：本地与远端可能已分叉，请手动处理（脚本不做 merge/rebase/force）。"
fi

AFTER="$(git rev-parse HEAD)"
echo "更新后：$(git log -1 --format='%h %s' "$AFTER")"

if [ "$BEFORE" = "$AFTER" ]; then
  echo "已是最新（没有新提交）。"
  if [ "$FORCE" != 1 ]; then
    if [ -t 0 ]; then
      printf "是否强制重新打包并安装？[y/N] "
      read -r ans || ans=""
      case "$ans" in
        y|Y|yes|YES) ;;
        *) echo "已退出。"; exit 0 ;;
      esac
    else
      echo "非交互环境，已退出（可用 --force 强制重新打包）。"
      exit 0
    fi
  else
    echo "已指定 --force，继续重新打包。"
  fi
fi

# ── 3. 依赖（只在 lock 变化或 node_modules 缺失时安装） ──
NEED_CI=0
[ -d node_modules ] || NEED_CI=1
BEFORE_LOCK="$(git rev-parse -q --verify "$BEFORE:package-lock.json" 2>/dev/null || true)"
AFTER_LOCK="$(git rev-parse -q --verify "$AFTER:package-lock.json" 2>/dev/null || true)"
if [ "$BEFORE_LOCK" != "$AFTER_LOCK" ]; then
  NEED_CI=1
fi
if [ "$NEED_CI" = 1 ]; then
  echo "安装依赖：npm ci …"
  npm ci || die "npm ci 失败，请检查 Node 版本与网络。"
else
  echo "依赖未变化且 node_modules 已存在，跳过 npm ci。"
fi

# ── 4. 打包（日志同时写入 target/update-mac.log） ──
mkdir -p target
echo "开始打包（日志：${LOG_FILE}）…"
if ! npm run build:mac 2>&1 | tee "$LOG_FILE"; then
  die "打包失败，详见 $LOG_FILE"
fi

# ── 5. 校验产物 ──
[ -d "$APP_SRC" ] || die "找不到构建产物：${APP_SRC}（build:mac 可能未成功）。"

# ── 6. 请求正在运行的 App 正常退出 ──
is_running() {
  pgrep -x "mdwell" >/dev/null 2>&1 ||
    pgrep -f "/Applications/mdwell.app/Contents/MacOS/mdwell" >/dev/null 2>&1
}
if is_running; then
  echo "检测到 mdwell 正在运行，请先保存并关闭；正在请求退出…"
  osascript -e 'tell application "mdwell" to quit' >/dev/null 2>&1 || true
  for _ in $(seq 1 30); do
    is_running || break
    sleep 1
  done
  if is_running; then
    die "mdwell 仍在运行（可能取消了保存确认）。请手动保存并退出后再运行本脚本（我不会强杀进程）。"
  fi
fi

# ── 7. 替换 App（旧版本移到废纸篓，失败则尝试恢复） ──
# 改名前的旧版只提示，不自动删除（用户数据由用户自己决定）
OLD_DEST="/Applications/MD Studio.app"
if [ -e "$OLD_DEST" ]; then
  echo "提示：检测到旧版 $OLD_DEST，可手动移除（本脚本不会自动删除）。"
fi

TRASH_DIR="$HOME/.Trash"
mkdir -p "$TRASH_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
MOVED=0
BACKUP=""
if [ -e "$DEST" ]; then
  BACKUP="$TRASH_DIR/${APP_NAME}.app.${STAMP}"
  echo "旧版本移到废纸篓：$BACKUP"
  mv "$DEST" "$BACKUP" || die "无法移动旧版 App（权限不足？未使用 sudo）。"
  MOVED=1
fi

if ! ditto "$APP_SRC" "$DEST"; then
  # 不删除任何用户文件：把半成品移到废纸篓，再恢复旧版
  if [ -e "$DEST" ]; then
    mv "$DEST" "$TRASH_DIR/${APP_NAME}.app.partial.${STAMP}" 2>/dev/null || true
  fi
  if [ "$MOVED" = 1 ] && [ -e "$BACKUP" ]; then
    mv "$BACKUP" "$DEST" 2>/dev/null || true
    echo "已尝试恢复旧版本；如失败请从废纸篓手动恢复：$BACKUP" >&2
  fi
  die "复制新 App 到 /Applications 失败。"
fi

# 去隔离属性（失败不影响使用，首次打开可能仍需右键打开）
xattr -dr com.apple.quarantine "$DEST" >/dev/null 2>&1 || true

# ── 8/9. 启动并打印版本 ──
VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$DEST/Contents/Info.plist" 2>/dev/null || true)"
[ -n "${VERSION:-}" ] || VERSION="未知"
COMMIT="$(git rev-parse --short HEAD)"

if [ "$NO_OPEN" = 1 ]; then
  echo "已跳过启动（--no-open）。"
else
  open -a "$APP_NAME" || die "无法启动 ${APP_NAME}，请手动打开 ${DEST}。"
fi

echo
echo "✅ 更新完成"
echo "   版本：${VERSION}（commit ${COMMIT}）"
echo "   安装：$DEST"
echo "   日志：$LOG_FILE"
