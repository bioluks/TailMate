import json
import shutil
import subprocess
import time
import unittest
from test_runtime_behavior import ROOT, RuntimeHarness

class SystemDnsTests(RuntimeHarness):
    def setUp(self):
        super().setUp()
        for name in ('iptables', 'ip6tables', 'nslookup'):
            shutil.copy(ROOT / 'tests/runtime/fake_netfilter.py', self.bin / name)
            (self.bin / name).chmod(0o755)
        self.env['FAKE_NETFILTER_ROOT'] = str(self.root)
        self.netfilter_state = self.root / 'netfilter.json'

    def netfilter(self):
        if not self.netfilter_state.exists():
            return {}
        return json.loads(self.netfilter_state.read_text())

    def rules(self, table='nat', chain='TM_SYSDNS'):
        return self.netfilter().get(table, {}).get(chain, [])

    def jumps(self, table='nat'):
        return self.netfilter().get(table, {}).get('OUTPUT', [])

    def assert_absent(self):
        self.assertEqual([], self.rules())
        self.assertEqual([], self.rules('filter', 'TM_SYSDNS6'))
        self.assertFalse(any('TM_SYSDNS' in rule for rule in self.jumps()))
        self.assertFalse(any('TM_SYSDNS' in rule for rule in self.jumps('filter')))

    def preload_netfilter(self, state):
        self.netfilter_state.write_text(json.dumps(state))

    @staticmethod
    def dns_state(status):
        return status['systemDns']['enabled'], status['systemDns']['applied']

    def test_system_dns_is_opt_in_by_default(self):
        self.start()

        status = self.status()

        self.assertEqual((False, False), self.dns_state(status))
        self.assert_absent()
        self.assertFalse((self.state / 'system-dns-enabled').exists())

    def test_system_dns_requires_a_working_resolver_probe(self):
        self.start()
        (self.root / 'dns-probe-fail').touch()

        result = self.run_command('enable-system-dns')

        self.assertNotEqual(0, result.returncode)
        self.assertIn('probe', result.stderr)
        self.assert_absent()
        self.assertFalse((self.state / 'system-dns-enabled').exists())

    def test_enable_applies_owned_chains_and_disable_removes_them(self):
        self.start()

        result = self.run_command('enable-system-dns')
        self.assertEqual(0, result.returncode, result.stderr)

        chain = self.rules()
        self.assertIn('100.64.0.6:53', ' '.join(chain))
        self.assertTrue(any('--mark 0x80000/0xff0000' in rule for rule in chain))
        self.assertTrue(any('127.0.0.0/8 -j RETURN' in rule for rule in chain))
        self.assertTrue(any('-p udp' in rule and '--dport 53' in rule and '-j SNAT' in rule
                            and '--to-source 100.100.1.1' in rule for rule in self.rules('nat', 'POSTROUTING')))
        self.assertTrue(any('-p tcp' in rule and '--dport 53' in rule and '-j SNAT' in rule
                            and '--to-source 100.100.1.1' in rule for rule in self.rules('nat', 'POSTROUTING')))
        self.assertFalse(any('192.168.0.0/16' in rule for rule in chain))
        jumps = self.jumps()
        self.assertEqual(1, jumps.count('-p udp --dport 53 -j TM_SYSDNS'))
        self.assertEqual(1, jumps.count('-p tcp --dport 53 -j TM_SYSDNS'))
        self.assertTrue((self.state / 'system-dns-enabled').exists())
        status = self.status()
        self.assertEqual((True, True), self.dns_state(status))
        codes = {item['code']: item['severity'] for item in status['diagnostics']}
        self.assertEqual('info', codes['system-dns-active'])

        result = self.run_command('disable-system-dns')
        self.assertEqual(0, result.returncode, result.stderr)
        self.assert_absent()
        self.assertFalse((self.state / 'system-dns-enabled').exists())
        self.assertEqual((False, False), self.dns_state(self.status()))

    def test_enable_is_idempotent_and_sets_accept_dns(self):
        (self.root / 'prefs.json').write_text(json.dumps({'Hostname': '', 'CorpDNS': False}))
        self.start()

        for _ in range(2):
            result = self.run_command('enable-system-dns')
            self.assertEqual(0, result.returncode, result.stderr)

        jumps = self.jumps()
        self.assertEqual(1, jumps.count('-p udp --dport 53 -j TM_SYSDNS'))
        self.assertEqual(1, jumps.count('-p tcp --dport 53 -j TM_SYSDNS'))
        prefs = json.loads((self.root / 'prefs.json').read_text())
        self.assertTrue(prefs['CorpDNS'])

    def test_stopping_the_daemon_removes_rules_and_restart_reapplies(self):
        self.start()
        self.assertEqual(0, self.run_command('enable-system-dns').returncode)
        self.assertTrue(self.rules())

        self.assertEqual(0, self.run_command('stop').returncode)
        self.assert_absent()
        self.assertTrue((self.state / 'system-dns-enabled').exists())
        self.assertEqual((True, False), self.dns_state(self.status()))
        codes = {item['code']: item['severity'] for item in self.status()['diagnostics']}
        self.assertEqual('warning', codes['system-dns-inactive'])

        self.start()
        self.assertTrue(self.rules())
        self.assertEqual((True, True), self.dns_state(self.status()))

    def test_ipv6_without_nat_rejects_port_53_instead_of_leaking(self):
        self.env['FAKE_IP6TABLES_NO_NAT'] = '1'
        self.start()

        result = self.run_command('enable-system-dns')

        self.assertEqual(0, result.returncode, result.stderr)
        chain6 = self.rules('filter', 'TM_SYSDNS6')
        self.assertTrue(any('REJECT' in rule and 'icmp6-port-unreachable' in rule for rule in chain6))
        self.assertTrue(any('REJECT' in rule and 'tcp-reset' in rule for rule in chain6))
        jumps6 = self.jumps('filter')
        self.assertIn('-p udp --dport 53 -j TM_SYSDNS6', jumps6)
        self.assertIn('-p tcp --dport 53 -j TM_SYSDNS6', jumps6)
        self.assertEqual([], self.rules('nat', 'TM_SYSDNS6'))
        self.assertTrue(self.rules())

    def test_enable_refuses_active_foreign_dns_redirect(self):
        self.preload_netfilter({'nat': {
            'OUTPUT': ['-p udp --dport 53 -j TS_DNS_ENFORCE'],
            'TS_DNS_ENFORCE': ['-p udp --dport 53 -j DNAT --to-destination 100.64.0.3:53'],
        }})
        self.start()

        result = self.run_command('enable-system-dns')

        self.assertNotEqual(0, result.returncode)
        self.assertIn('Another DNS redirect', result.stderr)
        self.assert_absent()
        self.assertFalse((self.state / 'system-dns-enabled').exists())

    def test_enable_requires_magicdns_answers_from_the_resolver(self):
        (self.root / 'dns-self-fail').touch()
        self.start()

        result = self.run_command('enable-system-dns')

        self.assertNotEqual(0, result.returncode)
        self.assertIn('probe', result.stderr)
        self.assert_absent()
        self.assertFalse((self.state / 'system-dns-enabled').exists())

    def test_resolver_change_reapplies_on_daemon_restart(self):
        self.start()
        self.assertEqual(0, self.run_command('enable-system-dns').returncode)
        (self.root / 'dns-status.json').write_text(json.dumps({
            'Resolvers': [{'Addr': '100.64.0.9'}],
            'CurrentTailnet': {'MagicDNSEnabled': True, 'MagicDNSSuffix': 'lan',
                               'SelfDNSName': 'phone.lan'},
        }))

        self.assertEqual(0, self.run_command('restart').returncode)

        chain = self.rules()
        self.assertIn('100.64.0.9:53', ' '.join(chain))
        self.assertFalse(any('100.64.0.6' in rule for rule in chain))
        self.assertTrue(any('-d 100.64.0.9' in rule and 'SNAT' in rule
                            for rule in self.rules('nat', 'POSTROUTING')))

    def test_dormant_foreign_dns_chain_is_reported_with_owner_and_rules(self):
        self.preload_netfilter({'nat': {
            'TS_DNS_ENFORCE': ['-p udp --dport 53 -j DNAT --to-destination 100.64.0.3:53'],
        }})
        service_d = self.root / 'adb/service.d'
        service_d.mkdir(parents=True)
        (service_d / 'afwall-chains.sh').write_text('iptables -t nat -N TS_DNS_ENFORCE\n')
        self.env['TM_ADB_ROOT'] = str(self.root / 'adb')
        self.start()

        result = self.run_command('enable-system-dns')
        self.assertEqual(0, result.returncode, result.stderr)

        found = {item['code']: item for item in self.status()['diagnostics']}
        warning = found['system-dns-other-module']
        self.assertEqual('warning', warning['severity'])
        self.assertIn('Chain TS_DNS_ENFORCE: dormant', warning['detail'])
        self.assertIn('created by ' + str(service_d / 'afwall-chains.sh'), warning['detail'])
        self.assertIn('--to-destination 100.64.0.3:53', warning['detail'])

    def test_strict_private_dns_is_flagged_and_can_be_switched_off(self):
        (self.root / 'private_dns_mode').write_text('hostname')
        (self.root / 'private_dns_specifier').write_text('dns.google')
        self.start()
        self.assertEqual(0, self.run_command('enable-system-dns').returncode)

        status = self.status()
        self.assertEqual('hostname', status['systemDns']['privateDns'])
        found = {item['code']: item for item in status['diagnostics']}
        self.assertIn('dns.google', found['private-dns-strict']['message'])

        result = self.run_command('private-dns-off')
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual('off', (self.root / 'private_dns_mode').read_text())
        status = self.status()
        self.assertEqual('off', status['systemDns']['privateDns'])
        self.assertNotIn('private-dns-strict', {item['code'] for item in status['diagnostics']})

    def test_opportunistic_private_dns_is_not_flagged(self):
        # Automatic mode falls back to port 53 for resolvers without DoT, so it is compatible.
        self.start()
        self.assertEqual(0, self.run_command('enable-system-dns').returncode)
        status = self.status()
        self.assertEqual('opportunistic', status['systemDns']['privateDns'])
        self.assertNotIn('private-dns-strict', {item['code'] for item in status['diagnostics']})

    def set_advanced(self, line):
        return subprocess.run(['/bin/sh', str(self.service), 'set-advanced'], input=line + '\n',
                              env=self.env, capture_output=True, text=True, timeout=15)

    def maintain(self):
        # What supervisor maintenance runs every 60 s, under the control lock.
        # The running supervisor may hold that lock briefly; wait like it would.
        return subprocess.run(['/bin/sh', '-c', '. "$BUNDLE_DIR/tailscale/scripts/common.sh"; '
                               '. "$BUNDLE_DIR/tailscale/scripts/system-dns.sh"; '
                               'with_control_lock system_dns_sync'],
                              env=dict(self.env, TM_LOCK_TIMEOUT='10'), capture_output=True, text=True, timeout=20)

    def watch(self, failures):
        # One resolver-watch pass as the supervisor runs it; returns the exit status.
        return subprocess.run(['/bin/sh', '-c', '. "$BUNDLE_DIR/tailscale/scripts/common.sh"; '
                               '. "$BUNDLE_DIR/tailscale/scripts/system-dns.sh"; '
                               f'with_control_lock system_dns_watch {failures}'],
                              env=dict(self.env, TM_LOCK_TIMEOUT='10'), capture_output=True, text=True,
                              timeout=20).returncode

    def fake_interface(self, name, flags='0x1091'):
        net = self.root / 'sys-net'
        (net / name).mkdir(parents=True, exist_ok=True)
        (net / name / 'flags').write_text(flags + '\n')
        self.env['TM_SYSFS_NET'] = str(net)

    def test_advanced_defaults_are_reported(self):
        self.start()
        status = self.status()
        self.assertEqual({'dnsScope': 'all', 'dnsVpn': 'skip', 'dnsOutage': 'fallback', 'taildropMobile': 'allow',
                          'workProfile': False}, status['advanced'])
        self.assertFalse(status['systemDns']['fallback'])
        self.assertEqual('100.64.0.6', status['systemDns']['target'])
        self.assertTrue(status['systemDns']['privateResolver'])
        self.assertIsNone(status['systemDns']['vpn'])
        self.assertEqual(2, status['schemaVersion'])

    def test_set_advanced_validates_and_persists_privately(self):
        for line in ['dnsScope=everyone', 'dnsVpn=', 'unknown=1', 'dnsScope', 'taildropMobile=refuse\nx=1',
                     'dnsScope=all;touch /tmp/INJECTED', 'dnsOutage=ignore']:
            with self.subTest(line=line):
                self.assertEqual(2, self.set_advanced(line).returncode)
        self.assertFalse((self.state / 'config/advanced.conf').exists())
        for line in ['dnsScope=work', 'dnsVpn=redirect', 'taildropMobile=refuse', 'dnsScope=personal', 'dnsOutage=block']:
            result = self.set_advanced(line)
            self.assertEqual(0, result.returncode, result.stderr)
            self.assertEqual('Saved\n', result.stdout)
        stored = self.state / 'config/advanced.conf'
        self.assertEqual(['dnsVpn=redirect', 'taildropMobile=refuse', 'dnsScope=personal', 'dnsOutage=block'],
                         stored.read_text().splitlines())
        self.assertEqual(0o600, stored.stat().st_mode & 0o777)
        self.assertNotIn('dnsScope', (self.state / 'config/module.conf').read_text())
        (self.root / 'work-profile').touch()
        self.start()
        self.assertEqual({'dnsScope': 'personal', 'dnsVpn': 'redirect', 'dnsOutage': 'block', 'taildropMobile': 'refuse',
                          'workProfile': True}, self.status()['advanced'])

    def test_malformed_advanced_file_falls_back_to_defaults(self):
        (self.state / 'config/advanced.conf').write_text('garbage\ndnsScope=nope\n$(id)=1\ndnsVpn=redirect\n')
        self.start()
        advanced = self.status()['advanced']
        self.assertEqual('all', advanced['dnsScope'])
        self.assertEqual('redirect', advanced['dnsVpn'])

    def test_vpn_traffic_is_skipped_by_default_in_both_families(self):
        self.env['FAKE_IP6TABLES_NO_NAT'] = '1'
        self.start()
        self.assertEqual(0, self.run_command('enable-system-dns').returncode)

        for chain in (self.rules(), self.rules('filter', 'TM_SYSDNS6')):
            self.assertIn('-o tun+ -j RETURN', chain)
            self.assertIn('-o ipsec+ -j RETURN', chain)
            first_redirect = min(i for i, rule in enumerate(chain) if 'DNAT' in rule or 'REJECT' in rule)
            self.assertLess(chain.index('-o tun+ -j RETURN'), first_redirect)

        result = self.set_advanced('dnsVpn=redirect')
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertFalse(any('tun+' in rule or 'ipsec+' in rule for rule in self.rules()))
        self.assertFalse(any('tun+' in rule for rule in self.rules('filter', 'TM_SYSDNS6')))
        self.assertTrue(self.status()['systemDns']['applied'])

    def test_vpn_diagnostics_follow_mode_and_resolver(self):
        self.fake_interface('tailscale0')
        self.fake_interface('tun1', '0x1090')
        self.fake_interface('tun0')
        self.start()
        self.assertEqual(0, self.run_command('enable-system-dns').returncode)

        status = self.status()
        self.assertEqual('tun0', status['systemDns']['vpn'])
        codes = {item['code']: item['severity'] for item in status['diagnostics']}
        self.assertEqual('info', codes['system-dns-vpn'])
        self.assertNotIn('system-dns-vpn-redirect', codes)

        self.assertEqual(0, self.set_advanced('dnsVpn=redirect').returncode)
        codes = {item['code']: item['severity'] for item in self.status()['diagnostics']}
        self.assertEqual('warning', codes['system-dns-vpn-redirect'])
        self.assertNotIn('system-dns-vpn', codes)

    def test_personal_scope_returns_for_work_profile_uids(self):
        (self.root / 'work-profile').touch()
        self.start()
        self.assertEqual(0, self.set_advanced('dnsScope=personal').returncode)
        self.assertEqual(0, self.run_command('enable-system-dns').returncode)

        chain = self.rules()
        skip = '-m owner --uid-owner 1000000-1099999 -j RETURN'
        self.assertIn(skip, chain)
        self.assertLess(chain.index(skip), min(i for i, rule in enumerate(chain) if 'DNAT' in rule))
        self.assertIn('-p udp --dport 53 -j DNAT --to-destination 100.64.0.6:53', chain)
        self.assertTrue(self.status()['advanced']['workProfile'])
        self.assertTrue(self.status()['systemDns']['applied'])

    def test_work_scope_redirects_only_work_profile_uids(self):
        (self.root / 'work-profile').touch()
        self.start()
        self.assertEqual(0, self.set_advanced('dnsScope=work').returncode)
        self.assertEqual(0, self.run_command('enable-system-dns').returncode)

        dnat = [rule for rule in self.rules() if 'DNAT' in rule]
        self.assertEqual(['-p udp --dport 53 -m owner --uid-owner 1000000-1099999 -j DNAT --to-destination 100.64.0.6:53',
                          '-p tcp --dport 53 -m owner --uid-owner 1000000-1099999 -j DNAT --to-destination 100.64.0.6:53'],
                         dnat)
        self.assertFalse(any('RETURN' in rule and 'uid-owner' in rule for rule in self.rules()))
        self.assertTrue(self.status()['systemDns']['applied'])

    def test_work_scope_without_work_profile_applies_nothing_and_warns(self):
        self.start()
        self.assertEqual(0, self.set_advanced('dnsScope=work').returncode)
        result = self.run_command('enable-system-dns')
        self.assertEqual(0, result.returncode, result.stderr)

        self.assert_absent()
        status = self.status()
        self.assertEqual((True, False), self.dns_state(status))
        codes = {item['code']: item['severity'] for item in status['diagnostics']}
        self.assertEqual('warning', codes['system-dns-no-work-profile'])
        self.assertNotIn('system-dns-inactive', codes)

        (self.root / 'work-profile').touch()
        self.assertEqual(0, self.maintain().returncode)
        self.assertTrue(any('uid-owner 1000000-1099999 -j DNAT' in rule for rule in self.rules()))
        self.assertEqual((True, True), self.dns_state(self.status()))

    def test_work_profile_change_triggers_reapply(self):
        self.start()
        self.assertEqual(0, self.set_advanced('dnsScope=personal').returncode)
        self.assertEqual(0, self.run_command('enable-system-dns').returncode)
        self.assertFalse(any('uid-owner' in rule for rule in self.rules()))
        self.assertEqual('personal skip -\n', (self.state / 'system-dns-scope').read_text())

        (self.root / 'work-profile').touch()
        self.assertFalse(self.status()['systemDns']['applied'])
        self.assertEqual(0, self.maintain().returncode)

        self.assertIn('-m owner --uid-owner 1000000-1099999 -j RETURN', self.rules())
        self.assertEqual('personal skip 10\n', (self.state / 'system-dns-scope').read_text())
        self.assertTrue(self.status()['systemDns']['applied'])
        stored = (self.state / 'system-dns-enabled').read_text().split()
        self.assertEqual(['100.64.0.6', 'none', '100.100.1.1', 'none'], stored)

        self.assertEqual(0, self.run_command('disable-system-dns').returncode)
        self.assert_absent()
        self.assertFalse((self.state / 'system-dns-scope').exists())

    def test_set_advanced_without_system_dns_touches_no_netfilter(self):
        self.start()
        self.assertEqual(0, self.set_advanced('dnsScope=personal').returncode)
        self.assertFalse((self.root / 'netfilter-calls.log').exists())

    def test_status_reuses_one_query_per_source(self):
        self.start()
        self.assertEqual(0, self.run_command('enable-system-dns').returncode)
        # Let the supervisor's first maintenance pass finish; the next is 60 s away.
        time.sleep(2)
        calls_file = self.root / 'cli-calls'
        calls_file.write_text('')
        (self.root / 'ip-calls').write_text('')

        self.status()

        calls = [json.loads(line) for line in calls_file.read_text().splitlines()]
        dns = [call for call in calls if 'dns' in call]
        self.assertEqual(1, len(dns), calls)
        self.assertFalse(any(call[1:2] == ['ip'] for call in calls), calls)
        routes = [line for line in (self.root / 'ip-calls').read_text().splitlines() if 'route' in line or 'batch' in line]
        self.assertEqual(['-force -batch -'], routes)

    def test_stale_android_dns_health_is_translated_to_info(self):
        self.write_status(Health=['Tailscale failed to set the DNS configuration of your device: '
                                  'atomicWriteFile: open /etc/resolv.conf.abc.tmp: read-only file system'])
        self.start()

        status = self.status()

        codes = {item['code']: item['severity'] for item in status['diagnostics']}
        self.assertNotIn('upstream-health', codes)
        self.assertEqual('info', codes['android-system-dns'])
        self.assertEqual('running', status['lifecycle'])

    def assert_redirected(self):
        self.assertIn('-p udp --dport 53 -j DNAT --to-destination 100.64.0.6:53', self.rules())
        self.assertIn('-p udp --dport 53 -j TM_SYSDNS', self.jumps())

    def test_silent_resolver_falls_back_after_two_probes_and_restores(self):
        self.start()
        self.assertEqual(0, self.run_command('enable-system-dns').returncode)
        self.assert_redirected()
        self.assertEqual(0, self.watch(0))

        (self.root / 'dns-probe-fail').touch()
        # One lost reply keeps the redirect; the second consecutive failure lifts it.
        self.assertEqual(3, self.watch(0))
        self.assert_redirected()
        self.assertEqual(3, self.watch(1))
        self.assert_absent()
        self.assertFalse(any('SNAT' in rule for rule in self.rules('nat', 'POSTROUTING')))
        self.assertTrue((self.state / 'system-dns-enabled').exists())
        status = self.status()
        self.assertEqual((True, False), self.dns_state(status))
        self.assertTrue(status['systemDns']['fallback'])
        codes = {item['code']: item['severity'] for item in status['diagnostics']}
        self.assertEqual('warning', codes['system-dns-fallback'])
        self.assertNotIn('system-dns-inactive', codes)
        # Maintenance does not re-install rules that point at a dead resolver.
        self.assertEqual(0, self.maintain().returncode)
        self.assert_absent()
        self.assertEqual(3, self.watch(2))
        self.assert_absent()

        (self.root / 'dns-probe-fail').unlink()
        self.assertEqual(0, self.watch(3))
        self.assert_redirected()
        status = self.status()
        self.assertEqual((True, True), self.dns_state(status))
        self.assertFalse(status['systemDns']['fallback'])
        log = (self.state / 'logs/supervisor.log').read_text()
        self.assertIn('Tailnet resolver 100.64.0.6 is not answering', log)
        self.assertIn('system-wide DNS is restored', log)

    def test_block_mode_keeps_redirect_during_resolver_outage(self):
        self.start()
        self.assertEqual(0, self.set_advanced('dnsOutage=block').returncode)
        self.assertEqual(0, self.run_command('enable-system-dns').returncode)
        (self.root / 'dns-probe-fail').touch()

        for failures in range(3):
            self.assertEqual(0, self.watch(failures))
        self.assert_redirected()
        self.assertEqual((True, True), self.dns_state(self.status()))

    def test_switching_to_block_restores_a_lifted_redirect(self):
        self.start()
        self.assertEqual(0, self.run_command('enable-system-dns').returncode)
        (self.root / 'dns-probe-fail').touch()
        self.watch(0)
        self.watch(1)
        self.assert_absent()

        # Block mode never keeps the redirect lifted: saving it re-applies the
        # rules right away instead of waiting for the next maintenance pass.
        (self.root / 'dns-probe-fail').unlink()
        result = self.set_advanced('dnsOutage=block')
        self.assertEqual(0, result.returncode, result.stderr)
        self.assert_redirected()
        self.assertFalse(self.status()['systemDns']['fallback'])

    def test_start_with_silent_resolver_falls_back_instead_of_failing(self):
        self.start()
        self.assertEqual(0, self.run_command('enable-system-dns').returncode)
        (self.root / 'dns-probe-fail').touch()

        self.assertEqual(0, self.run_command('restart').returncode)

        self.assert_absent()
        status = self.status()
        self.assertTrue(status['systemDns']['fallback'])
        self.assertEqual('running', status['lifecycle'])

    def test_disable_clears_the_fallback_state(self):
        self.start()
        self.assertEqual(0, self.run_command('enable-system-dns').returncode)
        (self.root / 'dns-probe-fail').touch()
        self.watch(0)
        self.watch(1)
        self.assertTrue((self.state / 'run/system-dns-fallback').exists())

        self.assertEqual(0, self.run_command('disable-system-dns').returncode)
        self.assertFalse((self.state / 'run/system-dns-fallback').exists())
        self.assertEqual((False, False), self.dns_state(self.status()))
        self.assertFalse(self.status()['systemDns']['fallback'])


if __name__ == '__main__':
    unittest.main()
