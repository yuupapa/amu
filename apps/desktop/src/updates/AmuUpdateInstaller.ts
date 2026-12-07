// @effect-diagnostics nodeBuiltinImport:off - Resolves the default HOME for the detached installer env.
import * as NodeOS from "node:os";

// The installer runs as a detached shell process after Amu quits, because a
// running app cannot replace itself. It swaps the installed Amu.app for the
// staged one as a whole bundle, never touching a file inside either, so both
// keep their valid signatures. The new bundle is first copied next to the
// installed one (same folder, so the swap is two renames that cannot leave
// half a bundle). Files only this install has in Contents/Resources
// (amu-local.json, tooling/) are copied into it as they are now, after Amu
// quit, and only then is the outer bundle signed again ad hoc and checked:
//
//   Amu.app → .amu-old-Amu.app,  .amu-new-Amu.app → Amu.app
//
// It opens Amu again; when the new Amu does not come up, it renames the old
// bundle back and opens it.
//
// A journal outside the bundle records how far the swap got, and a watchdog
// job in launchd runs this same script with AMU_MODE=recover if the installer
// dies on the way: it restores the old bundle or finishes the health check the
// installer began. The job sits in ~/Library/LaunchAgents with RunAtLoad
// while the swap is open, so a restart between the two renames still finds
// it at the next login; it removes itself when the update is done.
// Inputs come only through AMU_* environment variables.

