# Incoming Taildrop progress from `tailscale debug watch-ipn` (tab-indented
# JSON Notify objects). Loaded after taildrop-filter.awk for its validation and
# quoting helpers. Plain POSIX awk: toybox and BusyBox lack gawk extensions.
#
# mode=stream: one snapshot per Notify carrying IncomingFiles:
#   F<TAB>received<TAB>declared or -1<TAB>done 0|1<TAB>name ... then T
#   Exits after an empty snapshot that follows a non-empty one.
# mode=watch: wakes the companion for new and continuing transfers and, when
#   advanced taildropMobile=refuse and the default network is cellular,
#   cancels them. Non-JSON lines fall through to the log filter.

# Go's encoder escapes only these in valid basenames; anything else is dropped.
function incoming_string(raw,    out,c) {
    if (raw !~ /^".*"$/) return ""
    raw = substr(raw, 2, length(raw) - 2)
    out = ""
    while (raw != "") {
        c = substr(raw, 1, 1)
        if (c == "\"") return ""
        if (c != "\\") { out = out c; raw = substr(raw, 2); continue }
        c = substr(raw, 2, 1)
        if (c == "\"") { out = out "\""; raw = substr(raw, 3) }
        else if (substr(raw, 2, 5) == "u0026") { out = out "&"; raw = substr(raw, 7) }
        else if (substr(raw, 2, 5) == "u003c") { out = out "<"; raw = substr(raw, 7) }
        else if (substr(raw, 2, 5) == "u003e") { out = out ">"; raw = substr(raw, 7) }
        else return ""
    }
    return out
}
function incoming_value(line) {
    sub(/^[\t ]*"[A-Za-z]+":[\t ]*/, "", line)
    sub(/,$/, "", line)
    return line
}
function incoming_shell_prefix() {
    return (incoming_busybox != "" ? taildrop_quote(incoming_busybox) " " : "") "timeout -s KILL 3 "
}
function incoming_am(kind, name,    command) {
    command = incoming_shell_prefix() "am "
    if (kind == "INCOMING")
        command = command "start-foreground-service --user current -n com.askingmeric.tailmate/.IncomingService"
    else
        command = command "broadcast --user current --include-stopped-packages -n com.askingmeric.tailmate/.ReceiveReceiver"
    command = command " -a com.askingmeric.tailmate." kind " --es filename " taildrop_quote(name)
    system(command " </dev/null >/dev/null 2>&1")
}
function incoming_refusing(    line,result) {
    result = 0
    if (incoming_advanced == "") return 0
    while ((getline line < incoming_advanced) > 0)
        if (line == "taildropMobile=refuse") result = 1
        else if (line == "taildropMobile=allow") result = 0
    close(incoming_advanced)
    return result
}
# dumpsys connectivity: "Active default network: N" and one NetworkAgentInfo
# line per network, e.g. NetworkAgentInfo{network{N} ... ni{MOBILE[LTE] ...
# Unknown output is treated as not cellular.
function incoming_cellular(    command,line,active,id,at,mobile) {
    command = incoming_shell_prefix() "dumpsys connectivity 2>/dev/null"
    active = ""
    while ((command | getline line) > 0) {
        if (active == "" && (at = index(line, "Active default network: ")) > 0) {
            active = substr(line, at + 24)
            sub(/[^0-9].*$/, "", active)
        }
        if ((at = index(line, "NetworkAgentInfo{network{")) > 0) {
            id = substr(line, at + 25)
            sub(/[^0-9].*$/, "", id)
            if (id != "" && index(line, "ni{MOBILE") > 0) mobile[id] = 1
        }
    }
    close(command)
    return active != "" && (active in mobile)
}
function incoming_cancel(name,    command) {
    command = "printf '%s\\n' " taildrop_quote(name) " | " taildrop_quote(incoming_shell) " " \
        taildrop_quote(incoming_service) " taildrop-cancel >/dev/null 2>&1"
    return system(command) == 0
}
function incoming_entry() {
    if (entry_name == "" || !taildrop_basename(entry_name)) return
    if (entry_received !~ /^[0-9]+$/) entry_received = 0
    if (entry_declared !~ /^-?[0-9]+$/) entry_declared = -1
    files++
    file_name[files] = entry_name
    file_received[files] = entry_received
    file_declared[files] = entry_declared
    file_done[files] = entry_done
}
function incoming_watch(    i,name,refuse,checked,present,stale,gone) {
    notifies++
    checked = 0
    for (i = 1; i <= files; i++) {
        name = file_name[i]
        present[name] = 1
        if (file_done[i]) continue
        if (!(name in seen)) {
            seen[name] = 1
            last_wake[name] = last_check[name] = -1000
        }
        if (name in refused) continue
        if (notifies - last_check[name] >= 10) {
            last_check[name] = notifies
            if (!checked) { refuse = incoming_refusing() && incoming_cellular(); checked = 1 }
            if (refuse && incoming_cancel(name)) {
                refused[name] = 1
                incoming_am("REFUSED", name)
                continue
            }
        }
        if (notifies - last_wake[name] >= 10) {
            last_wake[name] = notifies
            incoming_am("INCOMING", name)
        }
    }
    # A finished, cancelled or failed transfer may start again under its name.
    gone = 0
    for (name in seen) if (!(name in present)) stale[++gone] = name
    for (i = 1; i <= gone; i++) { delete seen[stale[i]]; delete refused[stale[i]]; delete stale[i] }
}
function incoming_snapshot(    i) {
    if (mode == "stream") {
        for (i = 1; i <= files; i++)
            printf "F\t%s\t%s\t%d\t%s\n", file_received[i], file_declared[i], file_done[i], file_name[i]
        print "T"
        fflush()
        if (files == 0 && active) exit 0
        if (files > 0) active = 1
    } else incoming_watch()
}
/^\{$/ { in_notify = 1; has_files = in_files = in_entry = files = 0 }
in_notify && /^\t"IncomingFiles": \[\],?$/ { has_files = 1 }
in_notify && /^\t"IncomingFiles": \[$/ { has_files = in_files = 1 }
in_files && /^\t\t\{$/ { in_entry = 1; entry_name = ""; entry_received = 0; entry_declared = -1; entry_done = 0 }
in_entry && /^\t\t\t"Name": / { entry_name = incoming_string(incoming_value($0)) }
in_entry && /^\t\t\t"Received": / { entry_received = incoming_value($0) }
in_entry && /^\t\t\t"DeclaredSize": / { entry_declared = incoming_value($0) }
in_entry && /^\t\t\t"Done": / { entry_done = (incoming_value($0) == "true") }
in_entry && /^\t\t\},?$/ { in_entry = 0; incoming_entry() }
in_files && /^\t\],?$/ { in_files = 0 }
/^\}$/ {
    if (in_notify && has_files) incoming_snapshot()
    in_notify = has_files = in_files = in_entry = 0
}
# The Notify stream is not logged; only CLI diagnostics ("Connected.") are.
mode == "watch" && (/^\t/ || /^[{}]$/) { next }
