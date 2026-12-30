import { spawn } from 'node:child_process';
import { existsSync, renameSync, rmSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import { runLocal } from './agents/ai.ts';
import { createApp, newSetupCode } from './app.ts';
import { automationTick } from './automations.ts';
import { dailyBackup } from './backup.ts';
import { checkVault, renewKeys } from './brands.ts';
import { alert, clearAlert, createCore, setSetting, setting } from './core.ts';
import { newId } from './db.ts';
import { appDir, dataDir as defaultData, loadEnv, PORT, privateDir } from './env.ts';
import { closeFlows } from './google.ts';
import { hookTick } from './hooks.ts';
import { recoverInbox } from './inbox.ts';
import { ADAPTERS } from './networks/index.ts';
import { applyResults } from './ops.ts';
import { holdAfterRestore, publishTick, releaseUploads } from './publisher.ts';
import { Vault } from './vault.ts';
import { leads, releaseLead, takeLead } from './worker.ts';

loadEnv();
const dataDir = privateDir(defaultData()),
  port = Number(process.env.PORT || PORT),
  host = process.env.SMM_HOST || '127.0.0.1';
const c = createCore({ dataDir, vault: Vault.load(dataDir), adapters: ADAPTERS });
if (setting(c, 'restored', 'no') === 'yes') {
  holdAfterRestore(c);
  setSetting(c, 'restored', 'no');
}
checkVault(c);
const me = newId();
let ticking = false;
async function tick() {
  if (ticking) return;
  ticking = true;
  const failed: string[] = [],
    step = async (name: string, f: () => unknown) => {
      try {
        await f();
      } catch (e) {
        console.error(name, e);
        failed.push(name);
      }
    };
  try {
    if (!takeLead(c, me)) return;
    await step('publishing', () => publishTick(c, 'quick'));
    await step('AI team', () => applyResults(c));
    await step('daily backup', () => dailyBackup(c));
    if (failed.length)
      alert(c, 'error', 'worker', 'Background work had a problem with: ' + failed.join(', ') + '. Details are in the app window.');
    else clearAlert(c, 'worker');
  } finally {
    ticking = false;
  }
}
// Slow jobs get their own loops, so they never delay publishing.
let uploading = false,
  stopping = false;
const uploadTick = async () => {
  if (uploading || stopping || !leads(c, me)) return;
  uploading = true;
  try {
    await publishTick(c, 'uploads', () => !stopping && leads(c, me));
  } catch (e) {
    console.error('uploads', e);
    alert(c, 'error', 'uploads', 'The video uploads had a problem. Details are in the app window.');
  } finally {
    uploading = false;
  }
};
let slow = false;
const slowTick = async () => {
  if (slow || !leads(c, me)) return;
  slow = true;
  try {
    await automationTick(c);
  } catch (e) {
    console.error('automations', e);
    alert(c, 'error', 'automations', 'The automations could not run. Details are in the app window.');
  } finally {
    slow = false;
  }
};
let sending = false;
const hooksTick = async () => {
  if (sending || !leads(c, me)) return;
  sending = true;
  try {
    await hookTick(c);
    if (Date.now() - renewed > 3600e3) {
      renewed = Date.now();
      await renewKeys(c);
    }
  } catch (e) {
    console.error('notifications', e);
  } finally {
    sending = false;
  }
};
let renewed = 0;
let model = false;
const modelTick = async () => {
  if (model || !leads(c, me)) return;
  model = true;
  try {
    await runLocal(c);
  } catch (e) {
    console.error('local model', e);
  } finally {
    model = false;
  }
};
const webDir = resolve(process.env.SMM_WEB || join(appDir, 'web', 'dist')),
  setupCode = c.db.get('SELECT 1 x FROM owner') ? undefined : newSetupCode(),
  app = createApp(c, {
    webDir,
    setupCode,
    trustProxy: process.env.SMM_TRUST_PROXY || undefined,
    hosts: (process.env.SMM_HOSTS ?? '').split(',').filter(Boolean),
    https: process.env.SMM_HTTPS === '1',
  });
if (!existsSync(join(webDir, 'index.html')))
  console.error('\nThe screens are not built yet. Stop this program, run "npm run build" and start it again.\n');
try {
  await app.listen({ port, host });
} catch (e) {
  const code = (e as NodeJS.ErrnoException).code;
  console.error(
    code === 'EADDRINUSE'
      ? `\nAnother program already uses port ${port}. If that is this app, open http://127.0.0.1:${port}. Otherwise put PORT=4830 in the file .env and start again.\n`
      : code === 'EACCES'
        ? `\nThis computer does not allow port ${port}. Put PORT=4830 in the file .env and start again.\n`
        : e,
  );
  process.exit(1);
}
// New screens that were built while the app was running wait next to the old ones. Now no other copy uses them.
if (existsSync(join(webDir + '-new', 'index.html')))
  try {
    rmSync(webDir + '-old', { recursive: true, force: true });
    renameSync(webDir, webDir + '-old');
    renameSync(webDir + '-new', webDir);
    rmSync(webDir + '-old', { recursive: true, force: true });
  } catch (e) {
    if (!existsSync(webDir) && existsSync(webDir + '-old')) renameSync(webDir + '-old', webDir);
    console.error('The new screens could not be put in place:', (e as Error).message);
  }
takeLead(c, me, true);
releaseUploads(c);
recoverInbox(c); // only now: a second copy on the same port has already stopped above
const address = `http://127.0.0.1:${port}/${setupCode ? '#setup=' + setupCode : ''}`; // not "localhost": on a shared computer another user could listen on its IPv6 address
if (setupCode) console.log(`\nFirst start. Setup code: ${setupCode}   (the page asks for it when it is not filled in already)`);
console.log(
  `\nSocial Media Management is running. Open this address in your browser:  ${address}\nKeep this window open. Closing it stops the app and scheduled posts wait until you start it again.\n`,
);
if (host === '0.0.0.0') {
  const lan = Object.entries(networkInterfaces())
    .filter(([k]) => !/^(vEthernet|docker|br-|VirtualBox|VMware)/i.test(k))
    .flatMap(([k, l]) => (l ?? []).filter(n => n.family === 'IPv4' && !n.internal).map(n => `http://${n.address}:${port}   (${k})`))
    .sort((x, y) => +/wi-?fi|wlan/i.test(y) - +/wi-?fi|wlan/i.test(x));
  console.log(
    `On your phone, on the same Wi-Fi, open the address marked Wi-Fi:\n  ${lan.join('\n  ') || 'none found: this computer has no network'}\n`,
  );
}
if (process.env.SMM_OPEN === '1') {
  // On Linux and macOS other users of the computer can see how a program was started, so the code stays out of it.
  const url = process.platform === 'win32' ? address : address.split('#')[0]!,
    [cmd, args] =
      process.platform === 'win32'
        ? (['cmd', ['/c', 'start', '', url]] as const)
        : ([process.platform === 'darwin' ? 'open' : 'xdg-open', [url]] as const);
  spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true })
    .on('error', () => {})
    .unref();
}
await tick();
const timers = [
  setInterval(tick, 10_000),
  setInterval(slowTick, 20_000),
  setInterval(modelTick, 15_000),
  setInterval(hooksTick, 10_000),
  setInterval(uploadTick, 10_000),
];
void uploadTick();
const stop = async () => {
  stopping = true;
  timers.forEach(clearInterval);
  closeFlows();
  for (let i = 0; i < 100 && (ticking || uploading); i++) await new Promise(r => setTimeout(r, 100));
  releaseLead(c, me);
  await app.close();
  c.db.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
process.on('SIGBREAK', stop);
process.on('SIGHUP', stop); // SIGHUP: the black window was closed