export const AMU_INSTALL_SCRIPT = `#!/bin/bash
set -u
PATH=/usr/bin:/bin:/usr/sbin:/sbin
HOME="\${HOME:-\$(eval echo ~)}"
export HOME
log() { printf '%s %s\\n' "$(date '+%Y-%m-%dT%H:%M:%S')" "$*" >> "$AMU_LOG"; }

case "$AMU_APP" in /*.app) ;; *) log "refusing app path: $AMU_APP"; exit 2 ;; esac
case "$AMU_STAGING" in /*) ;; *) log "refusing staging path: $AMU_STAGING"; exit 2 ;; esac
case "$AMU_STAGED_APP" in "$AMU_STAGING"/*.app) ;; *) log "refusing staged app: $AMU_STAGED_APP"; exit 2 ;; esac
case "$AMU_VERSION" in *[!0-9.]*|"") log "refusing version: $AMU_VERSION"; exit 2 ;; esac
MODE="\${AMU_MODE:-install}"
case "$MODE" in install|recover) ;; *) log "refusing mode: $MODE"; exit 2 ;; esac

PARENT="$(dirname "$AMU_APP")"
NAME="$(basename "$AMU_APP")"
NEW="$PARENT/.amu-new-$NAME"
OLD="$PARENT/.amu-old-$NAME"
FAILED="$PARENT/.amu-failed-$NAME"
CONTENTS="$AMU_APP/Contents"
OPEN="\${AMU_OPEN:-/usr/bin/open}"
LAUNCHCTL="\${AMU_LAUNCHCTL:-/bin/launchctl}"
CODESIGN="\${AMU_CODESIGN:-/usr/bin/codesign}"
HEALTH_TIMEOUT="\${AMU_HEALTH_TIMEOUT:-180}"
WATCH_INTERVAL="\${AMU_WATCH_INTERVAL:-15}"
APP_REAL="$(cd "$AMU_APP" 2>/dev/null && pwd -P)"
SCRIPT="$(cd "$(dirname "$0")" 2>/dev/null && pwd -P)/$(basename "$0")"
JOURNAL="$AMU_UPDATES/install-journal"
# One job per bundle and updates folder, so updating one Amu never unloads
# the watchdog of another on the same Mac.
WATCH_LABEL="com.yuupapa.amu.update-watchdog.$(md5 -q -s "$AMU_APP|$AMU_UPDATES" | cut -c1-12)"
WATCH_PLIST="\${AMU_WATCH_PLIST:-$HOME/Library/LaunchAgents/$WATCH_LABEL.plist}"
WATCH_DOMAIN="gui/$(id -u)"

# A process belongs to Amu when its executable lives in this bundle. The
# path is compared as a plain prefix, never as a pattern.
in_bundle() {
  case "$1" in "$CONTENTS/"*) return 0 ;; esac
  [ -n "$APP_REAL" ] && case "$1" in "$APP_REAL/Contents/"*) return 0 ;; esac
  return 1
}
app_pids() {
  ps -axo pid=,comm= | while read -r pid comm; do
    [ "$pid" = "$$" ] && continue
    in_bundle "$comm" && echo "$pid"
  done
}
port_busy() { [ -n "\${AMU_PORT:-}" ] && lsof -nP -iTCP:"$AMU_PORT" -sTCP:LISTEN >/dev/null 2>&1; }
port_held_by_app() {
  local pid
  for pid in $(lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null); do
    in_bundle "$(ps -p "$pid" -o comm= 2>/dev/null)" && return 0
  done
  return 1
}
# The backend answers HTTP at all (any status), not just holds the port.
answers() {
  local code
  code="$(curl -s -o /dev/null -m 3 -w '%{http_code}' "http://127.0.0.1:$1/" 2>/dev/null)"
  [ -n "$code" ] && [ "$code" != "000" ]
}
LAUNCH_MARK="$AMU_UPDATES/.launched"
STATE_FILE="\${AMU_STATE_DIR:-}/server-runtime.json"
# What the new backend wrote about itself after this launch, if anything.
runtime_field() {
  [ -n "\${AMU_STATE_DIR:-}" ] && [ "$STATE_FILE" -nt "$LAUNCH_MARK" ] || return 0
  sed -n "s/.*\\"$1\\":\\\\([0-9][0-9]*\\\\).*/\\\\1/p" "$STATE_FILE"
}
healthy() {
  [ -n "$(app_pids)" ] || return 1
  if [ -z "\${AMU_STATE_DIR:-}" ]; then
    # Without a state folder, the pinned port is all there is to check.
    [ -n "\${AMU_PORT:-}" ] || return 0
    port_held_by_app "$AMU_PORT" && answers "$AMU_PORT"
    return
  fi
  # The backend that wrote the state file after this launch must be a
  # process of this bundle, hold the port it wrote, and answer there.
  local port pid
  port="$(runtime_field port)"
  pid="$(runtime_field pid)"
  [ -n "$port" ] && [ -n "$pid" ] || return 1
  [ -z "\${AMU_PORT:-}" ] || [ "$port" = "$AMU_PORT" ] || return 1
  in_bundle "$(ps -p "$pid" -o comm= 2>/dev/null)" || return 1
  lsof -nP -a -p "$pid" -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1 || return 1
  answers "$port"
}
wait_pid_exit() { local i=0; while kill -0 "$1" 2>/dev/null; do i=$((i + 1)); [ "$i" -ge "$2" ] && return 1; sleep 1; done; return 0; }
wait_port_free() { local i=0; while port_busy; do i=$((i + 1)); [ "$i" -ge "$1" ] && return 1; sleep 1; done; return 0; }
launch() { "$OPEN" "$AMU_APP" >> "$AMU_LOG" 2>&1; }
stop_app() {
  local pid i=0
  for pid in $(app_pids); do kill "$pid" 2>/dev/null; done
  while [ -n "$(app_pids)" ] && [ "$i" -lt 30 ]; do i=$((i + 1)); sleep 1; done
  for pid in $(app_pids); do kill -9 "$pid" 2>/dev/null; done
}
boot_time() { sysctl -n kern.boottime 2>/dev/null | sed -n 's/^[^0-9]*\\([0-9][0-9]*\\).*/\\1/p'; }

# The journal: which phase the swap is in and who is running it. Written
# whole, then renamed into place. The command line is stored as ps shows it,
# so the owner check compares like with like however the script path was spelled.
write_journal() {
  local command
  command="$(own_command)"
  # Without it a recovery could not tell this process is alive.
  [ -n "$command" ] || return 1
  printf 'phase=%s\\npid=%s\\nboot=%s\\ncommand=%s\\n' "$1" "$$" "$(boot_time)" "$command" > "$JOURNAL.tmp" &&
    mv -f "$JOURNAL.tmp" "$JOURNAL"
}
own_command() { ps -p "$$" -o command= 2>/dev/null; }
# The process that wrote the journal is still at work: same boot, alive, and
# running the same command it recorded.
journal_owner_alive() {
  local owner command current
  owner="$(journal_field pid)"
  case "$owner" in ""|*[!0-9]*) return 1 ;; esac
  [ "$owner" != "$$" ] || return 1
  [ "$(journal_field boot)" = "$(boot_time)" ] || return 1
  kill -0 "$owner" 2>/dev/null || return 1
  command="$(journal_field command)"
  current="$(ps -p "$owner" -o command= 2>/dev/null)"
  # A process that exists but cannot be looked up counts as alive; the
  # watchdog asks again in a few seconds.
  [ -z "$current" ] || [ "$current" = "$command" ]
}
journal_field() { sed -n "s/^$1=//p" "$JOURNAL" 2>/dev/null | head -n 1; }

xml() { printf '%s' "$1" | sed -e 's/&/\\&amp;/g' -e 's/</\\&lt;/g' -e 's/>/\\&gt;/g'; }
# Loads a launchd job that runs this script with AMU_MODE=recover every few
# seconds, and again at the next login if the Mac restarts mid-update.
start_watchdog() {
  local name
  "$LAUNCHCTL" bootout "$WATCH_DOMAIN/$WATCH_LABEL" >/dev/null 2>&1
  mkdir -p "$(dirname "$WATCH_PLIST")" || { log "could not create the folder for the update watchdog"; return 1; }
  {
    printf '<?xml version="1.0" encoding="UTF-8"?>\\n<plist version="1.0"><dict>\\n'
    printf '<key>Label</key><string>%s</string>\\n' "$WATCH_LABEL"
    printf '<key>ProgramArguments</key><array><string>/bin/bash</string><string>%s</string></array>\\n' "$(xml "$SCRIPT")"
    printf '<key>StartInterval</key><integer>%s</integer>\\n' "$WATCH_INTERVAL"
    printf '<key>RunAtLoad</key><true/>\\n'
    printf '<key>EnvironmentVariables</key><dict>\\n'
    printf '<key>AMU_MODE</key><string>recover</string>\\n'
    for name in AMU_PID AMU_APP AMU_STAGING AMU_STAGED_APP AMU_UPDATES AMU_LOG AMU_VERSION AMU_OLD_VERSION AMU_PORT AMU_STATE_DIR AMU_OPEN AMU_CODESIGN AMU_HEALTH_TIMEOUT AMU_WATCH_PLIST HOME; do
      [ -n "\${!name:-}" ] || continue
      printf '<key>%s</key><string>%s</string>\\n' "$name" "$(xml "\${!name}")"
    done
    printf '</dict>\\n</dict></plist>\\n'
  } > "$WATCH_PLIST.tmp" && mv -f "$WATCH_PLIST.tmp" "$WATCH_PLIST" ||
    { log "could not write the update watchdog"; return 1; }
  "$LAUNCHCTL" bootstrap "$WATCH_DOMAIN" "$WATCH_PLIST" >> "$AMU_LOG" 2>&1
}
# Last step on every way out: unloading the job also ends a running recovery.
stop_watchdog() {
  rm -f "$WATCH_PLIST"
  "$LAUNCHCTL" bootout "$WATCH_DOMAIN/$WATCH_LABEL" >/dev/null 2>&1
}

# Puts back whatever the bundles on disk say was swapped, so it works both
# right after a failed check and for a recovery after the installer died.
restore() {
  local status=0
  if [ -e "$OLD" ]; then
    # Rename the new bundle away first, so the old one never lands inside a
    # leftover folder; deleting comes last and may fail harmlessly.
    if [ -e "$AMU_APP" ] && ! mv "$AMU_APP" "$FAILED"; then
      return 1
    fi
    mv "$OLD" "$AMU_APP" || status=1
  fi
  [ -e "$AMU_APP" ] || status=1
  rm -rf "$NEW" "$FAILED"
  return "$status"
}
fail() {
  log "update failed: $1; restoring Amu $AMU_OLD_VERSION"
  # From here a recovery must keep restoring, never take the old Amu for the
  # new. Until that is on disk nothing is restored; the watchdog tries again.
  if ! write_journal rollback; then
    log "could not record the rollback; the watchdog will retry it"
    exit 1
  fi
  stop_app
  wait_port_free 60
  if ! restore; then
    # The journal and the watchdog stay, so the restore is tried again; Amu
    # is not opened on a half-restored install.
    log "RESTORE INCOMPLETE: the watchdog will retry; the previous Amu is at $OLD"
    exit 1
  fi
  rm -f "$JOURNAL"
  # Read by the next Amu as "the update was undone", so only now.
  printf '%s\\n' "$AMU_VERSION: $1" > "$AMU_UPDATES/last-failure.txt"
  launch
  stop_watchdog
  exit 1
}

# 3. Healthy once the new Amu runs and its own backend holds its port and
# answers there. Then keep the previous bundle as one backup.
verify_and_finish() {
  local i=0
  until healthy; do
    i=$((i + 1))
    [ "$i" -ge "$HEALTH_TIMEOUT" ] && fail "the new Amu did not start"
    sleep 1
  done
  log "Amu $AMU_VERSION is running"
  rm -f "$JOURNAL" "$AMU_UPDATES/last-failure.txt"
  rm -rf "$AMU_STAGING"
  ls -d "$AMU_UPDATES"/backup-* 2>/dev/null | while IFS= read -r old; do rm -rf "$old"; done
  if [ -e "$OLD" ]; then
    BACKUP="$AMU_UPDATES/backup-$AMU_OLD_VERSION"
    mkdir -p "$BACKUP"
    if ! mv "$OLD" "$BACKUP/$NAME"; then
      rm -rf "$BACKUP" "$OLD"
      log "could not keep the previous Amu as a backup; removed it"
    fi
  fi
  stop_watchdog
  exit 0
}

if [ "$MODE" = recover ]; then
  [ -f "$JOURNAL" ] || { stop_watchdog; exit 0; }
  PHASE="$(journal_field phase)"
  journal_owner_alive && exit 0
  log "the installer stopped during the $PHASE phase; finishing the update for it"
  case "$PHASE" in
    verify)
      # The installer may have died before it opened the new Amu.
      if [ -z "$(app_pids)" ]; then
        touch "$LAUNCH_MARK"
        # As in the install: a state file written in the same second as the
        # mark would not count as newer.
        sleep 1
        launch
      fi
      verify_and_finish
      ;;
    *) fail "the installer stopped while swapping the app" ;;
  esac
fi

log "installing Amu $AMU_VERSION over $AMU_OLD_VERSION"
if ! wait_pid_exit "$AMU_PID" 120; then log "Amu did not quit; update skipped"; exit 1; fi
# An unfinished earlier update comes first: its journal and the old bundle it
# would restore must survive. Make sure its watchdog is there (a restart
# drops it), without unloading one that may be restoring right now.
if [ -f "$JOURNAL" ]; then
  log "update skipped: an earlier update is unfinished ($(journal_field phase) phase)"
  if "$LAUNCHCTL" print "$WATCH_DOMAIN/$WATCH_LABEL" >/dev/null 2>&1; then
    exit 1
  fi
  if [ -f "$WATCH_PLIST" ] &&
    "$LAUNCHCTL" bootstrap "$WATCH_DOMAIN" "$WATCH_PLIST" >> "$AMU_LOG" 2>&1; then
    exit 1
  fi
  # Nobody can finish it: open Amu as it is, so it is not left closed.
  log "the earlier update's watchdog could not be started; the previous Amu may be at $OLD"
  launch
  exit 1
fi
if ! wait_port_free 60; then log "port \${AMU_PORT:-} is still in use; update skipped"; launch; exit 1; fi

# Leftovers of an earlier, finished run. Amu was just running, so the
# installed bundle works. A leftover that cannot be removed would block a rename.
stop_watchdog
rm -f "$JOURNAL.tmp"
[ -d "$AMU_APP" ] || { log "update skipped: $AMU_APP is missing"; exit 1; }
skip() {
  log "update skipped: $1"
  rm -rf "$NEW"
  launch
  exit 1
}
rm -rf "$NEW" "$FAILED" "$OLD"
if [ -e "$NEW" ] || [ -e "$FAILED" ] || [ -e "$OLD" ]; then
  skip "could not clear an earlier attempt next to $AMU_APP"
fi
[ -d "$AMU_STAGED_APP" ] || skip "the downloaded Amu is missing"

# 1. Copy the new bundle next to the installed one, bring over the files only
# this install has, sign it again if any came over, and check its signature
# there. Nothing live changes yet.
ditto "$AMU_STAGED_APP" "$NEW" || skip "could not copy the new Amu next to the installed one"
xattr -dr com.apple.quarantine "$NEW" 2>/dev/null
"$CODESIGN" --verify --deep --strict "$NEW" >> "$AMU_LOG" 2>&1 || skip "the new Amu's signature is not valid"
# A listing that fails must not pass for an install with nothing of its own.
LOCAL_FILES="$(ls -A "$CONTENTS/Resources")" || skip "could not list the installed Amu's files"
CARRIED=0
while IFS= read -r name; do
  [ -n "$name" ] || continue
  case "$name" in .*) continue ;; esac
  [ -e "$NEW/Contents/Resources/$name" ] && continue
  ditto "$CONTENTS/Resources/$name" "$NEW/Contents/Resources/$name" || skip "could not keep $name"
  log "keeping $name from the installed Amu"
  CARRIED=1
done <<< "$LOCAL_FILES"
if [ "$CARRIED" = 1 ]; then
  # Only the outer bundle's seal changes; the helpers inside keep theirs.
  "$CODESIGN" --force --sign - --preserve-metadata=identifier,entitlements,flags,runtime "$NEW" >> "$AMU_LOG" 2>&1 ||
    skip "could not sign the new Amu with this install's files"
  "$CODESIGN" --verify --deep --strict "$NEW" >> "$AMU_LOG" 2>&1 || skip "the new Amu's signature is not valid"
fi

# 2. Swap by two renames in the same folder. From here the journal and the
# watchdog can finish the job if this process dies.
write_journal swap || skip "could not write the update journal"
if ! start_watchdog; then
  rm -f "$JOURNAL"
  stop_watchdog
  skip "could not start the update watchdog"
fi
mv "$AMU_APP" "$OLD" || fail "could not move the installed Amu aside"
mv "$NEW" "$AMU_APP" || fail "could not move the new Amu in"
write_journal verify || log "could not record the swap as done; a recovery would restore the old Amu"

touch "$LAUNCH_MARK"
sleep 1
launch
verify_and_finish
`;

