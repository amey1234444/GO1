'use strict';
// Execute the real main-process module with an Electron boundary double.
// This verifies wiring and event order, not OS/compositor capture behavior.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const mainPath = path.join(__dirname, '../src/main.js');
async function boot(preferences = {}, overrides = {}) {
  const handlers = new Map(), listeners = new Map(), shortcuts = new Map(), windows = [], writes = [], sent = [];
  let ready, managedTick;
  class Window extends EventEmitter {
    constructor(options) {
      super(); this.options = options; this.events = []; this.dead = false; this.protected = false;
      this.webContents = new EventEmitter();
      Object.assign(this.webContents, { setWindowOpenHandler() {}, send: (channel, data) => sent.push({ window: this, channel, data }), isDestroyed: () => false });
      windows.push(this);
    }
    static getAllWindows() { return windows.filter(w => !w.dead); }
    isDestroyed() { return this.dead; }
    setContentProtection(value) { this.events.push(['protect', value]); this.protected = value; }
    isContentProtected() { return this.protected; }
    show() { this.visible = true; this.events.push(['show']); this.emit('show'); }
    hide() { this.visible = false; this.focused = false; this.events.push(['hide']); }
    isVisible() { return this.visible === true; }
    isFocused() { return this.focused === true; }
    focus() { this.focused = true; this.events.push(['focus']); }
    minimize() { this.minimized = true; this.events.push(['minimize']); }
    isMinimized() { return this.minimized === true; }
    restore() { this.minimized = false; this.emit('restore'); }
    getBounds() { return { x: this.options.x || 0, y: this.options.y || 0, width: this.options.width, height: this.options.height }; }
    setBounds(bounds) { Object.assign(this.options, bounds); }
    showInactive() { this.show(); }
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    close() { this.emit('close'); this.dead = true; this.emit('closed'); }
    async loadFile() { this.events.push(['load']); this.webContents.emit('did-finish-load'); this.emit('ready-to-show'); }
  }
  const app = new EventEmitter();
  let dockVisible = true;
  app.setActivationPolicy = policy => { app.policy = policy; };
  app.dock = { hide: () => { dockVisible = false; }, show: async () => { dockVisible = true; }, isVisible: () => dockVisible };
  Object.assign(app, { isPackaged:overrides.packaged===true, setName() {}, requestSingleInstanceLock: () => overrides.instanceLock !== false, getPath: () => '/test-user-data', whenReady: () => ({ then: fn => { ready = fn; } }), quit() { app.quitRequested = true; } });
  const fakeSession = { setDisplayMediaRequestHandler() {}, setPermissionRequestHandler() {}, setPermissionCheckHandler() {} };
  const area = { x: 0, y: 0, width: 1440, height: 900 };
  const screen = Object.assign(new EventEmitter(), { getPrimaryDisplay: () => ({ workArea: area }), getDisplayMatching: () => ({ workArea: area }) });
  const powerMonitor = new EventEmitter();
  const electron = { screen, powerMonitor, app, BrowserWindow: Window, ipcMain: { handle: (name, fn) => handlers.set(name, fn), on: (name, fn) => listeners.set(name, fn) }, session: { defaultSession: fakeSession }, globalShortcut: { unregister: key => shortcuts.delete(key), register: (key, fn) => { shortcuts.set(key,fn); return true; } }, systemPreferences: {}, clipboard: {}, desktopCapturer: {}, dialog: overrides.dialog||{}, shell:overrides.shell||{} };
  const nodeRequire = createRequire(mainPath);
  const requireMock = name => {
    if (Object.hasOwn(overrides, name)) return overrides[name];
    if (name === 'electron') return electron;
    // This fixture simulates Darwin even when CI runs on Windows.
    // Keep its filesystem semantics aligned with the mocked platform.
    if (name === 'node:path') return path.posix;
    if (name === 'node:fs/promises') return {
      readFile: async file => file.endsWith('settings.json') ? JSON.stringify(preferences) : '{}',
      writeFile: async (file, text) => writes.push(JSON.parse(text)), rename: async () => {}, access: async () => {}
    };
    if (name === './transcription/engine') return { getSetup: () => ({ ready: true, modelFound: true }), resolveExecutable: () => '/fake/whisper-server' };
    if (name === './transcription/worker') return { createWorker: () => ({ ensureReady: async () => {}, close() {} }) };
    if (name === './transcription/vad-live') return { VadLiveSession: class { cancel() {} snapshot() { return { text: '' }; } } };
    if (name === './transcription/models') return { MODEL_CATALOG: { small: {}, silero: { file: 'silero.bin' } }, modelState: () => ({}), ModelManager: class {} };
    return nodeRequire(name);
  };
  vm.runInNewContext(fs.readFileSync(mainPath, 'utf8'), {
    require: requireMock, __dirname: path.dirname(mainPath), process: { platform: 'darwin', env: {}, execPath:'/Applications/GO1.app/Contents/MacOS/GO1' },
    console, AbortController, setTimeout, clearTimeout, setInterval: fn => {managedTick=fn;return {unref(){}};}
  }, { filename: mainPath });
  if (ready) await ready();
  const invoke = (channel, payload, sender = windows[0].webContents) => handlers.get(channel)({ sender }, payload);
  return { tickManagement:()=>managedTick(), app, screen, powerMonitor, area, shortcuts, windows, writes, invoke, sent, send: (channel, payload) => listeners.get(channel)({ sender: windows[0].webContents }, payload) };
}
test('real main process protects workspace, review and companion before loading/showing them', async () => {
  const { windows, invoke } = await boot();
  await invoke('go1:review-open', { text: 'Completed practice', segments: [], durationMs: 2000 });
  await invoke('go1:live-start', { audioSource: 'microphone' });
  assert.equal(windows.length, 3);
  for (const w of windows) {
    assert.equal(w.options.show, false);
    assert.deepEqual(w.events[0], ['protect', true]);
    assert.ok(w.events.some(e => e[0] === 'show'));
  }
  assert.deepEqual(invoke('go1:content-protection-info').windows.map(w => w.role), ['workspace', 'review', 'companion']);
  await invoke('go1:content-protection-set', false);
  assert.ok(windows.every(w => !w.protected));
  invoke('go1:privacy-pause');
  assert.equal(windows[1].dead, true); assert.equal(windows[2].dead, true);
  assert.equal(invoke('go1:privacy-info').paused, true);
  assert.throws(() => invoke('go1:content-protection-info', null, {}), /Unrecognized/);
  await assert.rejects(invoke('go1:content-protection-set', 'false'), /boolean/);
});
test('saved protection opt-out survives restart and ordered settings writes retain the final preference', async () => {
  const { windows, writes, invoke } = await boot({ captureProtection: false });
  assert.deepEqual(windows[0].events[0], ['protect', false]);
  await Promise.all([invoke('go1:content-protection-set', true), invoke('go1:content-protection-set', false)]);
  assert.deepEqual(writes.map(w => w.captureProtection), [true, false]);
  assert.equal(invoke('go1:content-protection-info').enabled, false);
  const next = await boot(writes.at(-1));
  assert.deepEqual(next.windows[0].events[0], ['protect', false]);
});

