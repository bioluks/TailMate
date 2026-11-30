import json
import os
import shutil
import subprocess
import time
import unittest
from pathlib import Path
from test_runtime_behavior import RuntimeHarness


def notify(**fields):
    # Same layout as `tailscale debug watch-ipn` (json.MarshalIndent with tabs).
    return json.dumps(fields, indent='\t', ensure_ascii=False) + '\n'


def incoming(*files):
    return notify(IncomingFiles=[
        {'Name': name, 'Started': '2026-11-29T10:00:00Z', 'DeclaredSize': size,
         'Received': received} for name, received, size in files])


class TaildropIncomingTests(RuntimeHarness):
    def setUp(self):
        super().setUp()
        self.inbox = self.state / 'files'
        # Android runs these parsers with BusyBox (or toybox) awk, which hands
        # each line over as it arrives. Debian's mawk block-buffers pipe input.
        busybox = shutil.which('busybox')
        if busybox is None:
            self.skipTest('BusyBox is required for streaming awk input')
        # Only awk comes from BusyBox; other applets (flock) may be missing here.
        wrapper = self.bin / 'busybox'
        wrapper.write_text(f'#!/bin/sh\nif [ "$1" = awk ]; then exec {busybox} "$@"; fi\nexec "$@"\n')
        wrapper.chmod(0o755)
        self.env['TM_BUSYBOX'] = str(wrapper)

    def write_watch(self, *notifies):
        (self.root / 'watch-ipn.txt').write_text(''.join(notifies))

    def am_calls(self):
        path = self.root / 'am-calls'
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def wait_for_am(self, count, timeout=8):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            calls = self.am_calls()
            if len(calls) >= count:
                time.sleep(0.3)
                return self.am_calls()
            time.sleep(0.1)
        return self.am_calls()

    def action(self, action, stdin=''):
        return subprocess.run(['/bin/sh', str(self.service), action], input=stdin, env=self.env,
                              capture_output=True, text=True, timeout=15)

    def partial(self, directory, name):
        folder = self.inbox / directory
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / name
        path.write_bytes(b'partial')
        return path

    def test_stream_reports_snapshots_and_ends_after_transfers(self):
        self.write_watch(
            notify(Version='1.104.7'),
            incoming(('photo €.jpg', 100, 1000), ('../escape', 1, 2), ('bad\\name', 1, 2)),
            notify(Health={'Warnings': {}}),
            incoming(('photo €.jpg', 500, 1000), ('stream.bin', 7, -1)),
            notify(IncomingFiles=[]),
            incoming(('after.bin', 1, 2)),
        )
        self.start()

        result = self.action('taildrop-incoming')

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual('F\t100\t1000\t0\tphoto €.jpg\nT\n'
                         'F\t500\t1000\t0\tphoto €.jpg\nF\t7\t-1\t0\tstream.bin\nT\n'
                         'T\n', result.stdout)

    def test_stream_requires_the_owned_daemon(self):
        result = self.action('taildrop-incoming')
        self.assertNotEqual(0, result.returncode)
        self.assertEqual('', result.stdout)

    def test_cancel_removes_only_matching_regular_partials(self):
        target = self.partial('main-uid-1', 'big.bin.n123CNTRL.partial')
        other_dir = self.partial('peer-2', 'big.bin.n9.partial')
        longer = self.partial('main-uid-1', 'big.bin.txt.n123CNTRL.partial')
        finished = self.partial('main-uid-1', 'big.bin')
        outside = self.root / 'outside'
        outside.mkdir()
        (outside / 'big.bin.n5.partial').write_bytes(b'keep')
        (self.inbox / 'linked').symlink_to(outside)
        (self.inbox / 'main-uid-1' / 'big.bin.n7.partial').symlink_to(outside / 'big.bin.n5.partial')
        star = self.partial('main-uid-1', 'other.bin.n1.partial')

        result = self.action('taildrop-cancel', 'big.bin\n')

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertFalse(target.exists())
        self.assertFalse(other_dir.exists())
        self.assertTrue(longer.exists())
        self.assertTrue(finished.exists())
        self.assertTrue((outside / 'big.bin.n5.partial').exists())
        self.assertTrue((self.inbox / 'main-uid-1' / 'big.bin.n7.partial').is_symlink())
        self.assertEqual(1, self.action('taildrop-cancel', 'big.bin\n').returncode)
        self.assertEqual(1, self.action('taildrop-cancel', '*\n').returncode)
        self.assertTrue(star.exists())

    def test_cancel_rejects_unsafe_names(self):
        target = self.partial('main-uid-1', 'x.n1.partial')
        for name in ['../main-uid-1/x', 'a/b', '', '.', '..', 'x\nmore', 'tab\tname']:
            with self.subTest(name=name):
                result = self.action('taildrop-cancel', name + '\n')
                self.assertEqual(2, result.returncode, result.stderr)
        self.assertTrue(target.exists())

    def test_watcher_wakes_companion_for_new_and_continuing_files(self):
        self.write_watch(*[incoming(('movie.mkv', i * 100, 5000)) for i in range(1, 13)],
                         notify(IncomingFiles=[]))
        self.start()

        calls = self.wait_for_am(2)

        wakes = [call for call in calls if 'com.askingmeric.tailmate.INCOMING' in call]
        self.assertEqual(2, len(wakes), calls)
        self.assertEqual(['start-foreground-service', '--user', 'current', '-n',
                          'com.askingmeric.tailmate/.IncomingService', '-a',
                          'com.askingmeric.tailmate.INCOMING', '--es', 'filename', 'movie.mkv'],
                         wakes[0])
        self.assertFalse(any('REFUSED' in ' '.join(call) for call in calls))
        record = self.state / 'run/incoming.pid'
        self.assertTrue(record.exists())

    def test_watcher_quotes_hostile_names(self):
        name = "it's $(touch INJECTED) `x`.txt"
        self.write_watch(incoming((name, 1, 10)))
        self.start()

        calls = self.wait_for_am(1)

        self.assertEqual(name, calls[0][-1])

    def test_watcher_refuses_on_cellular_when_configured(self):
        (self.state / 'config/advanced.conf').write_text('taildropMobile=refuse\n')
        (self.root / 'cellular').touch()
        partial = self.partial('main-uid-1', 'big.bin.n123CNTRL.partial')
        self.write_watch(incoming(('big.bin', 100, 1000)), incoming(('big.bin', 200, 1000)))
        self.start()

        calls = self.wait_for_am(1)

        self.assertEqual([['broadcast', '--user', 'current', '--include-stopped-packages', '-n',
                           'com.askingmeric.tailmate/.ReceiveReceiver', '-a',
                           'com.askingmeric.tailmate.REFUSED', '--es', 'filename', 'big.bin']], calls)
        self.assertFalse(partial.exists())

    def test_watcher_accepts_on_wifi_even_when_refusing_mobile(self):
        (self.state / 'config/advanced.conf').write_text('taildropMobile=refuse\n')
        partial = self.partial('main-uid-1', 'big.bin.n123CNTRL.partial')
        self.write_watch(incoming(('big.bin', 100, 1000)))
        self.start()

        calls = self.wait_for_am(1)

        self.assertEqual(1, len(calls), calls)
        self.assertIn('com.askingmeric.tailmate.INCOMING', calls[0])
        self.assertTrue(partial.exists())

    def test_watcher_is_recovered_and_stopped_with_the_runtime(self):
        (self.root / 'watch-ipn-exit').touch()
        self.start()
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            calls = (self.root / 'watch-calls').read_text().splitlines() if (self.root / 'watch-calls').exists() else []
            if len(calls) >= 2:
                break
            time.sleep(0.2)
        self.assertGreaterEqual(len(calls), 2)
        self.assertIn('--peer-patches=false', json.loads(calls[0]))
        (self.root / 'watch-ipn-exit').unlink()
        record = self.state / 'run/incoming.pid'
        deadline = time.monotonic() + 10
        pid = None
        while time.monotonic() < deadline:
            try:
                candidate = int(record.read_text().splitlines()[0])
                if b'watch-ipn' in Path(f'/proc/{candidate}/cmdline').read_bytes():
                    time.sleep(1.5)
                    os.kill(candidate, 0)
                    pid = candidate
                    break
            except (OSError, ValueError, IndexError):
                pass
            time.sleep(0.2)
        self.assertIsNotNone(pid, 'watcher was not recovered')

        self.assertEqual(0, self.run_command('stop').returncode)

        self.assertFalse((self.state / 'run/incoming.pid').exists())
        with self.assertRaises(ProcessLookupError):
            os.kill(pid, 0)


if __name__ == '__main__':
    unittest.main()