export interface AmuInstallInput {
  readonly appPid: number;
  readonly appBundlePath: string;
  /** Folder the download was unpacked into; removed once the new Amu runs. */
  readonly stagingDir: string;
  /** The new Amu.app inside stagingDir. */
  readonly stagedAppPath: string;
  readonly updatesDir: string;
  readonly logPath: string;
  readonly version: string;
  readonly oldVersion: string;
  readonly port: string | undefined;
  /** The server's state folder, where the backend writes server-runtime.json. */
  readonly stateDir?: string | undefined;
  /** User home directory (for ~/Library/LaunchAgents and codesign/open). */
  readonly homeDir?: string | undefined;
}

export function amuInstallEnvironment(input: AmuInstallInput): Record<string, string> {
  return {
    HOME: input.homeDir ?? process.env.HOME ?? NodeOS.homedir(),
    ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
    AMU_PID: String(input.appPid),
    AMU_APP: input.appBundlePath,
    AMU_STAGING: input.stagingDir,
    AMU_STAGED_APP: input.stagedAppPath,
    AMU_UPDATES: input.updatesDir,
    AMU_LOG: input.logPath,
    AMU_VERSION: input.version,
    AMU_OLD_VERSION: input.oldVersion,
    ...(input.port ? { AMU_PORT: input.port } : {}),
    ...(input.stateDir ? { AMU_STATE_DIR: input.stateDir } : {}),
  };
}

/** The .app bundle that holds the running executable, or null outside one. */
export function appBundleFromExecutable(executablePath: string): string | null {
  const match = /^(\/.+?\.app)\/Contents\/MacOS\/[^/]+$/.exec(executablePath);
  return match ? match[1]! : null;
}