function deferred() {
  let resolve; const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
test('companion collapses without ending the session and reopens with its session state', async () => {
  const { windows, invoke, sent } = await boot();
  await invoke('go1:live-start', { audioSource: 'microphone', assistancePermitted: true });
  const panel = windows[1];
  assert.equal(panel.options.opacity, 1);
  invoke('go1:companion-question', 'Keep this question after reopening');
  assert.equal(await invoke('go1:companion-compact', true, panel.webContents), true);
  assert.equal(panel.getBounds().height, 76);
  assert.equal(invoke('go1:content-protection-info').activity.liveSession, true);
  assert.equal(await invoke('go1:companion-opacity', .7, panel.webContents), .7);
  assert.equal(panel.options.opacity, 1); // Text never becomes transparent with the surface.
  await assert.rejects(invoke('go1:companion-compact', true, windows[0].webContents), /Unrecognized/);
  assert.throws(() => invoke('go1:companion-assist', 'Hello?', windows[0].webContents), /Unrecognized/);
  invoke('go1:companion-close', null, panel.webContents);
  await invoke('go1:companion-open');
  const snapshot = sent.filter(s => s.channel === 'go1:companion-snapshot').at(-1).data;
  assert.equal(snapshot.question, 'Keep this question after reopening');
  assert.equal(snapshot.compact, true);
  assert.equal(snapshot.surfaceOpacity, .7);
  invoke('go1:privacy-pause');
  assert.equal(windows[2].dead, true);
  assert.equal(invoke('go1:content-protection-info').activity.liveSession, false);
});
for (const audioSource of ['microphone', 'system']) {
  test(`live ${audioSource} PCM and AI streams continue across protection changes`, async () => {
    const inferenceStarted = deferred(), releaseInference = deferred(), aiStarted = deferred();
    let speechSignal, aiSignal, aiStream;
    const { generateLiveGuidance } = require('../src/practice/live-assist');
    const { windows, invoke, send, sent } = await boot({ captureProtection: false }, {
      './transcription/vad-live': require('../src/transcription/vad-live'),
      './transcription/worker': { createWorker: () => ({
        ensureReady: async () => {}, close() {},
        infer: async (_pcm, options) => {
          speechSignal = options.signal; inferenceStarted.resolve();
          await releaseInference.promise;
          return { text: 'The deployment is ready.', language: 'en' };
        }
      }) },
      './practice/live-assist': { generateLiveGuidance: options => generateLiveGuidance({ ...options,
        fetchImpl: async (_url, request) => {
          aiSignal = request.signal;
          const body = new ReadableStream({ start(c) { aiStream = c; } });
          aiStarted.resolve(); return { ok: true, body };
        }
      }) }
    });
    const id = await invoke('go1:live-start', { audioSource, language: 'en', latencyMode: 'fast', assistancePermitted: true });
    assert.equal(windows[0].options.webPreferences.backgroundThrottling, false);
    assert.equal(windows[1].options.webPreferences.backgroundThrottling, false);
    // Real PCM normalization, VAD, transcript aggregation and AI stream parser.
    // Recognition/model output are controlled fixtures, not real model inference.
    const pcm = new Int16Array(16000); pcm.fill(6000, 0, 6400);
    send('go1:live-frame', { id, pcm });
    await inferenceStarted.promise;
    const ai = audioSource === 'system'
      ? invoke('go1:companion-assist', 'How should we deploy?', windows[1].webContents)
      : invoke('go1:assist-generate', { question: 'How should we deploy?', context: 'A deployment discussion.' });
    await aiStarted.promise;
    for (const enabled of [true, false, true]) {
      const info = await invoke('go1:content-protection-set', enabled);
      assert.equal(info.activity.liveSession, true);
      assert.equal(info.activity.aiEnabled, true);
      assert.equal(info.activity.aiRunning, true);
      assert.equal(info.activity.paused, false);
      assert.equal(speechSignal.aborted, false);
      assert.equal(aiSignal.aborted, false);
    }
    releaseInference.resolve();
    const encode = text => new TextEncoder().encode(text);
    aiStream.enqueue(encode('{"message":{"content":"Check health"},"done":false}\n'));
    aiStream.enqueue(encode('{"message":{"content":" before rollout."},"done":true}\n')); aiStream.close();
    assert.equal((await ai).guidance, 'Check health before rollout.');
    await new Promise(resolve => setImmediate(resolve));
    const companion = sent.filter(s => s.channel === 'go1:companion-snapshot').at(-1).data;
    assert.equal(companion.transcript, 'The deployment is ready.');
    assert.equal(companion.guidance, 'Check health before rollout.');
    assert.equal(companion.captureProtection.enabled, true);
    assert.ok(sent.some(s => s.channel === 'go1:live-update' && s.data.result.text));
    assert.equal(sent.filter(s => s.channel === 'go1:assist-chunk').map(s => s.data.delta).join(''), 'Check health before rollout.');
    assert.equal((await invoke('go1:live-stop', id)).text, 'The deployment is ready.');
    const stopped = invoke('go1:content-protection-info');
    assert.equal(stopped.activity.liveSession, false);
    assert.equal(stopped.enabled, true);
  });
}

test('startup reserves the session and privacy invalidates a pending model load', async () => {
  const ready = deferred();
  const { invoke } = await boot({}, {
    './transcription/worker': { createWorker: () => ({ ensureReady: () => ready.promise, close() {} }) }
  });
  const starting = invoke('go1:live-start');
  await assert.rejects(invoke('go1:live-start'), /current session/);
  await assert.rejects(invoke('go1:transcribe', { bytes: [1] }), /current session/);
  await assert.rejects(invoke('go1:model-install', 'small'), /Stop transcription/);
  invoke('go1:privacy-pause');
  invoke('go1:privacy-resume');
  ready.resolve();
  await assert.rejects(starting, /privacy|cancel|paused/i);
  assert.equal(invoke('go1:content-protection-info').activity.liveSession, false);
  const next = await invoke('go1:live-start');
  assert.ok(next);
});

test('failed worker startup releases the reservation and allows a fresh worker', async () => {
  let workers = 0, closed = 0;
  const { invoke } = await boot({}, {
    './transcription/worker': { createWorker: () => {
      const first = ++workers === 1;
      return { ensureReady: async () => { if (first) throw new Error('Model failed to load'); }, close: () => closed++ };
    } }
  });
  await assert.rejects(invoke('go1:live-start'), /failed to load/);
  assert.ok(await invoke('go1:live-start'));
  assert.equal(workers, 2); assert.equal(closed, 1);
});

test('stale stop/cancel and old VAD callbacks leave the new session intact', async () => {
  const sessions = [];
  const { windows, invoke, sent } = await boot({}, {
    './transcription/vad-live': { VadLiveSession: class {
      constructor(options) { this.options = options; sessions.push(this); }
      cancel() {} snapshot() { return { text: '' }; }
    } }
  });
  const oldId = await invoke('go1:live-start');
  invoke('go1:live-cancel', oldId);
  const currentId = await invoke('go1:live-start', { assistancePermitted: true });
  const panel = windows.at(-1), count = sent.length;
  sessions[0].options.onUpdate({ text: 'Late obsolete transcript' });
  sessions[0].options.onStatus({ type: 'error', message: 'Obsolete error' });
  assert.equal(sent.length, count);
  await assert.rejects(invoke('go1:live-stop', oldId), /No matching/);
  assert.equal(invoke('go1:live-cancel', oldId), false);
  assert.equal(panel.dead, false);
  assert.equal(invoke('go1:content-protection-info').activity.aiEnabled, true);
  sessions[1].options.onUpdate({ text: 'Current transcript' });
  assert.equal(sent.filter(s => s.channel === 'go1:live-update').at(-1).data.id, currentId);
});

test('workspace closure aborts AI and speech and rejects a late provider result', async () => {
  const release = deferred(), started = deferred();
  let aiSignal, speechSignal, closed = 0;
  const { windows, invoke, sent } = await boot({}, {
    './transcription/worker': { createWorker: () => ({ ensureReady: async () => {}, close: () => closed++ }) },
    './transcription/vad-live': { VadLiveSession: class {
      constructor(options) { speechSignal = options.signal; }
      cancel() {} snapshot() { return { text: '' }; }
    } },
    './practice/live-assist': { generateLiveGuidance: async options => {
      aiSignal = options.signal; started.resolve(); await release.promise;
      options.onChunk('Must not be delivered'); return 'Must not be delivered';
    } }
  });
  await invoke('go1:live-start', { assistancePermitted: true });
  const ai = invoke('go1:assist-generate', { question: 'Explain deployment?', context: '' });
  await started.promise;
  windows[0].close();
  const count = sent.length;
  assert.equal(aiSignal.aborted, true); assert.equal(speechSignal.aborted, true);
  assert.equal(windows[1].dead, true); assert.equal(closed, 1);
  release.resolve();
  await assert.rejects(ai, /Session stopped/);
  assert.equal(sent.length, count);
});

test('Dock preference is wired to live lifecycle without changing capture protection or AI', async () => {
  const { app, windows, invoke, writes } = await boot();
  const id = await invoke('go1:live-start', { assistancePermitted: true });
  assert.equal(app.dock.isVisible(), false);
  const info = await invoke('go1:live-dock-set', false);
  assert.equal(info.activity.liveSession, true); assert.equal(info.activity.aiEnabled, true);
  assert.equal(info.allApplied, true); assert.equal(app.dock.isVisible(), true);
  assert.equal(writes.at(-1).hideDockDuringLive, false);
  await invoke('go1:live-dock-set', true); assert.equal(app.dock.isVisible(), false);
  await invoke('go1:companion-focus-main', null, windows[1].webContents);
  assert.equal(app.dock.isVisible(), true);
  await invoke('go1:companion-open'); assert.equal(app.dock.isVisible(), false);
  invoke('go1:live-cancel', id); await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.dock.isVisible(), true);
  const next = await boot({ hideDockDuringLive: false });
  await next.invoke('go1:live-start'); assert.equal(next.app.dock.isVisible(), true);
});

