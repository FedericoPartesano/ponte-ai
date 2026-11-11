#!/usr/bin/env node
// Command-line bridge. Usage:
//   node bridge.mjs --server http://localhost:3000 --user admin --password admin
//   node bridge.mjs --server ... --token <JWT>
//   --code ABCD2345  (or SMLBI_CODE) pairing code; if missing one is created and printed
import { createBridge, login, newPairingCode, formatPairingCode } from './bridge-client.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const server = (arg('server', process.env.SMLBI_SERVER) ?? '').replace(/\/$/, '');
if (!server) { console.error('Manca --server'); process.exit(2); }
const fixedToken = arg('token', process.env.SMLBI_TOKEN);
const code = (arg('code', process.env.SMLBI_CODE) ?? newPairingCode()).toUpperCase().replace(/[^A-Z0-9]/g, '');
console.log(`[bridge] codice di abbinamento: ${formatPairingCode(code)}  (da inserire nella pagina web)`);
const bridge = createBridge({
  server,
  code,
  getToken: async () => fixedToken ?? login(server, arg('user'), arg('password')),
  log: (m) => console.log(`[bridge] ${m}`),
});
process.on('SIGINT', () => { bridge.stop(); process.exit(0); });
