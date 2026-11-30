#!/system/bin/sh
# Sourced by common.sh; directory values are data, never shell configuration.
# Android mksh and BusyBox ash support local and inode comparison with -ef.
# shellcheck disable=SC3043,SC3013

read_taildrop_directory() {
  # awk owns $0; this is intentionally not a shell expansion.
  # shellcheck disable=SC2016
  LC_ALL=C awk_command '
    NR != 1 || /[[:cntrl:]]/ || /\302[\200-\237]/ { invalid=1 }
    { directory=$0 }
    END { if (NR != 1 || invalid) exit 1; print directory }
  '
}

valid_taildrop_directory() {
  local directory="$1" rest user volume
  printf '%s\n' "$directory" | read_taildrop_directory >/dev/null || return 1
  case "$directory/" in *//* | */./* | */../*) return 1 ;; esac
  case "$directory" in
    /sdcard/*) [ -n "${directory#/sdcard/}" ] ;;
    /storage/emulated/*/*)
      rest=${directory#/storage/emulated/}; user=${rest%%/*}
      case "$user" in '' | *[!0-9]*) return 1 ;; esac ;;
    /storage/self/primary/*) [ -n "${directory#/storage/self/primary/}" ] ;;
    /storage/*/*)
      rest=${directory#/storage/}; volume=${rest%%/*}
      case "$volume" in '' | emulated | self | *[!A-Za-z0-9_-]*) return 1 ;; esac ;;
    *) return 1 ;;
  esac
}