test('appearance and placement survive restart without persisting private session text', async () => {
  const { windows, invoke, writes } = await boot();
  await invoke('go1:live-start');
  const panel = windows[1];
  panel.setBounds({ x: 200, y: 160, width: 780, height: 540 }); panel.emit('move');
  invoke('go1:companion-question', 'Private question must never enter settings');
  await invoke('go1:companion-opacity', .7, panel.webContents);
  await invoke('go1:companion-compact', true, panel.webContents);
  invoke('go1:companion-close', null, panel.webContents);
  await new Promise(resolve => setImmediate(resolve));
  const saved = writes.at(-1);
  assert.equal(JSON.stringify(saved).includes('Private question'), false);
  const next = await boot(saved);
  assert.equal(next.invoke('go1:content-protection-info').activity.liveSession, false);
  await next.invoke('go1:live-start');
  const bounds = next.windows[1].getBounds();
  assert.equal(bounds.x, 200); assert.equal(bounds.y, 160); assert.equal(bounds.height, 76);
  const snapshot = next.sent.filter(s => s.channel === 'go1:companion-snapshot').at(-1).data;
  assert.equal(snapshot.surfaceOpacity, .7); assert.equal(snapshot.compact, true);
  assert.equal(snapshot.question, '');
});

test('monitor removal and resume recover placement without enabling opted-out protection or restarting audio', async () => {
  const { windows, invoke, screen, powerMonitor, area } = await boot({ captureProtection: false,
    companion: { compact: false, surfaceOpacity: .75, bounds: { x: -1400, y: 200, width: 780, height: 540 } } });
  await invoke('go1:live-start', { assistancePermitted: true });
  const panel = windows[1]; panel.setBounds({ x: -1400, y: 800, width: 780, height: 540 });
  Object.assign(area, { width: 900, height: 600 });
  screen.emit('display-removed'); powerMonitor.emit('resume');
  const b = panel.getBounds();
  assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.width <= 900 && b.y + b.height <= 600);
  let info = invoke('go1:content-protection-info');
  assert.equal(info.enabled, false); assert.equal(info.activity.liveSession, true); assert.equal(info.activity.aiEnabled, true);
  await invoke('go1:content-protection-set', true);
  windows.forEach(w => { w.protected = false; }); powerMonitor.emit('unlock-screen');
  assert.equal(invoke('go1:content-protection-info').allApplied, true);
  invoke('go1:privacy-pause'); powerMonitor.emit('resume'); screen.emit('display-metrics-changed');
  info = invoke('go1:content-protection-info');
  assert.equal(info.activity.paused, true); assert.equal(info.activity.liveSession, false);
  assert.equal(panel.dead, true); assert.equal(windows.length, 2);
});

