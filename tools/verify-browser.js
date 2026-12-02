// Headless Chrome Browser Verification Script using CDP (Chrome DevTools Protocol)
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const WebSocket = require('ws');
const { server, dbReady } = require('../server.js');

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

async function main() {
  console.log('[Browser Check] Waiting for database ready...');
  await dbReady;

  const testPort = 3456;
  await new Promise((resolve) => server.listen(testPort, '127.0.0.1', resolve));
  console.log(`[Browser Check] Server running at http://127.0.0.1:${testPort}`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-audit-'));
  const chrome = spawn(CHROME_PATH, [
    '--headless=new',
    '--remote-debugging-port=9333',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--user-data-dir=${tmpDir}`,
  ]);

  chrome.on('error', (err) => {
    console.error('[Browser Check] Failed to launch Chrome:', err);
    process.exit(1);
  });

  // Wait for Chrome remote debugging endpoint
  let targets = null;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 300));
    try {
      targets = await new Promise((resolve, reject) => {
        http.get('http://127.0.0.1:9333/json', (res) => {
          let data = '';
          res.on('data', (c) => (data += c));
          res.on('end', () => {
            try {
              resolve(JSON.parse(data));
            } catch (e) {
              reject(e);
            }
          });
        }).on('error', reject);
      });
      if (targets && targets.length > 0) break;
    } catch {}
  }

  if (!targets || targets.length === 0) {
    console.error('[Browser Check] Could not connect to Chrome debugging endpoint');
    chrome.kill();
    process.exit(1);
  }

  const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);

  await new Promise((resolve) => ws.on('open', resolve));
  console.log('[Browser Check] Connected to Chrome DevTools Protocol (CDP)');

  let messageId = 1;
  const pending = new Map();
  function sendCdp(method, params = {}) {
    const id = messageId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  const consoleLogs = [];
  const cspViolations = [];

  ws.on('message', (raw) => {
    const msg = JSON.parse(raw);
    if (msg.id && pending.has(msg.id)) {
      const { resolve } = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg.result);
    }
    if (msg.method === 'Runtime.consoleAPICalled') {
      const text = msg.params.args.map((a) => a.value || a.description || '').join(' ');
      consoleLogs.push({ type: msg.params.type, text });
      if (text.toLowerCase().includes('violat') || text.toLowerCase().includes('content security policy')) {
        cspViolations.push(text);
      }
    }
    if (msg.method === 'Log.entryAdded') {
      const entry = msg.params.entry;
      consoleLogs.push({ type: entry.level, text: entry.text });
      if (entry.text.toLowerCase().includes('violat') || entry.text.toLowerCase().includes('content security policy')) {
        cspViolations.push(entry.text);
      }
    }
  });

  await sendCdp('Page.enable');
  await sendCdp('Runtime.enable');
  await sendCdp('Log.enable');

  // Test 1: Home page
  console.log('\n--- 1. Testing Home Page (/) ---');
  await sendCdp('Page.navigate', { url: `http://127.0.0.1:${testPort}/` });
  await new Promise((r) => setTimeout(r, 2000));

  const fontsEval = await sendCdp('Runtime.evaluate', {
    expression: 'document.fonts.ready.then(() => document.fonts.status)',
    awaitPromise: true,
    returnByValue: true,
  });
  console.log('document.fonts.status on home page:', fontsEval?.result?.value);

  // Test 2: Login page
  console.log('\n--- 2. Testing Login Page (/#/login) ---');
  await sendCdp('Page.navigate', { url: `http://127.0.0.1:${testPort}/#/login` });
  await new Promise((r) => setTimeout(r, 2500));

  const gsiButtonEval = await sendCdp('Runtime.evaluate', {
    expression: '!!(document.querySelector("#gBtn iframe") || document.querySelector(".google-sign-btn"))',
    returnByValue: true,
  });
  console.log('Google Sign-in button rendered:', gsiButtonEval?.result?.value);

  const gsiScriptEval = await sendCdp('Runtime.evaluate', {
    expression: 'typeof window.google !== "undefined" && typeof window.google.accounts !== "undefined"',
    returnByValue: true,
  });
  console.log('Google Accounts GSI Client library loaded:', gsiScriptEval?.result?.value);

  console.log('\n--- Console Messages Recorded ---');
  if (consoleLogs.length === 0) {
    console.log('No console warnings or errors.');
  } else {
    for (const log of consoleLogs) {
      console.log(`[${log.type}] ${log.text}`);
    }
  }

  console.log('\n--- Content-Security-Policy Violations ---');
  if (cspViolations.length === 0) {
    console.log('SUCCESS: 0 CSP violations detected in headless browser console!');
  } else {
    console.error(`WARNING: ${cspViolations.length} CSP violation(s) detected:`);
    for (const v of cspViolations) {
      console.error(' - ' + v);
    }
  }

  ws.close();
  chrome.kill();
  server.close();
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {}

  console.log('\n[Browser Check] Complete.');
  process.exit(cspViolations.length > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('[Browser Check Fatal Error]', err);
  process.exit(1);
});