taildrop_storage_root() {
  local directory="$1" rest user volume
  case "$directory" in
    /sdcard/*) TAILDROP_ROOT=/sdcard; TAILDROP_RELATIVE=${directory#/sdcard/} ;;
    /storage/emulated/*/*)
      rest=${directory#/storage/emulated/}; user=${rest%%/*}
      TAILDROP_ROOT="/storage/emulated/$user"; TAILDROP_RELATIVE=${rest#*/} ;;
    /storage/self/primary/*)
      TAILDROP_ROOT=/storage/self/primary; TAILDROP_RELATIVE=${directory#/storage/self/primary/} ;;
    /storage/*/*)
      rest=${directory#/storage/}; volume=${rest%%/*}
      TAILDROP_ROOT="/storage/$volume"; TAILDROP_RELATIVE=${rest#*/} ;;
    *) return 1 ;;
  esac
}

taildrop_root_mounted() {
  local root="$1" mount rest user='' volume='' scope
  case "$root" in
    /storage/emulated/*)
      user=${root#/storage/emulated/}; mount=/storage/emulated ;;
    /storage/*)
      volume=${root#/storage/}; mount=$root ;;
    /mnt/runtime/*/emulated/*)
      rest=${root#/mnt/runtime/}; scope=${rest%%/*}; rest=${rest#*/}
      case "$scope" in default | read | write | full) ;; *) return 1 ;; esac
      user=${rest#emulated/}; mount="/mnt/runtime/$scope/emulated" ;;
    /mnt/runtime/*/*)
      rest=${root#/mnt/runtime/}; scope=${rest%%/*}; volume=${rest#*/}
      case "$scope" in default | read | write | full) ;; *) return 1 ;; esac
      mount=$root ;;
    /mnt/user/*/emulated/*)
      rest=${root#/mnt/user/}; scope=${rest%%/*}; user=${rest#*/emulated/}
      case "$scope" in '' | *[!0-9]*) return 1 ;; esac
      mount="/mnt/user/$scope/emulated" ;;
    /mnt/media_rw/*) volume=${root#/mnt/media_rw/}; mount=$root ;;
    *) return 1 ;;
  esac
  if [ -n "$user" ]; then
    case "$user" in *[!0-9]*) return 1 ;; esac
  elif [ -n "$volume" ]; then
    case "$volume" in emulated | self | *[!A-Za-z0-9_-]*) return 1 ;; esac
  else return 1
  fi
  # Only an actual shared-storage mount qualifies, never / or /storage itself.
  # These allowlisted mount roots cannot contain mountinfo escape characters.
  # awk owns $5; this is intentionally not a shell expansion.
  # shellcheck disable=SC2016
  awk_command -v root="$root" -v mount="$mount" '
    $5 == mount || $5 == root { found=1 }
    END { exit !found }
  ' /proc/self/mountinfo
}

taildrop_enter_directory() {
  local directory="$1" create="${2:-check}" canonical part rest probe
  TAILDROP_ERROR=
  valid_taildrop_directory "$directory" || {
    TAILDROP_ERROR='Choose a folder below /sdcard or an Android shared-storage volume; control characters, empty segments and traversal are not allowed'
    return 1
  }
  taildrop_storage_root "$directory" || return 1
  # Enter an existing storage root before checking its mount. Never mkdir a
  # missing mount root, including while credential-encrypted storage is locked.
  if ! CDPATH='' cd -- "$TAILDROP_ROOT" 2>/dev/null; then
    TAILDROP_ERROR='Shared storage is unavailable; unlock the device or mount the selected volume'
    return 1
  fi
  canonical=$(pwd -P) || return 1
  if ! taildrop_root_mounted "$canonical"; then
    TAILDROP_ERROR='The selected root is not mounted Android shared storage'
    return 1
  fi
  TAILDROP_CANONICAL_ROOT=$canonical
  rest=$TAILDROP_RELATIVE
  while [ -n "$rest" ]; do
    part=${rest%%/*}
    case "$rest" in */*) rest=${rest#*/} ;; *) rest= ;; esac
    if [ -L "$part" ]; then
      TAILDROP_ERROR='Destination folders must not contain symbolic links'
      return 1
    fi
    if [ ! -d "$part" ]; then
      if [ "$create" != create ] || ! mkdir -- "$part" 2>/dev/null; then
        TAILDROP_ERROR='The destination is not a writable folder; check storage access and free space'
        return 1
      fi
    fi
    if ! CDPATH='' cd -- "$part" 2>/dev/null; then
      TAILDROP_ERROR='The destination folder cannot be opened'
      return 1
    fi
    canonical=$(pwd -P) || return 1
    case "$canonical" in "$TAILDROP_CANONICAL_ROOT"/*) ;;
      *) TAILDROP_ERROR='The destination resolves outside the selected shared-storage root'; return 1 ;;
    esac
  done
  if [ ! -w . ]; then
    TAILDROP_ERROR='The destination folder is not writable'
    return 1
  fi
  if [ "$create" = create ]; then
    probe=$(mktemp './.taildrop-write.XXXXXX' 2>/dev/null) || {
      TAILDROP_ERROR='The destination folder is not writable; check free space and storage access'
      return 1
    }
    rm -f "$probe" || { TAILDROP_ERROR='Could not remove the destination write probe'; return 1; }
  fi
  TAILDROP_CANONICAL=$canonical
}

taildrop_running() {
  owned_alive "$TAILDROP_PID" "$TAILSCALE_BIN" --conflict=rename || return 1
  local pid
  pid=$(read_pid "$TAILDROP_PID") || return 1
  pid_matches "$pid" "$TAILSCALE_BIN" "--socket=$SOCKET_FILE"
}

taildrop_health() {
  [ -z "${TAILDROP_CONFIG_ERROR:-}" ] && taildrop_running || return 1
  local pid
  pid=$(read_pid "$TAILDROP_PID") || return 1
  # A pinned cwd cannot be redirected. An unmount, replacement or path change
  # breaks this identity check; full storage validation belongs to startup.
  [ "/proc/$pid/cwd" -ef "$TAILDROP_DIR" ] && [ -w "$TAILDROP_DIR" ]
}

# Read exactly the two LF-terminated headers without buffering any file bytes.
# The NUL delimiter makes a NUL byte visible as an empty one-byte read rather
# than silently dropping it. Android mksh and BusyBox ash support this mode.
taildrop_read_header() {
  local limit="$1" byte newline='
'
  TAILDROP_HEADER=
  while [ "${#TAILDROP_HEADER}" -le "$limit" ]; do
    if [ "$NUL_READ" = 1 ]; then
      # Both supported Android shells provide byte-bounded read -n and -d.
      # shellcheck disable=SC3045
      IFS= read -r -n 1 -d '' byte || return 1
    else
      # POSIX-shell fallback: one byte only, with a sentinel to retain LF.
      byte=$(dd bs=1 count=1 2>/dev/null; printf '.')
      byte=${byte%.}
    fi
    [ -n "$byte" ] || return 1
    if [ "$byte" = "$newline" ]; then [ -n "$TAILDROP_HEADER" ]; return $?; fi
    [ "${#TAILDROP_HEADER}" -lt "$limit" ] || return 1
    TAILDROP_HEADER=$TAILDROP_HEADER$byte
  done
  return 1
}

taildrop_valid_ipv4() {
  local rest="$1" part count=0
  case "$rest" in '' | *[!0-9.]*) return 1 ;; esac
  while :; do
    part=${rest%%.*}
    valid_number "$part" 0 255 || return 1
    count=$((count + 1))
    case "$rest" in *.*) rest=${rest#*.} ;; *) break ;; esac
  done
  [ "$count" -eq 4 ]
}

taildrop_sender_ready() {
  if module_disabled || migration_required || [ -f "$TS_DIR/migration-awaiting-enable" ]; then
    echo 'Enable the module and complete identity migration before sending files' >&2
    return 1
  fi
  daemon_running || { echo 'The owned Tailscale daemon must be running' >&2; return 1; }
}

taildrop_targets() {
  taildrop_sender_ready || return 1
  bounded "$TM_CLI_TIMEOUT" "$TAILSCALE_BIN" --socket="$SOCKET_FILE" file cp --targets
}

taildrop_send() {
  local target filename targets
  LC_ALL=C
  export LC_ALL
  taildrop_sender_ready || return 1
  if ! taildrop_read_header 15 || ! taildrop_valid_ipv4 "$TAILDROP_HEADER"; then
    echo 'A canonical eligible peer IPv4 line is required' >&2
    return 2
  fi
  target=$TAILDROP_HEADER
  taildrop_read_header 255 || { echo 'A safe filename line of at most 255 bytes is required' >&2; return 2; }
  filename=$TAILDROP_HEADER
  printf '%s\n' "$filename" | awk_command -v action=validate-filename -f "$SCRIPT_DIR/taildrop-filter.awk" || {
    echo 'Filename must be a UTF-8 basename without path separators or control characters' >&2; return 2;
  }
  # FileTargets is the official eligibility list, including offline peers. The
  # CLI checks eligibility again at transfer time and reports any later change.
  targets=$(bounded "$TM_CLI_TIMEOUT" "$TAILSCALE_BIN" --socket="$SOCKET_FILE" file cp --targets </dev/null) || return $?
  # awk owns $1. The requested IP has already been restricted to digits/dots.
  # shellcheck disable=SC2016
  printf '%s\n' "$targets" | awk_command -v target="$target" '
    $1 == target { found=1 }
    END { exit !found }
  ' || { echo 'Peer is not currently an eligible Taildrop target' >&2; return 2; }
  taildrop_sender_ready || return 1
  # Replace every controller shell so the caller owns and can terminate the
  # transfer PID directly. No lock, spool file, logger or background job lives
  # for the duration of the network transfer; the CLI exit status is unchanged.
  exec 9>&- 8>&-
  unset TM_LOCK_HELD
  exec "$TAILSCALE_BIN" --socket="$SOCKET_FILE" file cp "--name=$filename" - "$target:"
}

# Incoming transfers (patched engine): `debug watch-ipn` reports IncomingFiles
# about once per second while bytes arrive. --peer-patches=false identifies
# the background watcher's process record.
TAILDROP_WATCH_ARG=--peer-patches=false

incoming_running() { owned_alive "$INCOMING_PID" "$TAILSCALE_BIN" "$TAILDROP_WATCH_ARG"; }

incoming_stop() {
  stop_owned "$INCOMING_PID" "$TAILSCALE_BIN" "$TAILDROP_WATCH_ARG" || return 1
  stop_logger incoming
}

# Background watcher: wakes the companion for each incoming file and applies
# the mobile-data refusal. It exits with the daemon; recovery restarts it.
incoming_start() {
  incoming_running && return 0
  daemon_running || return 1
  launch_logged incoming "$INCOMING_PID" "$TAILSCALE_BIN" "$TAILDROP_WATCH_ARG" \
    "$TAILSCALE_BIN" --socket="$SOCKET_FILE" debug watch-ipn --peer-changes=false "$TAILDROP_WATCH_ARG"
}

# Companion progress stream (see taildrop-incoming.awk for the line format).
# The companion owns this process; it ends after the transfers do, or when the
# reader goes away and the next snapshot hits a closed pipe.
taildrop_incoming() {
  local fifo cli watchdog parser status shell=$$
  LC_ALL=C
  export LC_ALL
  taildrop_sender_ready || return 1
  fifo="$RUN_DIR/incoming-stream.$$"
  rm -f "$fifo"
  mkfifo -m 0600 "$fifo" || return 1
  "$TAILSCALE_BIN" --socket="$SOCKET_FILE" debug watch-ipn --peer-changes=false --peer-patches=false \
    > "$fifo" 2>/dev/null </dev/null &
  cli=$!
  # An idle watch-ipn never writes, so it would outlive a killed reader.
  (while kill -0 "$shell" 2>/dev/null; do sleep 5; done; kill "$cli" 2>/dev/null) </dev/null >/dev/null 2>&1 &
  watchdog=$!
  awk_command -v mode=stream -f "$SCRIPT_DIR/taildrop-filter.awk" -f "$SCRIPT_DIR/taildrop-incoming.awk" < "$fifo" &
  parser=$!
  # A background parser keeps `wait` interruptible, so TERM stops all three.
  # shellcheck disable=SC2064
  trap "kill $cli $watchdog $parser 2>/dev/null; rm -f '$fifo'; exit 143" HUP INT TERM PIPE
  wait "$parser"
  status=$?
  trap - HUP INT TERM PIPE
  kill "$cli" "$watchdog" 2>/dev/null
  rm -f "$fifo"
  wait "$cli" 2>/dev/null
  return "$status"
}

# Cancel an incoming transfer: delete its private-inbox partial
# ($TS_DIR/files/<dir>/<name>.<id>.partial); the patched daemon then aborts the
# copy. Only regular files directly inside real per-client directories match.
taildrop_cancel() {
  local name extra inbox="$TS_DIR/files" dir file id removed=1
  LC_ALL=C
  export LC_ALL
  IFS= read -r name || { echo 'A single file name line is required' >&2; return 2; }
  if IFS= read -r extra || [ -n "$extra" ]; then echo 'Only one file name is allowed' >&2; return 2; fi
  printf '%s\n' "$name" | awk_command -v action=validate-filename -f "$SCRIPT_DIR/taildrop-filter.awk" || {
    echo 'File name must be a UTF-8 basename without path separators or control characters' >&2; return 2;
  }
  [ -d "$inbox" ] && [ ! -L "$inbox" ] || return 1
  for dir in "$inbox"/*; do
    [ -d "$dir" ] && [ ! -L "$dir" ] || continue
    for file in "$dir/$name".*.partial; do
      [ -f "$file" ] && [ ! -L "$file" ] || continue
      # The client id has no dots, so "a" never matches "a.txt.<id>.partial".
      id=${file#"$dir/$name."}
      id=${id%.partial}
      case "$id" in '' | *[!A-Za-z0-9_-]*) continue ;; esac
      rm -f -- "$file" && removed=0
    done
  done
  [ "$removed" = 0 ] && log INFO 'Incoming Taildrop transfer cancelled'
  return "$removed"
}