test('second launch restores the existing workspace; rejected instance never initializes windows', async () => {
  const primary = await boot();
  await primary.invoke('go1:live-start', { assistancePermitted: true });
  primary.windows[0].minimized = true; primary.app.emit('second-instance');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(primary.windows.length, 2); assert.equal(primary.windows[0].minimized, false);
  assert.equal(primary.app.dock.isVisible(), true);
  assert.equal(primary.invoke('go1:content-protection-info').activity.aiEnabled, true);
  const duplicate = await boot({}, { instanceLock: false });
  assert.equal(duplicate.app.quitRequested, true); assert.equal(duplicate.windows.length, 0);
});

for (const audioSource of ['microphone','system']) test(`${audioSource}: minimize after ready, retain panel when input disconnects and reject stale events`, async () => {
  const {windows,invoke,send,sent}=await boot();
  const id=await invoke('go1:live-start',{audioSource});
  assert.equal(windows[0].isMinimized(),false);
  await invoke('go1:live-ready',id);
  assert.equal(windows[0].isMinimized(),true);assert.equal(windows[1].dead,false);
  for(const state of ['muted','disconnected','suspended','ready']) {
    send('go1:live-input-state',{id,state});
    assert.equal(sent.filter(s=>s.channel==='go1:companion-snapshot').at(-1).data.inputState,state);
    assert.equal(invoke('go1:content-protection-info').activity.liveSession,true);
    assert.equal(windows[1].dead,false);
  }
  send('go1:live-input-state',{id:'stale',state:'disconnected'});
  assert.equal(sent.filter(s=>s.channel==='go1:companion-snapshot').at(-1).data.inputState,'ready');
  await invoke('go1:companion-focus-main',null,windows[1].webContents);
  assert.equal(windows[0].isMinimized(),false);
  invoke('go1:privacy-pause');
  await assert.rejects(invoke('go1:live-ready',id));
});

