[![bioluks - TailMate](https://img.shields.io/static/v1?label=bioluks&message=TailMate&color=blue&logo=github)](https://github.com/bioluks/TailMate)
[![Build, Verify, and Release](https://github.com/bioluks/TailMate/actions/workflows/release.yml/badge.svg?branch=master)](https://github.com/bioluks/TailMate/actions/workflows/release.yml)
[![Total downloads](https://img.shields.io/github/downloads/bioluks/TailMate/total)](https://github.com/bioluks/TailMate/releases)
[![Latest stable release](https://img.shields.io/github/v/release/bioluks/TailMate?color=blue)](https://github.com/bioluks/TailMate/releases/latest)
[![Open issues](https://img.shields.io/github/issues/bioluks/TailMate)](https://github.com/bioluks/TailMate/issues)

# TailMate

Run a Tailscale-derived daemon on rooted Android without occupying Android's
VPN slot. TailMate (formerly KernelSU-Tailscaled) is a root module for
KernelSU, KernelSU-Next, Magisk and APatch. This fork extends the upstream
KernelSU-Tailscaled module with a native Android
companion, system-share integration, automatic Taildrop delivery, English/Chinese
interfaces, integrated Headscale sign-in, and lower-overhead supervision.

Download the [latest stable module and optional companion APK](https://github.com/bioluks/TailMate/releases/latest).
The module works on its own; the companion adds native controls and Android file
sharing using the same connection, without another VPN, daemon or login.

Independent Forgejo source and releases:
[GitScape](https://git.dreamscape.one/execd/TailMate).
For companion-only automatic updates, use the
[F-Droid repositories or Obtainium imports](docs/distribution/companion-updates.md).
These channels do not install or update the module.

## What This Fork Adds

Compared with the [WayneShao/KernelSU-Tailscaled](https://github.com/WayneShao/KernelSU-Tailscaled)
base, the changes extend everyday use, not just installation or bug fixes:

| Area | Added in this fork |
| --- | --- |
| **Native Android companion** | Optional Android 8.0+ app with module status, enable/disable, restart, logs, native module settings matching the WebUI, and the full local panel in-app or in the browser. No idle app polling, boot service or second Tailscale connection. |
| **Android file sharing** | Send one or multiple files from Files, Photos and other apps, or use the in-app document picker. A rounded device sheet keeps the source app visible behind a dimmed overlay. Tap to send immediately, or enable optional confirmation. Android 10+ Direct Share shortcuts expose eligible peers when Android chooses to show them. |
| **Transfer feedback** | Cancellable background sends with per-file sent/total bytes, current KB/s or MB/s, and a separate finalizing state. Files stream from granted content URIs without whole-file cache copies. Incoming files show a progress notification with Cancel as soon as they start, even when the app is closed; completed saves are reported separately. Incoming files can optionally be refused automatically on mobile data. |
| **Automatic Taildrop receiving** | Native-mode receiving into Downloads or a WebUI-selected shared-storage folder. One event-driven, supervised receiver; no periodic inbox scan. Duplicate names are preserved, failed saves remain queued, and folder changes restart only the receiver. Delivery works without the companion installed or running. |
| **English and Chinese interfaces** | English by default in both the WebUI and companion, with remembered Simplified Chinese selection. The WebUI has a language selector; the app has a dedicated Settings page, including send-confirmation and receive-notification controls. |
| **Integrated Headscale sign-in** | A custom control-server URL and explicit registration flow in the WebUI, with confirmation before switching servers. Uses upstream's existing Headscale support and retains other network preferences; no manual login command is needed for this flow. |
| **Lower idle supervisor overhead** | Fewer external process/property lookups, time-bounded status probes, less frequent Manager metadata work and no unchanged-description rewrites. Process recovery remains active even before login. The measured reduction is in supervisor CPU, not a claimed battery-life improvement. |
| **Live Tailscale DNS on/off switch** | Toggle Tailscale MagicDNS / CorpDNS acceptance directly in the WebUI or companion with one click, or via module commands (`enable-dns`, `disable-dns`, `toggle-dns`). Takes effect live without restarting the daemon or phone. On its own this only affects Tailscale itself, because Android does not hand tailnet DNS to apps. |
| **Opt-in system-wide DNS** | Redirects Android's port-53 queries to the Tailscale internal resolver so every app uses MagicDNS and the tailnet nameservers from the coordination server, without occupying the VPN slot. Off by default; owned netfilter chains are removed when the daemon stops or the module is removed. Advanced options limit it to the personal or the work profile, and leave the DNS of apps inside another VPN alone unless you choose to redirect it too. |
| **Companion release integration** | A separately installable, release-signed APK alongside universal, ARM64 and ARM module ZIPs. Release gates check APK signing, reproducible unsigned APK bytes and the exact four-asset release set. |

Usage and limits: [Taildrop](#taildrop-on-android),
[Android companion](#optional-android-companion),
[language and Headscale](#webui-language-and-headscale), and
[runtime behavior and CPU measurements](#runtime-and-configuration).
Headscale servers must advertise file sharing for Taildrop. Send progress counts
bytes passed to the CLI, not remote acknowledgements; success waits for CLI exit.

### The Upstream Foundation Is Retained

The KernelSU WebUI, native TUN mode, explicit userspace option, verified engine
updates without an Android reboot, isolated persistent state, serialized
lifecycle control, process-ownership checks, diagnostics, recoverable migration
and reproducible module ZIPs already come from the upstream KernelSU project.
They remain part of this version; they are not presented as new fork-only work.
Compared with the older [ryukora/Magisk-Tailscaled](https://github.com/ryukora/Magisk-Tailscaled)
line, this also means native TUN networking and integrated management rather
than its documented userspace/proxy-based, terminal-led setup.

Based on those projects, with upstream credits and licensing retained. Maintained
here by bioluks; not an official Tailscale, KernelSU, Magisk or APatch product.
The bundled engine is built from Tailscale 1.106.4 with small, reproducible
Android compatibility patches; it is not an unmodified official release binary.
The legacy Magisk-Tailscaled v1 update channel is retired. TailMate was named
KernelSU-Tailscaled (module ID `kernelsu-tailscaled`) until 3.6.0; see
[Coming from KernelSU-Tailscaled](#coming-from-kernelsu-tailscaled).

## Identity And Compatibility

| Item | Value |
| --- | --- |
| Module ID | `TailMate` |
| Source | [bioluks/TailMate](https://github.com/bioluks/TailMate) |
| Persistent data | `/data/adb/TailMate` |
| Companion package | `com.askingmeric.tailmate` |
| Predecessor ID | `kernelsu-tailscaled` (state `/data/adb/kernelsu-tailscaled`), handed over automatically |
| Legacy ID | `magisk-tailscaled` |
| Legacy data | `/data/adb/tailscale`, read only by explicit migration |
| Architectures | ARM and ARM64 |
| Managers | KernelSU and KernelSU-Next (verified on device); Magisk and APatch expected to work, not yet verified on device |

The combined ARM64 build has been exercised on a OnePlus 9 Pro (LE2123).
Earlier upstream testing also targeted OnePlus PKX110 and Xiaomi nezha. Host
tests and package validation do not establish broad Android, Magisk, APatch,
or userspace-tunnel compatibility. See the release notes and `docs/verification`
for actual results and remaining limits.

The compatibility engine handles kernels that reject optional strict-netlink
socket options by retrying only that read-only route connection without the
unsupported options. It also uses Android's system DNS resolver for control
connections and standalone CLI lookups. This is capability-based, not a kernel
version or device-name allowlist. No AFWall rules, copied main-table defaults,
fixed Wi-Fi interface names, SELinux disabling or `VpnService` are required.
Root/TUN permissions, supported ARM/ARM64 hardware and functioning Android
networking remain prerequisites; arbitrary kernels/ROMs are not guaranteed.

## Install And Activate

1. Obtain a ZIP from the [current release](https://github.com/bioluks/TailMate/releases/latest).
   The universal ZIP includes both architectures; an ARM64-only ZIP is also built.
2. Install the ZIP through your root manager (KernelSU/KernelSU-Next Manager,
   Magisk or APatch), or `ksud module install ZIP` on KernelSU.
   The installer verifies the complete bundle, switches the owned runtime, and
   publishes the WebUI and Action entrypoints. Existing module login and
   configuration are preserved. No post-install patch script is needed.
3. Installation starts the new runtime immediately unless an old login still
   requires explicit migration. No script requests or performs an Android reboot.
4. Open the module WebUI to sign in. Leave **Control server URL** blank for
   Tailscale, or enter your Headscale server URL. For an existing legacy identity,
   follow the migration below before signing in.

Hot installation switches scripts and binaries together and publishes the
complete Manager view from that same ZIP. Reopen an already-open WebUI to load
the new assets. The Tailscale service briefly restarts; Android does not.
The manager can still offer Reboot for its separate staged update. Check **Updates
→ Current runtime** and service health to distinguish a successful runtime switch
from a failed install. Automatic Manager staging cleanup waits for a tailnet
IPv4 address and verifies that the installed hooks and WebUI match the update.
**Apply staged runtime** switches only the runtime; routine ZIP installation
does not need that extra step.

Module versions embed the bundled engine: `4.2.1_tailscale1.106.4` bundles
Tailscale 1.106.4 with `versionCode=40200100`.

## Coming From KernelSU-Tailscaled

TailMate 4.0.0 is the renamed continuation of KernelSU-Tailscaled 3.x. The
module ID, data directory and companion package changed, so it installs as a new
module next to the old one. Install the TailMate ZIP over a running
KernelSU-Tailscaled; do not uninstall or delete anything first. The installer
automatically:

1. stops the old `kernelsu-tailscaled` module;
2. copies the node identity, settings and pending Taildrop files from
   `/data/adb/kernelsu-tailscaled` to `/data/adb/TailMate` (the old state is
   copied, not moved);
3. marks the old module for removal at the next reboot.

The node keeps its identity; no re-login is needed. The old companion app
(`io.github.bioluks.tailscaled`) does not work with TailMate and cannot be
updated in place: uninstall it and install the TailMate companion
(`com.askingmeric.tailmate`) from the same release. Existing installations keep
receiving update notices through the old update feed, which now points to
TailMate.

## WebUI Language And Headscale

The module WebUI defaults to **English**, regardless of your device language.
Use **Language → 简体中文** in any page header to switch to Simplified Chinese.
The choice is remembered in that WebView; if storage is disabled, it lasts only
for the current session. Raw engine diagnostics and log messages are not translated.

The bundled official Tailscale engine supports Headscale. Under **Sign in /
Headscale**, enter your server's base URL, for example
`https://headscale.example.com`, and choose **Connect / sign in**. Confirm the
server, then open the returned sign-in link and complete registration using your
Headscale server's instructions. Refresh status afterward. If the server is slow
to return a link, use **Open full panel** to finish signing in.

Leave the field blank to return to the official Tailscale service. Changing
servers can disconnect the current network and requires registration on the
selected server; do this locally, not through a Tailscale-only remote session.
The module must be enabled and its daemon running. Migration must be completed
and explicitly enabled first. The URL is saved in Tailscale's persistent
preferences, retaining hostname, DNS, route and other settings across restarts.
HTTPS is recommended. HTTP is accepted for private/test servers but is unencrypted.
Credentials, query parameters and fragments are not accepted in server URLs.

The equivalent root command reads one URL line from standard input:

```sh
printf '%s\n' 'https://headscale.example.com' | \
  sh /data/adb/modules/TailMate/control.sh login-server
```

Its JSON reply includes the selected `controlURL` and a registration `authURL`
(empty while pending). Treat the registration URL as sensitive; ordinary status
and log output continue to redact authentication URLs. No auth key is required
in the WebUI. See [Headscale client registration](https://headscale.net/stable/usage/connect/android/).

## Update The Tailscale Engine

The compatibility engine is delivered with the full module so standalone
official engine updates cannot silently remove required Android fixes.
**Tailscale engine update** in Details shows the bundled and upstream versions,
but download/apply controls are unavailable for compatibility builds. Install a
newer full module to update its engine; no Android reboot is normally required.

Previously downloaded engines are preserved on disk. A newer selected engine
causes installation of an older compatibility engine to be rejected before the
current runtime is stopped. Do not downgrade an engine against newer state.
See [engine provenance and reproducible builds](engine/README.md).

## Taildrop On Android

Taildrop works in native mode; switching to userspace networking is not required.
Received files are saved automatically to **`/sdcard/Download`** while the module
is running. In the WebUI, under **Taildrop**, set **Destination folder** and
choose **Save folder** to use another shared-storage folder. The module creates
the folder if needed and remembers it across service restarts and module updates.
Changing folders restarts only the receiver, not Tailscale or your connection.

One supervised `tailscale file get --loop --conflict=rename` process waits for
file-arrival notifications; no periodic retrieval command or inbox scan is added.
Existing files are never overwritten: duplicate names receive numbered suffixes.
If storage is unavailable, locked or full, files remain in the private inbox
under `/data/adb/TailMate/files/` until they can be retrieved. The
WebUI shows receiver availability; **Logs** includes the receiver's output.

While a file arrives, the module wakes the companion (if installed) with a
progress notification: name, received/total, percent and speed, plus **Cancel**.
Cancel deletes the partial file and the patched engine aborts that transfer
within about a second; the sender sees an error. The notification appears even
when the app is closed. With **Module settings → Advanced → Cancel incoming files
on mobile data**, transfers are refused automatically while the default network
is cellular (checked when a file starts and about every 10 seconds).

Choose a folder under `/sdcard/` or Android's `/storage/` shared storage, not a
private system directory. If delivery fails, select a writable folder and inspect
**Logs** before retrying. Do not run a second receiving CLI against the same
inbox while automatic delivery is active.

To send from the phone, use the module's CLI and socket:

```sh
TS=/data/adb/TailMate
"$TS/current/bin/tailscale" --socket="$TS/run/tailscaled.sock" \
  file cp /sdcard/Download/example.txt <peer-name-or-tailnet-ip>:
```

If you use Headscale instead of the official Tailscale service, your server must
advertise the file-sharing capability. For general Taildrop setup and usage, see
the [official documentation](https://tailscale.com/docs/features/taildrop).

## Optional Android Companion

Install the `TailMate-companion-*.apk` and matching module ZIP from
the same GitHub release. The companion requires Android 8.0 or newer.
Open **TailMate** and grant it root access in your root manager. The companion
uses the module's effective Tailscale engine, socket and existing login; it does
not create a VPN, second daemon or separate account connection.

- In Files, Photos or another app, select one or more files and choose
  **Share → TailMate → device**. A rounded bottom sheet keeps the
  source application visible behind a dimmed overlay. Tapping a device sends
  immediately by default; enable **Settings → Confirm before sending** for a
  separate review step. Alternatively use **Choose files to send** in the app.
  Plain text and URL shares are not converted into files. The picker lists the
  official Taildrop-eligible peers, including offline annotations; your server
  must advertise file sharing.
- Transfers stream directly from Android's granted content URI through the
  existing CLI, without copying a complete file to an app cache. The foreground
  notification is present only during an active send and offers **Cancel**.
  It shows per-file sent bytes, total size when known, and current KB/s or MB/s.
  Progress measures bytes supplied to the CLI, not remote acknowledgements;
  **Finalizing** waits for CLI completion before reporting success.
  Transfers continue when you leave the activity. Android 15+ limits background
  data-sync foreground services to six hours; a timeout cancels the send.
- Eligible devices are also published as Android 10+ sharing shortcuts when the
  device picker is loaded. Android controls whether and where Direct Share
  suggestions appear; the in-app picker always remains available.
- Native controls provide status, enable/disable, restart and logs.
  **Module settings** covers every module setting from the module WebUI:
  control server / Headscale sign-in, Taildrop folder, Tailscale DNS,
  system-wide DNS, runtime and engine updates, staged-runtime apply, diagnostic
  records and legacy migration, so the manager WebUI is not needed day to day.
- **Open full panel** starts the loopback panel when needed and opens it inside
  the app by default; back steps through the panel, then returns to the
  companion. **Settings → Open full panel in browser** uses the default browser
  instead. The in-app panel needs network access for the app: ROM per-app
  "Network access" switches block even `127.0.0.1`, and the panel then offers
  app settings, retry and the browser. Cleartext is permitted only to
  `127.0.0.1`; other links open externally.
- The companion defaults to English; **Settings → Language** remembers an
  explicit English or Simplified Chinese selection.
- **Settings → Receive notifications** opens Android's notification settings
  for optional completed-file notifications. Receiving and folder selection
  remain module-owned. Closing, force-stopping, denying notifications or
  uninstalling the companion does not stop automatic delivery. No app polling,
  boot service or second receiver runs. Notifications describe successful saves,
  not incoming-transfer progress.
- **Transfer history** on the landing page lists sent, received, failed and
  cancelled files with peer and time (newest 100, stored only in the app).
  Received files are recorded when the module saves them, even with
  notifications off. **Show all** has **Clear**; **Settings → Transfer
  history** (on by default) stops recording and offers to clear stored entries.

The APK is optional, separately installed, and never silently installed by the
module. It has no analytics, cloud service, auto-updater or broad storage access.
Keep the same APK signer for upgrades; branch CI debug APKs use a different key
and cannot replace the published release APK without uninstalling the app.

## Migrate An Existing Login

Existing TailMate installations install the current release normally and keep
their login state. KernelSU-Tailscaled installations are handed over
automatically; see [Coming from KernelSU-Tailscaled](#coming-from-kernelsu-tailscaled).

The old `magisk-tailscaled` ID is retired. Its `update.json` endpoint has been
removed; it does not offer an automatic cross-ID upgrade. The following is a
one-time procedure for retained legacy data, not a maintained v1 upgrade channel.

1. Stop the legacy Tailscale service explicitly, then disable the legacy module.
   Do not uninstall it with a legacy uninstall script that deletes its identity.
2. Invoke **Migrate legacy identity** in the new module or run its control entry
   with `migrate-legacy`. The module verifies that old/new daemons and watchers are
   stopped before proceeding.
3. Migration copies the identity and validated configuration; it never moves,
   deletes, replaces, or logs the legacy state. Existing destination identity or
   unrelated configuration is preserved and causes the operation to stop.
4. Enable the new module explicitly. Migration itself leaves it stopped, even
   across a subsequent boot. Existing hostname, DNS, route and exit preferences
   are retained. No duplicate identity should run in the old module concurrently.

An interrupted migration keeps a hash-checked journal. Repeating migration
resumes only matching transaction-owned data; changed destination content is
preserved for inspection. `migration-status` distinguishes incomplete migration,
awaiting enable, existing destination, and absent legacy state.

## Runtime And Configuration

Persistent identity, configuration and logs are separate from manager files.
Complete checked generations live under `releases/`; `current` selects the active
generation and `previous` records the prior one. Activation rejects engine
downgrades. Failed activation can automatically restore a prior generation only
when its engine version is identical; arbitrary state-format rollback is not
promised. Generations are retained for diagnosis, not automatically pruned.

`config/module.conf` is parsed as data, never sourced as shell code:

```ini
MODE=native
TUN_NAME=tailscale0
TAILSCALE_PORT=41641
WEB_LISTEN=127.0.0.1:8088
SOCKS_LISTEN=127.0.0.1:1055
CONTROL_PROXY=
DEVICE_HOSTNAME=
SUPERVISOR_INTERVAL=5
RESTART_BACKOFF_MAX=60
TAILDROP_DIR=/sdcard/Download
```

Native mode is explicit. Userspace mode requires the bundled helper and is never
silently selected after an interface failure. An optional loopback HTTP/SOCKS5
`CONTROL_PROXY` affects control-plane requests, not direct WireGuard traffic.
No script edits another module's firewall, proxy, DNS, or ZeroTier
configuration; the opt-in system-DNS redirect owns only this module's chains.

System-wide DNS is opt-in and owned by this module. `enable-system-dns`
redirects other processes' TCP/UDP port 53 to the tailnet nameservers
delivered by the coordination server, source-NATing queries to the node's
tailnet address (tailnet resolvers ignore carrier CGNAT sources), so every app
gets MagicDNS and the tailnet DNS without a VPN slot. `tailscaled`'s own
traffic is excluded by Tailscale's socket mark (`0x80000/0xff0000`), because
Android's `netd` resolver itself runs as root and cannot be excluded by uid.
Loopback and the resolver itself are excluded; LAN, carrier and public
resolvers are overridden, which is the point of enabling it.
IPv6 uses NAT when the kernel supports it and otherwise rejects port 53 so
queries fall back to IPv4. Android Private DNS in **Automatic** mode is
compatible (it falls back to port 53 when the resolver lacks DoT), but a
**specific provider** (strict DoT) bypasses the redirect; the status reports
this as `private-dns-strict` and `private-dns-off` switches it off on explicit
request. Apps with built-in DoH bypass the redirect. Rules are removed when the
daemon stops, the feature is disabled, or the module is uninstalled, and nothing
is touched while the feature is off. Other DNS modules are never modified; when
one has its own port-53 chain, `system-dns-other-module` names the chain, the
boot script or module creating it, its rules, and whether it is active.

**Advanced** (WebUI and companion, also `set-advanced` with `key=value` on
stdin) changes how the redirect applies. **DNS scope** limits it to the personal
profile (`dnsScope=personal`, the work profile keeps Android's DNS) or to the
work profile only (`dnsScope=work`); queries are matched by the Android user's
uid range. **Redirect DNS inside other VPNs** is off by default
(`dnsVpn=skip`): queries Android routes into another VPN (`tun*`, `ipsec*`) keep
that VPN's DNS, so tailnet names resolve there only if that VPN's DNS server is
your tailnet resolver. A tailnet resolver such as `100.64.0.6` is a private
address, so a VPN app must let you set a custom DNS server for that to work;
redirecting anyway (`dnsVpn=redirect`) usually breaks lookups inside the VPN.
These options can conflict with firewalls or scripts that change the same rules.

**Resolver outages.** With the redirect on, every app depends on the tailnet
resolver. If it stops answering (tailnet down, resolver host offline), lookups
would fail while other traffic still works. By default (`dnsOutage=fallback`)
the supervisor probes the resolver about every 15 seconds; after two failed
probes in a row it lifts the redirect, so apps use Android's DNS, and reports
`system-dns-fallback`. Once the resolver answers again the redirect is restored
automatically. **Keep redirecting DNS when the tailnet resolver is down**
(`dnsOutage=block`) keeps the redirect in place instead: no query leaves the
tailnet, and DNS fails until the resolver is back.

Fresh identities initialize a hostname from the Android device name, falling
back to product/model, and begin with DNS/subnet acceptance and exit routing off.
Before first authentication these upstream preferences are memory-only; the
module reapplies defaults once per daemon generation until a profile persists.
Persisted, logged-out and migrated identities retain their preferences. The
dashboard prefers the control-plane DNS name so admin-console renaming appears.

The status contract reports lifecycle, owned processes, real native interface
and applicable routes, upstream health warnings, preferences, and active/staged
versions separately. An API timeout or missing interface is not reported healthy.
These local checks do not prove end-to-end peer reachability.
If process identity checks disagree while the recorded process is still alive,
the controller retains its record and socket and blocks replacement. It does
not treat an inconclusive ownership check as proof that the process exited.

The supervisor checks owned processes every `SUPERVISOR_INTERVAL` seconds
(default: five), including while logged out so the daemon and login panel can
recover. It does not poll authentication, peer routes, or network health in this
loop; detailed diagnostics run when requested. Manager descriptions and pending
hot-install finalization refresh about once a minute, not every health pass.
Descriptions have no ticking clock and unchanged content is not rewritten.
IPv4 queries are time-bounded and skipped when the service is not running or
its socket is missing. Native mode does not mean kernel WireGuard: Tailscale
still handles encryption in its userspace daemon.

On-device idle profiling (Android mksh, five-second supervision, real logged-out
daemon and panel in isolated state/ports) measured supervisor plus child CPU
at 7.73 CPU-seconds per 60.43 seconds before, versus 0.42/60.64 and 0.40/60.38
after: about 95% less supervisor CPU. The daemon used userspace networking to
avoid changing the active TUN; the supervisor used the native process-check
branch. Both fixed samples left Manager metadata unchanged, and killing the
isolated panel exercised successful HTTP recovery while still logged out.
This is CPU evidence, not a screen-off battery-life or tunnel-mode benchmark.

```text
/data/adb/modules/TailMate/control.sh
  {enable|disable|toggle|start|stop|restart|status|status-json|logs|
   web-restart|diagnostics|migration-status|migrate-legacy|apply-staged|login-server}
```

The WebUI invokes only a fixed command allowlist; `login-server` additionally
accepts one validated HTTP/HTTPS base URL on stdin. The full official panel binds
to IPv4 loopback. Log output is size-bounded and redacts keys, login URLs and proxy
credentials. Treat any diagnostics as potentially containing device/network names.
Uninstall stops owned processes but preserves module data. To intentionally
discard a login, stop/uninstall the module first, then manually remove its
isolated data directory. Legacy data is a separate ownership domain and is never
purged by this module.

## Development And Distribution

```bash
python3 -m unittest discover -s tests -v
cd webroot-src
npm ci
npm run typecheck
npm test
npm run build
cd ..
python3 scripts/build_engine.py  # Go 1.27.4 on Linux; output must match engine/engine-build.json
sh scripts/build-release.sh --output dist
```

Run process/lifecycle behavior tests on Linux or WSL; Windows-only unit tests skip
those tests. Packages normalize LF, ordering, timestamps and executable modes.
Binary payload manifests and architecture-specific installed-bundle manifests are
verified independently. CI rebuilds all ZIPs twice and compares their bytes.
The engine binaries are not committed: the recipe verifies upstream source and
patches, builds them, and must reproduce the committed lock
(`engine/engine-build.json`) byte for byte. CI runs Linux engine regressions and
builds the engines from source for every package. See
[the engine build contract](engine/README.md).

The default `master` branch and feature branches build
artifacts without publishing. `v<major>.*-*` tags publish as prereleases; stable tags
additionally require `STABLE_RELEASE_APPROVED=true` and
the `source-release` environment. Enable repository release immutability before
tag publication, then set `SOURCE_IMMUTABILITY_CONFIRMED=true` after checking the
setting with an administrator account. `GITHUB_TOKEN` cannot read that admin-only
setting; an optional, narrowly scoped `SOURCE_RELEASE_READ_TOKEN` enables a live
preflight instead. This configuration acknowledgement does not replace the
post-publication check: the workflow fails unless the actual release is immutable
and all assets pass GitHub's release attestation verification.

Tag builds call `publish-source.yml`. Its manual entry can resume publication
using the original tag and build run ID without rebuilding packages or moving
the tag. It verifies the successful build's commit and all existing draft assets
before publishing; already published immutable assets are verified, not replaced.

Project releases are available independently on
[GitHub](https://github.com/bioluks/TailMate/releases) and
[GitScape](https://git.dreamscape.one/execd/TailMate/releases).
Neither Forgejo repository is a mirror; source changes and accepted releases are
published explicitly. Companion F-Droid channels refresh stable APKs from their
own host. See [update channels and maintenance](docs/distribution/companion-updates.md).
TailMate is not submitted to the KernelSU module store; release builds publish
only to the GitHub and Forgejo releases above.

## Credits And License

- [Tailscale](https://github.com/tailscale/tailscale): official daemon and CLI.
- [KernelSU](https://github.com/tiann/KernelSU): root manager and WebUI bridge.
- [WayneShao/KernelSU-Tailscaled](https://github.com/WayneShao/KernelSU-Tailscaled):
  upstream module, lifecycle implementation and retained release tooling.
  TailMate continues this project's fork, formerly published as
  bioluks/KernelSU-Tailscaled.
- [hev-socks5-tunnel](https://github.com/heiher/hev-socks5-tunnel) (MIT): userspace helper.
- [ryukora/Magisk-Tailscaled](https://github.com/ryukora/Magisk-Tailscaled),
  ANASFANANI, and prior contributors: original module and retained history.

See [LICENSE](LICENSE), [NOTICE](NOTICE), and `webroot/licenses` for license texts.