test('Cmd+D callback hides every live window and restores the same session; wake cannot reveal it', async () => {
  const { windows, invoke, shortcuts, powerMonitor } = await boot();
  const id = await invoke('go1:live-start', { audioSource:'microphone', assistancePermitted:true });
  await invoke('go1:live-ready',id);
  const before = windows.map(w=>w.getBounds());
  assert.equal(invoke('go1:visibility-info').registered,true);
  shortcuts.get('CommandOrControl+D')();
  assert.ok(windows.every(w=>!w.isVisible()));
  assert.equal(invoke('go1:content-protection-info').activity.liveSession,true);
  assert.equal(invoke('go1:content-protection-info').activity.aiEnabled,true);
  powerMonitor.emit('resume');
  await invoke('go1:companion-open');
  assert.ok(windows.every(w=>!w.isVisible()));
  shortcuts.get('CommandOrControl+D')();
  assert.equal(windows[0].isMinimized(),true);
  assert.equal(windows[1].isVisible(),true);
  assert.deepEqual(windows.map(w=>w.getBounds()),before);
  assert.equal(await invoke('go1:live-ready',id),true);
  shortcuts.get('CommandOrControl+D')();
  invoke('go1:privacy-pause');
  shortcuts.get('CommandOrControl+D')();
  assert.equal(windows[1].dead,true);
  assert.equal(invoke('go1:privacy-info').paused,true);
  assert.equal(invoke('go1:content-protection-info').activity.liveSession,false);
});
test('screenshot endpoints reject unknown senders and respect Stop & mask',async()=>{
  const {invoke}=await boot();
  assert.throws(()=>invoke('go1:visibility-toggle',null,{}),/Unrecognized/);
  assert.throws(()=>invoke('go1:capture-displays',null,{}),/Unrecognized/);
  await assert.rejects(invoke('go1:image-assist',{permitted:false}),/Confirm/);
  invoke('go1:privacy-pause');
  assert.throws(()=>invoke('go1:capture-displays'),/privacy/i);
  await assert.rejects(invoke('go1:capture-display','1'),/privacy/i);
  await assert.rejects(invoke('go1:image-assist',{permitted:true}),/privacy/i);
});

test('feature controls enforce screenshot and cloud restrictions in the main process',async()=>{
 const {invoke,shortcuts,writes}=await boot();
 await invoke('go1:features-set',{screenshots:false,cloudAI:false,liveGuidance:false,captureShortcut:true});
 assert.equal(invoke('go1:features-get').features.screenshots,false);
 assert.equal(shortcuts.has('CommandOrControl+Shift+S'),false);
 await assert.rejects(invoke('go1:capture-display','screen:0:0'),/disabled/);
 await assert.rejects(invoke('go1:cloud-mode','cloud'),/disabled/);
 assert.equal(writes.at(-1).features.cloudAI,false);
 await invoke('go1:features-set',{screenshots:true,cloudAI:true,liveGuidance:true,captureShortcut:true});
 assert.equal(shortcuts.has('CommandOrControl+Shift+S'),true);
 assert.throws(()=>invoke('go1:features-get',null,{}),/Unrecognized/);
});
test('managed restrictions need opt-in and uninstall requires local confirmation',async()=>{
 let prompts=0;const trashed=[];
 class Client{async connect(){this.token='new';}async policy(){return{features:{screenshots:false,cloudAI:true,liveGuidance:true,captureShortcut:true},uninstallRequest:'request-1'};}signOut(){this.token=null;}}
 const options={packaged:true,'./practice/cloud-client':{CloudClient:Client},dialog:{showMessageBox:async()=>{prompts++;return{response:0};}},shell:{trashItem:async p=>trashed.push(p)}};
 const context=await boot({},options);
 await context.invoke('go1:cloud-login',{origin:'https://go1.example',password:'code',manage:false});await context.tickManagement();assert.equal(prompts,0);assert.equal(context.invoke('go1:features-get').features.screenshots,true);
 await context.invoke('go1:cloud-login',{origin:'https://go1.example',password:'code',manage:true});await context.tickManagement();assert.equal(prompts,1);assert.equal(context.invoke('go1:features-get').features.screenshots,false);assert.deepEqual(trashed,[]);assert.equal(context.app.quitRequested,undefined);
 await context.tickManagement();assert.equal(prompts,1);
 await context.invoke('go1:cloud-mode','signout');assert.equal(context.invoke('go1:features-get').features.screenshots,true);
});
test('confirmed managed uninstall moves only packaged app to Trash and quits',async()=>{
 const trashed=[];class Client{async connect(){this.token='connected';}async policy(){return{features:{screenshots:true,cloudAI:true,liveGuidance:true,captureShortcut:true},uninstallRequest:'request-2'};}signOut(){this.token=null;}}
 const context=await boot({}, {packaged:true,'./practice/cloud-client':{CloudClient:Client},dialog:{showMessageBox:async()=>({response:1})},shell:{trashItem:async p=>trashed.push(p)}});
 await context.invoke('go1:cloud-login',{origin:'https://go1.example',password:'code',manage:true});await context.tickManagement();assert.deepEqual(trashed,['/Applications/GO1.app']);assert.equal(context.app.quitRequested,true);
});
