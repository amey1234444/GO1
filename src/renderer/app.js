'use strict';

const $ = id => document.getElementById(id);
const MAX_BYTES = 80 * 1024 * 1024;
const MAX_RECORD_MS = 30 * 60 * 1000;
let displayedLatency = null;
// Incremented whenever privacy state changes; stale async replies cannot resurface.
let privacyEpoch = 0;
const state = { mode: 'record', recording: false, busy: false, chunks: [], stream: null, recorder: null, timer: null, startTime: 0, file: null, result: null, liveId: null, audioContext: null, worklet: null, workletSource: null, silenceGain: null, stopping: false, privacyActive: false, privacyTransition: false, starting: false, reconnecting: false, inputState: 'ready' };
let coachRunning = false;
let assistRunning = false;
let assistRequestEpoch = 0;
let assistQuestionEdited = false;
const automaticGate = new window.AutomaticAnswerGate();
let automaticTimer;
function cancelAutomatic() { clearTimeout(automaticTimer); automaticTimer = null; }
function scheduleAutomatic(question) {
  cancelAutomatic();
  if (!$('automaticAnswers').checked) return;
  const id = state.liveId;
  automaticTimer = setTimeout(() => {
    automaticTimer = null;
    if (id !== state.liveId || !state.recording || state.stopping || state.privacyActive ||
        assistRunning || assistQuestionEdited || !$('automaticAnswers').checked ||
        !$('assistConsent').checked || $('assistQuestion').value !== question) return;
    if (automaticGate.claim(question)) $('assistGenerate').click();
    else $('assistStatus').textContent = 'Automatic guidance paused: duplicate question, cooldown, or session limit. Manual guidance remains available.';
  }, 1600);
}

function updateAssistAvailability() {
  const live = !state.privacyActive && Boolean(state.liveId) && state.recording && !state.stopping;
  const permitted = $('assistConsent').checked;
  $('automaticAnswers').disabled = !permitted || state.privacyActive || state.stopping || window.GO1Features?.liveGuidance === false;
  $('assistConsent').disabled = state.recording || state.starting || state.privacyActive || window.GO1Features?.liveGuidance===false;
  $('showCompanionButton').disabled = !live || state.privacyActive;
  $('assistQuestion').disabled = !live || state.privacyActive;
  $('assistGenerate').disabled = !live || !permitted || assistRunning || $('assistQuestion').value.trim().length < 4;
  $('assistCancel').hidden = !assistRunning;
}
function resetLiveAssist(reason = 'Start a live session and enable permitted guidance.') {
  cancelAutomatic();automaticGate.reset();
  assistRequestEpoch++;
  assistRunning = false;
  assistQuestionEdited = false;
  $('assistQuestion').value = '';
  $('assistOutput').textContent = '';
  $('assistOutput').hidden = true;
  $('assistStatus').textContent = reason;
  updateAssistAvailability();
}
function updateAssistCandidate(result) {
  if (!state.liveId || state.privacyActive || assistQuestionEdited) return;
  const candidate = window.GO1Question.suggestQuestion(result);
  if (candidate.text && candidate.detected) {
    $('assistQuestion').value = candidate.text;
    void window.go1.setCompanionQuestion(candidate.text).catch(() => {});
    $('assistStatus').textContent = $('automaticAnswers').checked?'Question detected. Automatic guidance scheduled.':'Possible question recognized. Review it and request help only if authorized.';
    scheduleAutomatic(candidate.text);
  } else {
    cancelAutomatic();
  }
  updateAssistAvailability();
}

const languageNames = { en: 'English', hi: 'Hindi', mr: 'Marathi', gu: 'Gujarati', bn: 'Bengali', ta: 'Tamil', te: 'Telugu', kn: 'Kannada', ml: 'Malayalam', pa: 'Punjabi', ur: 'Urdu', es: 'Spanish', fr: 'French', de: 'German', it: 'Italian', pt: 'Portuguese', ru: 'Russian', ar: 'Arabic', zh: 'Chinese', ja: 'Japanese', ko: 'Korean' };

function setStatus(message, kind = '') {
  $('statusText').textContent = message;
  $('statusLine').className = `status-line ${kind}`;
}
function renderCaptureState() {
  const indicator = $('captureIndicator');
  if (!indicator) return;
  let label = 'Capture off';
  let kind = 'idle';
  if (state.privacyActive) { label = 'Privacy mode · stopped'; kind = 'privacy'; }
  else if (state.starting) { label = 'Requesting audio permission'; kind = 'pending'; }
  else if (state.recording) {
    label = $('sourceSelect').value === 'both' ? 'Recording microphone + system' : $('sourceSelect').value === 'system' ? 'Recording system audio' : 'Recording microphone';
    kind = 'recording';
  }
  indicator.textContent = label;
  indicator.className = `capture-indicator ${kind}`;
}
function renderAudioLevel(value = 0) {
  const fill = $('audioMeterFill');
  const label = $('audioMeterLabel');
  if (!fill || !label) return;
  const level = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  fill.style.width = `${Math.round(Math.pow(level, 0.6) * 100)}%`;
  label.textContent = !state.recording ? 'Input inactive' : level < 0.004 ? 'Quiet / silence' : level < 0.045 ? 'Low input level' : 'Receiving audio';
}
function renderAudioHealth(health) {
  const source = $('audioHealthSource'), frames = $('audioHealthFrames');
  const signal = $('audioHealthSignal'), gaps = $('audioHealthGaps');
  if (!source || !frames || !signal || !gaps) return;
  if (!health || state.privacyActive) {
    source.textContent = 'Capture off';
    frames.textContent = '—'; signal.textContent = '—'; gaps.textContent = '—';
    return;
  }
  source.textContent = health.source === 'both' ? 'Microphone + playback · 16 kHz' : health.source === 'system' ? 'System playback · 16 kHz' : 'Microphone · 16 kHz';
  frames.textContent = `${health.frames} frames · ${(health.audioDurationMs / 1000).toFixed(1)}s`;
  signal.textContent = `RMS ${health.rms} · clipping ${health.clippedPercent}%`;
  gaps.textContent = health.longArrivalGaps ? `${health.longArrivalGaps} possible transport stalls` : 'No long arrival gaps';
}
function clearInsights() {
  renderAudioHealth(null);
  displayedLatency = null;
  for (const id of ['latencyP50', 'latencyP95', 'practiceWords', 'practicePace', 'practiceFillers']) $(id).textContent = '—';
  $('latencyCount').textContent = '0';
  $('latencyChart').replaceChildren();
  $('latencyChart').setAttribute('aria-label', 'No measured transcription latency samples yet');
  $('latencyExplain').textContent = 'After a live utterance is recognized, measured queue + inference latency will appear. Silence holdback, capture and AI feedback are excluded.';
  $('practiceObservation').textContent = 'Record a mock-interview answer or transcribe a practice file to review your delivery.';
}
function renderLatency(stats) {
  if (!stats || state.privacyActive || !stats.count) return;
  displayedLatency = stats;
  const fmt = value => Number.isFinite(value) ? `${Math.round(value)} ms` : '—';
  $('latencyP50').textContent = fmt(stats.postVad?.p50Ms);
  $('latencyP95').textContent = fmt(stats.postVad?.p95Ms);
  $('latencyCount').textContent = String(stats.count);
  const chart = $('latencyChart');
  chart.replaceChildren();
  const samples = stats.samples || [];
  const ceiling = Math.max(100, ...samples.map(x => x.postVadMs));
  for (const sample of samples) {
    const bar = document.createElement('div');
    bar.className = 'latency-bar';
    bar.style.height = `${Math.max(3, Math.round(sample.postVadMs / ceiling * 94))}px`;
    bar.title = `${sample.postVadMs} ms after voice activity detection`;
    chart.appendChild(bar);
  }
  chart.setAttribute('aria-label', `${samples.length} real post-VAD latency samples, median ${fmt(stats.postVad?.p50Ms)}`);
  $('latencyExplain').textContent = `${stats.count} real utterance${stats.count === 1 ? '' : 's'} · p50 inference ${fmt(stats.inference?.p50Ms)} · p50 queue ${fmt(stats.queue?.p50Ms)}. Excludes silence detection (${ $('latencyMode').value === 'fast' ? '260' : '550'} ms), capture and AI feedback.`;
}
async function reviewPractice(result) {
  if (state.privacyActive) return;
  try {
    const observation = await window.go1.reviewPractice({ text: result.text, durationMs: result.durationMs });
    if (state.privacyActive || state.result !== result) return;
    $('practiceWords').textContent = String(observation.wordCount ?? 0);
    $('practicePace').textContent = Number.isFinite(observation.wordsPerMinute) ? String(observation.wordsPerMinute) : '—';
    $('practiceFillers').textContent = String(observation.fillerCount ?? 0);
    $('practiceObservation').textContent = observation.feedback;
  } catch (error) { if (!state.privacyActive) $('practiceObservation').textContent = 'Practice statistics unavailable: ' + String(error.message || error); }
}
function showError(error) {
  if (state.privacyActive) return;
  if ($('workspaceError')) { $('workspaceError').hidden = false; $('workspaceError').textContent = error instanceof Error ? error.message : String(error); }
  $('errorBox').hidden = false;
  $('errorBox').textContent = error instanceof Error ? error.message : String(error);
  setStatus('Something went wrong');
}
function hideError() { $('errorBox').hidden = true; if ($('workspaceError')) { $('workspaceError').hidden = true; $('workspaceError').textContent = ''; } }
function renderSetup(status) {
  // macOS currently provides explicit system playback capture. Windows offers
  // microphone and imported-file transcription until a supported audio path is built.
  const systemOption = $('sourceSelect').querySelector('option[value="system"]');
  if (systemOption) systemOption.disabled = status.systemAudioSupported === false;
  const bothOption = $('sourceSelect').querySelector('option[value="both"]');
  if (bothOption) bothOption.disabled = status.systemAudioSupported === false;
  if (status.systemAudioSupported === false && $('sourceSelect').value !== 'microphone') $('sourceSelect').value = 'microphone';
  $('recordSourceHelp').textContent = status.systemAudioSupported === false
    ? 'Windows: microphone or imported audio only. System playback capture is not yet available. Recording requires consent.'
    : 'Mac system playback requires macOS 14.2+ and recording permission. GO1 does not save display video.';
  $('setupAlert').hidden = status.ready && Boolean(status.whisperServer);
  $('modelSelect').value = status.selectedModel || 'base-q5_1';
  const installed = status.models?.[status.selectedModel]?.installed;
  if (!state.modelDownloading) $('modelProgress').textContent = installed ? `Selected: ${status.selectedModel} · ${status.models?.[status.selectedModel]?.source === 'bundled' ? 'included with GO1 · ready offline' : 'installed on this device'}.` : `Selected model: ${status.selectedModel} (download required).`;
  if (!status.ready || !status.whisperServer) {
    const missingTools = [!status.ffmpeg && 'FFmpeg', !status.ffprobe && 'FFprobe', !status.whisper && 'whisper-cli', !status.whisperServer && 'whisper-server'].filter(Boolean);
    $('setupMessage').textContent = missingTools.length
      ? `Missing tools: ${missingTools.join(', ')}. ${status.platform === 'win32' ? 'Run PowerShell scripts/setup-windows.ps1 and follow its dependency instructions' : 'Reinstall the latest bundled Mac DMG, or run scripts/setup-macos.sh for a source checkout'}, then press Recheck.`
      : 'One-time setup: choose a speech model below and click Install / select. The Mac DMG includes Base Compact. Larger models are optional. The recording tools are already included.';
  }
  $('recordButton').disabled = !status.ready || !status.whisperServer || state.busy;
  $('transcribeFileButton').disabled = !status.ready || !state.file || state.busy;
}
let setup = { ready: false };
async function checkSetup() {
  try { setup = await window.go1.checkSetup(); renderSetup(setup); }
  catch (error) { showError(error); }
}
function chooseMode(mode) {
  if (state.privacyActive || state.busy || state.recording) return;
  state.mode = mode;
  const record = mode === 'record';
  $('recordPanel').hidden = !record;
  $('uploadPanel').hidden = record;
  $('recordTab').classList.toggle('active', record);
  $('uploadTab').classList.toggle('active', !record);
  $('recordTab').setAttribute('aria-selected', record);
  $('uploadTab').setAttribute('aria-selected', String(!record));
}
function selectFile(file) {
  if (state.privacyActive) return;
  hideError();
  if (!file) return;
  if (file.size <= 0 || file.size > MAX_BYTES) return showError('Files must be between 1 byte and 80 MB.');
  state.file = file;
  $('chosenFile').hidden = false;
  $('chosenFile').textContent = `${file.name} · ${(file.size / 1024 / 1024).toFixed(1)} MB`;
  $('transcribeFileButton').disabled = !setup.ready || state.busy;
  setStatus('Audio file selected');
}
function formatClock(ms) { const total = Math.floor(ms / 1000); return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`; }
function stopTracks() { window.GO1Capture.release(state.stream); state.stream = null; }
function stopClock() { clearInterval(state.timer); state.timer = null; }
function setBusy(busy) {
  state.busy = busy;
  $('recordButton').disabled = state.privacyActive || busy || !setup.ready || !setup.whisperServer;
  $('transcribeFileButton').disabled = state.privacyActive || busy || !setup.ready || !state.file;
  $('recordTab').disabled = busy || state.privacyActive;
  $('uploadTab').disabled = busy || state.privacyActive;
  $('languageSelect').disabled = busy;
  $('liveToggle').disabled = busy || state.recording;
  $('latencyMode').disabled = busy || state.recording;
  $('sensitivitySelect').disabled = busy || state.recording;
  $('sourceSelect').disabled = busy || state.recording;
  $('translateToggle').disabled = busy;
  $('processingPane').hidden = !busy;
  renderCaptureState();
  if (busy) { $('emptyResult').hidden = true; $('transcriptContent').hidden = true; }
}
function resetResults() { state.result = null; if ($('generateFeedbackButton')) $('generateFeedbackButton').disabled = true; $('openReviewButton').disabled = true; $('copyButton').disabled = true; $('exportButton').disabled = true; $('exportMenu').hidden = true; $('emptyResult').hidden = true; $('transcriptContent').hidden = true; }
function renderResult(result, live = false) {
  if (state.privacyActive) return;
  state.result = result;
  $('emptyResult').hidden = true;
  $('transcriptContent').hidden = false;
  $('transcriptBody').textContent = result.text || '(No spoken words detected.)';
  $('resultLanguage').textContent = `Language: ${languageNames[result.language] || result.language || 'Unknown'}`;
  $('resultDuration').textContent = `Last timestamp: ${formatClock(result.durationMs || 0)}`;
  $('resultSegments').textContent = `${result.segments.length} segment${result.segments.length === 1 ? '' : 's'}`;
  const list = $('segmentList');
  list.replaceChildren();
  for (const segment of [...result.segments, ...(live ? result.provisional || [] : [])]) {
    const row = document.createElement('div'); row.className = 'segment' + (live && (result.provisional || []).includes(segment) ? ' provisional' : '');
    const time = document.createElement('time'); time.textContent = formatClock(segment.startMs); time.setAttribute('datetime', `PT${segment.startMs / 1000}S`);
    const text = document.createElement('p'); text.textContent = (segment.speaker?'['+segment.speaker+'] ':'')+segment.text;
    row.append(time, text); list.appendChild(row);
  }
  $('copyButton').disabled = !result.text;
  $('exportButton').disabled = live;
  $('openReviewButton').disabled = live || !result.text || state.recording;
  setStatus((live ? 'Recording • live captions may lag behind speech' : result.text ? 'Transcription completed' : 'No speech detected') + (result.droppedAudioMs > 0 ? ' · some audio could not be transcribed' : ''), live ? 'active' : 'success');
  if (result.latency?.count) renderLatency(result.latency);
  if (live) updateAssistCandidate(result);
  if (!live) {
    void reviewPractice(result);
    updateCoachAvailability();
    $('studioStatus').textContent = 'Practice recording complete. Review your transcript, then request feedback.';
  }
}
async function processBytes(bytes) {
  if (state.privacyActive || !setup.ready || state.busy) return;
  hideError(); clearInsights(); resetResults(); setBusy(true); setStatus('Processing locally...', 'active');
  $('processingMessage').textContent = 'Preparing transcription...';
  const epoch = privacyEpoch;
  try {
    const result = await window.go1.transcribe({
      bytes,
      language: $('languageSelect').value,
      translate: $('translateToggle').checked
    });
    if (epoch === privacyEpoch && !state.privacyActive) renderResult(result);
  } catch (error) {
    if (state.privacyActive || epoch !== privacyEpoch) return;
    $('emptyResult').hidden = false;
    showError(error);
  } finally { setBusy(false); }
}
function chooseMimeType() {
  const options = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'];
  return options.find(type => window.MediaRecorder?.isTypeSupported(type)) || '';
}
async function startLive(stream) {
  if (state.privacyActive) throw new Error('Exit presentation privacy mode before recording.');
  if (!window.AudioWorkletNode) throw new Error('AudioWorklet is not available; turn off Live captions to record first.');
  clearInsights();
  const id = await window.go1.startLive({ language: $('languageSelect').value, translate: $('translateToggle').checked, latencyMode: $('latencyMode').value, sensitivity: $('sensitivitySelect').value, audioSource: $('sourceSelect').value, assistancePermitted: $('assistConsent').checked });
  if (state.privacyActive) {
    await window.go1.cancelLive(id).catch(() => {});
    throw new Error('Presentation privacy mode is active; recording is disabled.');
  }
  state.liveId = id;
  resetLiveAssist($('automaticAnswers').checked ? 'Listening for a question… automatic guidance enabled.' : 'Listening for a question… review and click to request guidance.');
  try {
    const context = new AudioContext();
    state.audioContext = context;
    await context.audioWorklet.addModule('./pcm-worklet.js');
    wireLiveSources(stream,id);
    watchLiveInput(state.stream, id);
    context.onstatechange = () => {
      if (state.liveId !== id || state.stopping || state.privacyActive) return;
      notifyInput(context.state === 'running' ? currentInputState() : 'suspended');
    };
    await context.resume();
    await window.go1.readyLive(id);
    notifyInput(currentInputState());
    resetResults();
    $('emptyResult').hidden = false;
  } catch (error) {
    await window.go1.cancelLive(id).catch(() => {});
    state.liveId = null;
    throw error;
  }
}

function createLiveNodes(stream, id) {
  const context = state.audioContext;
  const channels = window.GO1Capture.channels(stream);
  const inputs = channels.length ? channels : [{ stream, source: undefined }];
  const nodes = [];
  try {
    for (const input of inputs) {
      const source = context.createMediaStreamSource(new MediaStream(input.stream.getAudioTracks()));
      const processor = new AudioWorkletNode(context, 'go1-pcm16-resampler');
      const gain = context.createGain();
      gain.gain.value = 0;
      processor.port.onmessage = event => {
        if (state.privacyActive || id !== state.liveId) return;
        if (event.data?.type === 'level') { renderAudioLevel(event.data.rms); return; }
        if (event.data?.type === 'pcm') window.go1.sendLiveChunk(id, event.data.bytes, input.source);
      };
      nodes.push({ source, processor, gain });
    }
    return nodes;
  } catch (error) { disconnectNodes(nodes); throw error; }
}
function connectLiveNodes(nodes) {
  for (const node of nodes) node.source.connect(node.processor).connect(node.gain).connect(state.audioContext.destination);
  state.liveNodes = nodes;
  state.worklet = nodes[0]?.processor;
  state.workletSource = nodes[0]?.source;
  state.silenceGain = nodes[0]?.gain;
}
function wireLiveSources(stream, id) { connectLiveNodes(createLiveNodes(stream, id)); }
function disconnectNodes(nodes) {
  for (const node of nodes || []) { node.source.disconnect(); node.processor.disconnect(); node.gain.disconnect(); }
}
function disconnectLiveNodes() { disconnectNodes(state.liveNodes); state.liveNodes = []; }
async function flushLiveAudio() {
  await Promise.all((state.liveNodes||[]).map(({processor})=>new Promise(resolve => {
    const oldHandler = processor.port.onmessage;
    let done = false;
    const finish = () => { if (done) return; done = true; clearTimeout(timeout); processor.port.onmessage = oldHandler; resolve(); };
    processor.port.onmessage = event => {
      if (event.data?.type === 'flushed') { finish(); return; }
      oldHandler?.(event);
    };
    const timeout = setTimeout(finish, 1000);
    processor.port.postMessage({ type: 'flush' });
  })));
}

async function cleanupLive() {
  disconnectLiveNodes();
  cancelAutomatic();$('automaticAnswers').checked=false;
  $('reconnectAudioButton').hidden = true;
  if (state.audioContext) state.audioContext.onstatechange = null;
  state.workletSource?.disconnect();
  state.worklet?.disconnect();
  state.silenceGain?.disconnect();
  state.worklet = null;
  state.workletSource = null;
  state.silenceGain = null;
  if (state.audioContext) await state.audioContext.close().catch(() => {});
  state.audioContext = null;
  stopTracks();
  renderAudioLevel();
}

async function acquireCaptureStream() {
  const epoch = privacyEpoch;
  return window.GO1Capture.acquire({
    source: $('sourceSelect').value, deviceId: $('microphoneDevice')?.value || '',
    requestMicrophone: () => window.go1.requestMicrophone(), prepareSystemAudio: () => window.go1.prepareSystemAudio(),
    mediaDevices: navigator.mediaDevices, allowed: () => !state.privacyActive && epoch === privacyEpoch,
    AudioContextImpl: AudioContext, MediaStreamImpl: MediaStream
  });
}

function currentInputState() {
  const tracks = state.stream?.getAudioTracks() || [];
  if (!tracks.length || tracks.some(track => track.readyState !== 'live')) return 'disconnected';
  if (tracks.some(track => track.muted)) return 'muted';
  return 'ready';
}
function notifyInput(input) {
  if (!state.liveId || state.privacyActive || state.stopping) return;
  state.inputState = input;
  window.go1.reportLiveInput(state.liveId, input);
  const notices = { muted: 'Audio input muted; session remains open.', disconnected: 'Audio disconnected. Reconnect audio to continue this session.', suspended: 'Audio paused. Reconnect audio to resume.' };
  if (notices[input]) setStatus(notices[input], 'active');
  $('reconnectAudioButton').hidden = false;
}
function watchLiveInput(stream, id) {
  for (const track of stream.getAudioTracks()) {
    const update = () => {
      if (state.stream === stream && state.liveId === id && !state.stopping) notifyInput(currentInputState());
    };
    track.addEventListener('mute', update);
    track.addEventListener('unmute', update);
    track.addEventListener('ended', update, { once: true });
  }
}
async function reconnectLiveAudio() {
  if (!state.liveId || state.stopping || state.privacyActive || state.reconnecting) return;
  const id = state.liveId;
  state.reconnecting = true;
  $('reconnectAudioButton').disabled = true;
  let replacement, replacementNodes, previousNodes;
  try {
    replacement = await acquireCaptureStream();
    if (state.liveId !== id || state.stopping || state.privacyActive || !state.audioContext) throw new Error('Recording was cancelled.');
    replacementNodes = createLiveNodes(replacement, id);
    await flushLiveAudio();
    if (state.liveId !== id || state.stopping || state.privacyActive || !state.audioContext) throw new Error('Recording was cancelled.');
    previousNodes = state.liveNodes;
    disconnectLiveNodes();
    connectLiveNodes(replacementNodes);
    await state.audioContext.resume();
    if (state.liveId !== id || state.stopping || state.privacyActive) throw new Error('Recording was cancelled.');
    const previous = state.stream;

    state.stream = replacement;
    watchLiveInput(replacement, id);
    window.GO1Capture.release(previous);
    replacement = null; replacementNodes = null; previousNodes = null;
    hideError(); notifyInput(currentInputState()); setStatus('Audio reconnected. Session continues.', 'active');
  } catch (error) {
    disconnectNodes(replacementNodes);
    window.GO1Capture.release(replacement);
    if (previousNodes && !state.privacyActive && !state.stopping && state.liveId === id && state.audioContext) {
      connectLiveNodes(previousNodes);
    }
    if (!state.privacyActive && state.liveId === id) showError(error);
  } finally {
    state.reconnecting = false;
    $('reconnectAudioButton').disabled = false;
  }
}
$('reconnectAudioButton').addEventListener('click', reconnectLiveAudio);

async function startRecording() {
  if (state.privacyActive || state.starting || state.recording || state.stopping || state.busy) return;
  state.starting = true;
  window.dispatchEvent(new Event('go1-capture-starting'));
  $('recordButton').disabled = true;
  renderCaptureState();
  hideError();
  if (!setup.ready || !setup.whisperServer || !window.MediaRecorder) {
    state.starting = false;
    $('recordButton').disabled = false;
    renderCaptureState();
    return showError(!setup.ready || !setup.whisperServer ? 'Install the local transcription engine and whisper-server first.' : 'This Electron version does not support MediaRecorder.');
  }
  try {
    const system = $('sourceSelect').value !== 'microphone';
    const stream = await acquireCaptureStream();
    const audioStream = new MediaStream(stream.getAudioTracks());
    state.stream = stream;
    for (const track of stream.getAudioTracks()) track.addEventListener('ended', () => {
      if (state.stream === stream && state.recording && !state.liveId && !state.stopping) stopRecording();
    }, { once: true });
    if ($('liveToggle').checked) {
      await startLive(audioStream);
      if (state.privacyActive) {
        await cleanupLive();
        if (state.liveId) await window.go1.cancelLive(state.liveId).catch(() => {});
        state.liveId = null;
        return;
      }
      state.recording = true;
      updateStudioState();
      renderCaptureState();
      state.startTime = Date.now();
      $('micCircle').classList.add('recording');
      $('recordButton').classList.add('danger');
      $('recordButton').textContent = 'Stop live recording';
      $('recordMessage').textContent = system ? 'Live system-audio transcription' : 'Live microphone transcription';
      $('liveToggle').disabled = true;
      $('latencyMode').disabled = true; $('sensitivitySelect').disabled = true;
      $('sourceSelect').disabled = true;
      $('languageSelect').disabled = true;
      $('translateToggle').disabled = true;
      setStatus('Listening for live speech...', 'active');
      state.timer = setInterval(() => {
        const elapsed = Date.now() - state.startTime;
        $('recordTimer').textContent = formatClock(elapsed);
        if (elapsed >= MAX_RECORD_MS) stopRecording();
      }, 250);
      return;
    }
    state.chunks = [];
    const mimeType = chooseMimeType();
    const recorder = mimeType ? new MediaRecorder(audioStream, { mimeType }) : new MediaRecorder(audioStream);
    state.recorder = recorder;
    $('sourceSelect').disabled = true;
    recorder.addEventListener('dataavailable', event => { if (event.data.size) state.chunks.push(event.data); });
    recorder.addEventListener('error', event => { stopRecording(); showError(event.error || 'Recording failed.'); });
    recorder.addEventListener('stop', async () => {
      if (recorder.go1Discard) return;
      stopClock(); stopTracks(); state.recording = false; $('sourceSelect').disabled = false;
      renderCaptureState(); renderAudioLevel(); renderAudioHealth(null);
      $('micCircle').classList.remove('recording');
      $('recordButton').textContent = 'Start recording';
      $('recordButton').classList.remove('danger');
      $('recordMessage').textContent = 'Recording stopped';
      try {
        const blob = new Blob(state.chunks, { type: recorder.mimeType || 'audio/webm' });
        state.chunks = [];
        if (!blob.size) throw new Error('The recording was empty. Please try again.');
        if (blob.size > MAX_BYTES) throw new Error('Recording is too large (maximum 80 MB).');
        await processBytes(new Uint8Array(await blob.arrayBuffer()));
      } catch (error) { showError(error); }
    }, { once: true });
    recorder.start(1000);
    state.recording = true;
    updateStudioState();
    renderCaptureState();
    state.startTime = Date.now();
    $('micCircle').classList.add('recording');
    $('recordButton').classList.add('danger');
    $('recordButton').textContent = 'Stop & transcribe';
    $('recordMessage').textContent = system ? 'Recording system playback audio' : 'Recording your microphone';
    setStatus(system ? 'Recording system playback...' : 'Recording microphone...', 'active');
    state.timer = setInterval(() => {
      const elapsed = Date.now() - state.startTime;
      $('recordTimer').textContent = formatClock(elapsed);
      if (elapsed >= MAX_RECORD_MS) stopRecording();
    }, 250);
  } catch (error) { await cleanupLive(); state.recording = false; showError(error); }
  finally {
    state.starting = false;
    updateStudioState();
    updateAssistAvailability();
    if (!state.recording && !state.privacyActive) $('recordButton').disabled = !setup.ready || !setup.whisperServer;
    else if (state.recording) $('recordButton').disabled = false;
    renderCaptureState();
  }
}
async function stopRecording() {
  if (state.liveId) {
    if (state.stopping) return;
    state.stopping = true;
    void window.go1.cancelLiveGuidance();
    resetLiveAssist('Live session finishing. Guidance stopped.');
    stopClock();
    setStatus('Finalizing live transcript...', 'active');
    $('recordMessage').textContent = 'Finishing transcription...';
    $('recordButton').disabled = true;
    const id = state.liveId;
    const epoch = privacyEpoch;
    try {
      await flushLiveAudio();
      await cleanupLive();
      const result = await window.go1.stopLive(id);
      if (epoch === privacyEpoch && !state.privacyActive) renderResult(result);
    } catch (error) { showError(error); }
    finally {
      state.liveId = null; state.stopping = false; state.recording = false;
      updateStudioState();
      updateCoachAvailability();
      updateAssistAvailability();
      renderCaptureState(); renderAudioLevel();
      $('micCircle').classList.remove('recording');
      $('recordButton').textContent = 'Start recording';
      $('recordButton').classList.remove('danger');
      $('recordButton').disabled = !setup.ready;
      $('recordMessage').textContent = 'Ready to record';
      $('sourceSelect').disabled = false;
      $('liveToggle').disabled = false;
      $('latencyMode').disabled = false; $('sensitivitySelect').disabled = false;
      $('languageSelect').disabled = false;
      $('translateToggle').disabled = false;
    }
    return;
  }
  stopClock();
  if (state.recorder?.state === 'recording') state.recorder.stop();
  else { stopTracks(); state.recording = false; updateStudioState(); renderCaptureState(); renderAudioLevel(); }
}
function getExportContent(format, result) {
  const f = ms => { const n = Math.max(0, Math.floor(ms)); const h = Math.floor(n / 3600000); const m = Math.floor(n % 3600000 / 60000); const s = Math.floor(n % 60000 / 1000); return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')},${String(n % 1000).padStart(3,'0')}`; };
  if (format === 'txt') return result.text;
  if (format === 'json') return JSON.stringify(result, null, 2);
  if (format === 'srt') return result.segments.map((s, i) => `${i+1}\n${f(s.startMs)} --> ${f(s.endMs)}\n${s.text}`).join('\n\n') + '\n';
  if (format === 'vtt') return 'WEBVTT\n\n' + result.segments.map(s => `${f(s.startMs).replace(',', '.')} --> ${f(s.endMs).replace(',', '.')}\n${s.text}`).join('\n\n') + '\n';
  throw new Error('Unsupported format');
}


// Presentation privacy is a visible, user-controlled redaction and recording stop.
// The app does not continue recording, transcribing, or answering while protected.
async function enablePresentationPrivacy() {
  if (state.privacyActive || state.privacyTransition) return;
  window.dispatchEvent(new Event('go1-workspace-mask'));
  state.privacyActive = true; // synchronous guard against late microphone permissions and UI updates
  coachRunning = false;
  void window.go1.cancelLiveGuidance();
  resetLiveAssist('Presentation privacy active; guidance and capture stopped.');
  $('feedbackOutput').textContent = '';
  $('feedbackOutput').hidden = true;
  $('generateFeedbackButton').disabled = true;
  $('cancelFeedbackButton').hidden = true;
  $('studioStatus').textContent = 'Practice paused for presentation privacy.';
  updateStudioState();
  privacyEpoch += 1;
  state.privacyTransition = true;
  // Call the main-process privacy gate immediately, before the first await.
  const backendPause = window.go1.pauseForPresentation();
  renderCaptureState(); renderAudioLevel();
  const button = $('privacyButton');
  button.disabled = true;
  $('privacyCurtain').hidden = false;
  $('privacyCurtainStatus').textContent = 'Stopping capture and clearing private content...';
  // Remove visible private content before any asynchronous IPC, audio, or model work.
  state.result = null;
  $('transcriptBody').textContent = '';
  $('segmentList').replaceChildren();
  $('transcriptContent').hidden = true;
  $('exportMenu').hidden = true;
  clearInsights();
  try {
    stopClock();
    state.stopping = true;
    if (state.recorder) {
      state.recorder.go1Discard = true;
      if (state.recorder.state !== 'inactive') state.recorder.stop();
    }
    // Stop input tracks immediately, even if the ASR worker is still busy.
    stopTracks();
    if (state.liveId) {
      const id = state.liveId;
      state.liveId = null;
      await cleanupLive();
      await window.go1.cancelLive(id).catch(() => {});
    }
    await backendPause;
    state.recording = false;
    renderCaptureState(); renderAudioLevel();
    state.stopping = false;
    state.recorder = null;
    state.chunks = [];
    state.file = null;
    $('chosenFile').hidden = true;
    $('chosenFile').textContent = '';
    $('fileInput').value = '';
    $('micCircle').classList.remove('recording');
    $('recordButton').textContent = 'Start recording';
    $('recordButton').classList.remove('danger');
    $('recordMessage').textContent = 'Ready to record';
    $('sourceSelect').disabled = false;
    $('liveToggle').disabled = false;
    $('latencyMode').disabled = false; $('sensitivitySelect').disabled = false;
    $('languageSelect').disabled = false;
    $('translateToggle').disabled = false;
    resetResults();
    clearInsights();
    $('transcriptBody').textContent = '';
    $('segmentList').replaceChildren();
    hideError();
    $('processingPane').hidden = true;
    $('exportMenu').hidden = true;
    $('privacyCurtainStatus').textContent = 'Microphone and playback capture stopped. Private transcripts cleared.';
  } catch (error) {
    $('privacyCurtainStatus').textContent = 'Capture was stopped locally. An additional background task may require attention: ' + String(error.message || error);
  } finally {
    state.privacyTransition = false;
    button.disabled = false;
    $('exitPrivacyButton').focus();
  }
}
async function disablePresentationPrivacy() {
  if (state.privacyTransition || !state.privacyActive) return;
  state.privacyTransition = true;
  $('exitPrivacyButton').disabled = true;
  try {
    // Resume must be acknowledged by the main process before capture can start.
    await window.go1.resumeFromPresentation();
    privacyEpoch += 1;
    state.privacyActive = false;
    window.dispatchEvent(new Event('go1-privacy-resumed'));
    renderCaptureState(); renderAudioLevel();
    $('privacyCurtain').hidden = true;
    $('privacyButton').disabled = false;
    setStatus('Presentation privacy ended — recording remains off');
    $('emptyResult').hidden = false;
    await checkSetup();
    updateStudioState();
    updateAssistAvailability();
  } catch (error) {
    $('privacyCurtainStatus').textContent = 'Could not exit privacy mode: ' + String(error.message || error);
  } finally {
    state.privacyTransition = false;
    $('exitPrivacyButton').disabled = false;
  }
}
// Visible mock-interview studio. Recording uses the existing explicit microphone path.
function practiceProfileFromForm() {
  return {
    role: $('studioRole').value,
    roleDescription: $('studioRoleDescription').value,
    jobDescription: $('studioJobDescription').value,
    language: $('studioLanguage').value,
    mode: $('studioMode').value,
    model: $('studioModel').value,
    answerFormat: $('answerFormat').value, answerLength: $('answerLength').value, answerTone: $('answerTone').value,
    instructions: $('answerInstructions').value, materialIds: window.GO1Library?.selectedIds() || []
  };
}
function populatePracticeProfile(profile) {
  for (const [id, key] of [
    ['studioRole','role'], ['studioRoleDescription','roleDescription'],
    ['studioJobDescription','jobDescription'], ['studioLanguage','language'],
    ['studioMode','mode'], ['studioModel','model'], ['answerFormat','answerFormat'],
    ['answerLength','answerLength'], ['answerTone','answerTone'], ['answerInstructions','instructions']
  ]) if (typeof profile?.[key] === 'string') $(id).value = profile[key];
  window.dispatchEvent(new CustomEvent('go1-profile-loaded', { detail: profile }));
}
function updateStudioState() {
  const locked = state.privacyActive || state.recording || state.starting || state.stopping || state.busy;
  $('launchPracticeButton').disabled = locked;
  $('savePracticeButton').disabled = locked;
  for (const field of $('studioForm').querySelectorAll('input,textarea,select')) field.disabled = locked;
  if (state.recording) $('studioStatus').textContent = 'Live captions active · stop recording when your discussion ends.';
  updateAssistAvailability();
}
function updateCoachAvailability() {
  $('generateFeedbackButton').disabled = coachRunning || state.privacyActive || state.recording || state.starting || state.busy || state.stopping || !state.result || state.result.isLive || !(state.result.text || '').trim();
}
async function saveStudioProfile() {
  if (state.privacyActive || state.recording || state.busy) throw new Error('Finish the current practice session before changing its context.');
  const result = await window.go1.savePracticeProfile(practiceProfileFromForm());
  populatePracticeProfile(result);
  $('studioStatus').textContent = `Saved ${result.role} context locally.`;
  return result;
}
$('assistConsent').addEventListener('change', () => { cancelAutomatic(); if (!$('assistConsent').checked) $('automaticAnswers').checked = false; updateAssistAvailability(); });
$('automaticAnswers').addEventListener('change', () => { cancelAutomatic(); if (!$('automaticAnswers').checked) void window.go1.cancelLiveGuidance().catch(() => {}); });
$('assistQuestion').addEventListener('input', () => { assistQuestionEdited = true; cancelAutomatic(); updateAssistAvailability(); void window.go1.setCompanionQuestion($('assistQuestion').value).catch(() => {}); });
$('showCompanionButton').addEventListener('click', async () => {
  if (!state.recording || state.privacyActive) return;
  try { await window.go1.showCompanion(); } catch (error) { $('assistStatus').textContent = String(error.message || error); }
});
$('assistGenerate').addEventListener('click', async () => {
  if (assistRunning || !state.liveId || !state.recording || state.privacyActive || !$('assistConsent').checked) return;
  const question = $('assistQuestion').value.trim();
  if (question.length < 4) return;
  assistRunning = true;
  const epoch = ++assistRequestEpoch;
  const privacyAtRequest = privacyEpoch;
  $('assistOutput').hidden = false;
  $('assistOutput').textContent = '';
  $('assistStatus').textContent = 'Requesting AI talking points...';
  updateAssistAvailability();
  try {
    const answer = await window.go1.generateLiveGuidance({question, context: state.result?.text?.slice(-10000) || ''});
    if (epoch === assistRequestEpoch && privacyAtRequest === privacyEpoch && !state.privacyActive) {
      window.GO1RichText.render($('assistOutput'), answer.guidance);
      $('assistStatus').textContent = 'Guidance ready. Verify accuracy before relying on it.';
    }
  } catch (error) {
    if (epoch === assistRequestEpoch && !state.privacyActive) $('assistStatus').textContent = String(error.message || error);
  } finally {
    if (epoch === assistRequestEpoch) { assistRunning = false; updateAssistAvailability(); }
  }
});
$('assistCancel').addEventListener('click', () => {
  cancelAutomatic();$('automaticAnswers').checked=false;
  assistRequestEpoch++;
  assistRunning = false;
  void window.go1.cancelLiveGuidance();
  $('assistStatus').textContent = 'Guidance canceled.';
  updateAssistAvailability();
});
window.go1.onAudioHealth(({ id, health }) => {
  if (state.privacyActive || !state.liveId || id !== state.liveId) return;
  renderAudioHealth(health);
});
window.go1.onAssistChunk(({delta}) => {
  if (!assistRunning || state.privacyActive) return;
  const output = $('assistOutput');
  if (output.textContent.length < 14000) output.textContent += delta;
});

$('savePracticeButton').addEventListener('click', async () => {
  try { await saveStudioProfile(); } catch (error) { $('studioStatus').textContent = error.message || String(error); }
});
$('studioForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (state.privacyActive || state.recording || state.starting || state.busy) return;
  $('studioStatus').textContent = 'Preparing local interview practice...';
  try {
    const saved = await saveStudioProfile();
    if (!setup.ready || !setup.whisperServer) throw new Error('Install a multilingual Whisper model before launching.');
    chooseMode('record');
    // Preserve an explicitly selected audio source; never switch to call audio automatically.
    if (!['microphone','system','both'].includes($('sourceSelect').value)) $('sourceSelect').value = 'microphone';
    $('languageSelect').value = saved.language;
    $('liveToggle').checked = true;
    $('translateToggle').checked = false;
    // Preserve the user's selected responsiveness and speech sensitivity.
    $('feedbackOutput').hidden = true;
    $('feedbackOutput').textContent = '';
    $('feedbackStatus').textContent = 'Finish your practice recording to enable feedback.';
    await startRecording();
    if (state.recording) {
      $('studioStatus').textContent = 'Live session active. You can request guidance where assistance is permitted.';
      $('recordPanel').scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else $('studioStatus').textContent = 'Recording did not start. Check microphone permissions and local model setup.';
  } catch (error) { $('studioStatus').textContent = error.message || String(error); }
  finally { updateStudioState(); }
});
$('checkCoachButton').addEventListener('click', async () => {
  $('studioAiStatus').textContent = 'Checking selected AI service...';
  try {
    const status = await window.go1.localCoachStatus();
    $('studioAiStatus').textContent = status.cloud ? status.message : status.online
      ? `Ollama online · ${status.models.length} model(s): ${status.models.slice(0, 4).join(', ') || 'none installed'}`
      : status.message || 'Ollama unavailable.';
  } catch (error) { $('studioAiStatus').textContent = error.message || String(error); }
});
$('generateFeedbackButton').addEventListener('click', async () => {
  if (coachRunning || state.privacyActive || state.recording || state.busy || !state.result?.text) return;
  coachRunning = true;
  const epoch = privacyEpoch;
  $('feedbackOutput').textContent = '';
  $('feedbackOutput').hidden = false;
  $('feedbackStatus').textContent = 'AI coaching in progress...';
  $('cancelFeedbackButton').hidden = false;
  updateCoachAvailability();
  try {
    await saveStudioProfile();
    if (epoch !== privacyEpoch || state.privacyActive) return;
    const result = await window.go1.getPracticeFeedback(state.result.text);
    if (epoch === privacyEpoch && !state.privacyActive) {
      window.GO1RichText.render($('feedbackOutput'), result.feedback);
      $('feedbackStatus').textContent = 'Practice feedback complete. Review critically; AI can make mistakes.';
    }
  } catch (error) { if (epoch === privacyEpoch && !state.privacyActive) $('feedbackStatus').textContent = String(error.message || error); }
  finally { coachRunning = false; $('cancelFeedbackButton').hidden = true; updateCoachAvailability(); }
});
$('cancelFeedbackButton').addEventListener('click', () => {
  $('feedbackStatus').textContent = 'Cancelling local AI feedback...';
  window.go1.cancelPracticeFeedback();
});
window.go1.onCoachChunk(({ delta }) => {
  if (!coachRunning || state.privacyActive) return;
  const output = $('feedbackOutput');
  if (output.textContent.length < 24000) output.textContent += delta;
});
window.go1.loadPracticeProfile().then(populatePracticeProfile).catch(() => {});
updateStudioState();
updateCoachAvailability();
const platformHelp = Object.freeze({
  meet: 'Google Meet: Present now → A tab or A window. Sharing your entire screen may expose any visible app, including GO1.',
  teams: 'Microsoft Teams: Share → Window, or select a window in the macOS sharing picker. Entire-screen sharing may expose GO1.',
  zoom: 'Zoom: Share → choose a specific application window. Entire-desktop sharing may expose any visible app, including GO1.'
});
function updatePlatformHelp() { $('meetingHelp').textContent = platformHelp[$('meetingPlatform').value] || platformHelp.meet; }
$('meetingPlatform').addEventListener('change', updatePlatformHelp);
$('shareSafeButton').addEventListener('click', enablePresentationPrivacy);
updatePlatformHelp();
renderCaptureState(); renderAudioLevel();
$('privacyButton').addEventListener('click', enablePresentationPrivacy);
$('exitPrivacyButton').addEventListener('click', disablePresentationPrivacy);
// Main process remains able to stop capture even if GO1 is not the foreground window.
window.go1.onPrivacyActivated(() => { enablePresentationPrivacy(); });
// In-window fallback for systems where the OS has reserved the global shortcut.
document.addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.code === 'Digit9') {
    event.preventDefault();
    enablePresentationPrivacy();
  }
});
window.go1.privacyInfo().then(info => {
  const label = $('privacyShortcutStatus');
  if (label) label.textContent = info.registered
    ? 'Emergency shortcut: ⌘⇧9 on Mac / Ctrl+Shift+9 on Windows. Immediately stops capture.'
    : 'Global shortcut was unavailable (possibly used by another app). Use the Stop capture button.';
  if (info.paused) enablePresentationPrivacy();
}).catch(() => { if ($('privacyShortcutStatus')) $('privacyShortcutStatus').textContent = 'Use Stop capture & mask transcript before presenting.'; });

$('recordTab').addEventListener('click', () => chooseMode('record'));
$('uploadTab').addEventListener('click', () => chooseMode('upload'));
$('recordButton').addEventListener('click', () => state.recording ? stopRecording() : startRecording());
$('transcribeFileButton').addEventListener('click', async () => {
  if (!state.file) return;
  try { await processBytes(new Uint8Array(await state.file.arrayBuffer())); } catch (error) { showError(error); }
});
$('dropZone').addEventListener('click', () => $('fileInput').click());
$('dropZone').addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); $('fileInput').click(); } });
$('fileInput').addEventListener('change', event => selectFile(event.target.files?.[0]));
$('dropZone').addEventListener('dragover', event => { event.preventDefault(); $('dropZone').classList.add('drag'); });
$('dropZone').addEventListener('dragleave', () => $('dropZone').classList.remove('drag'));
$('dropZone').addEventListener('drop', event => { event.preventDefault(); $('dropZone').classList.remove('drag'); selectFile(event.dataTransfer.files?.[0]); });
$('recheckButton').addEventListener('click', checkSetup);
$('cancelButton').addEventListener('click', async () => { $('processingMessage').textContent = 'Cancelling...'; await window.go1.cancel(); });
$('openReviewButton').addEventListener('click', async () => {
  if (state.privacyActive || state.recording || state.busy || !state.result || state.result.isLive) return;
  try { await window.go1.openReview(state.result); } catch (error) { showError(error); }
});
$('copyButton').addEventListener('click', async () => { if (state.result) { await window.go1.copy(state.result.text); setStatus('Transcript copied', 'success'); } });
$('exportButton').addEventListener('click', () => { $('exportMenu').hidden = !$('exportMenu').hidden; });
$('exportMenu').addEventListener('click', async event => {
  const format = event.target.closest('[data-format]')?.dataset.format;
  if (!format || !state.result) return;
  $('exportMenu').hidden = true;
  try { await window.go1.save(format, getExportContent(format, state.result)); }
  catch (error) { showError(error); }
});
window.go1.onStage(message => { if (state.privacyActive) return; $('processingMessage').textContent = message; setStatus(message, 'active'); });
window.go1.onLiveUpdate(({ id, result }) => { if (!state.privacyActive && id === state.liveId) renderResult(result, result.isLive); });
window.go1.onLiveStatus(({ id, status }) => {
  if (state.privacyActive) return;
  if (id !== state.liveId) return;
  if (status.type === 'warning') { setStatus(status.message, 'active'); return; }
  if (status.type === 'speech-end') setStatus('Waiting for more speech. Session remains open.', 'active');
  if (status.type === 'error') { showError(status.message); stopRecording(); return; }
  if (status.type === 'transcribing') setStatus(`Live recognition • processed through ${formatClock(status.throughMs)} • queue ${status.backlog || 1}`, 'active');
  if (status.type === 'latency') renderLatency(status.stats);
});
clearInsights();
updateAssistAvailability();
checkSetup();

// Model installation is a user-driven action; never download anything on launch.
$('installModelButton').addEventListener('click', async () => {
  const id = $('modelSelect').value;
  try {
    state.modelDownloading = true;
    $('installModelButton').disabled = true;
    $('cancelModelButton').hidden = false;
    $('modelProgress').textContent = `Preparing ${id} download...`;
    await window.go1.installModel(id);
    // After installation, switch only if the model is present.
    const result = await window.go1.selectModel(id);
    setup = result;
    renderSetup(setup);
    $('modelProgress').textContent = `${id} installed and selected.`;
  } catch (error) { showError(error); }
  finally {
    state.modelDownloading = false;
    $('installModelButton').disabled = false;
    $('cancelModelButton').hidden = true;
    await checkSetup();
  }
});
$('cancelModelButton').addEventListener('click', () => window.go1.cancelModelDownload());
window.go1.onModelProgress(data => {
  const percent = data.total ? `${Math.round(100 * data.written / data.total)}%` : `${(data.written / 1024 / 1024).toFixed(1)} MB`;
  $('modelProgress').textContent = `Downloading ${data.id} • ${percent}`;
});

$('installVadButton').addEventListener('click', async () => {
  try {
    $('installVadButton').disabled = true;
    $('modelProgress').textContent = 'Installing optional Silero VAD model...';
    await window.go1.installModel('silero');
    $('modelProgress').textContent = 'Silero installed. Restart GO1 to enable VAD in the local Whisper worker.';
  } catch (error) { showError(error); }
  finally { $('installVadButton').disabled = false; }
});


// Report API state without claiming that a meeting receiver cannot see the app.
function renderProtection(info) {
  const presentation = info.presentation;
  $('liveDockToggle').checked = presentation?.enabled === true;
  $('liveDockToggle').disabled = !presentation?.supported;
  $('liveDockStatus').textContent = !presentation?.supported ? 'Dock control is available on macOS.'
    : presentation.error ? `Dock control needs attention: ${presentation.error}`
      : presentation.dockVisible === false ? 'GO1 Dock icon hidden. The companion and processing remain active.'
        : 'GO1 Dock icon visible. Closing the companion or returning to the workspace restores it.';
  $('captureProtectionToggle').checked = info.enabled;
  $('captureProtectionToggle').disabled = !info.supported;
  const failures = info.windows.filter(w => w.error).map(w => `${w.role}: ${w.error}`);
  $('captureProtectionStatus').textContent = failures.length
    ? `Protection needs attention — ${failures.join('; ')}`
    : !info.supported ? 'Capture protection unavailable on this platform.'
      : !info.enabled ? 'Capture protection off. GO1 windows may be shared.'
        : info.allApplied ? `Protection requested for ${info.windows.length} window(s). Receiver view not verified.`
          : 'Protection requested but not applied to every window.';
  $('captureProtectionLimitation').textContent = info.limitation;
  const activity = info.activity || {};
  $('protectedActivityStatus').textContent = activity.paused
    ? 'Stop & mask is active. Transcription and AI are stopped. Exit that mode before starting a new session.'
    : activity.liveSession
      ? `Live session active · transcription enabled · AI ${activity.aiRunning ? 'generating' : activity.aiEnabled ? 'enabled' : 'not enabled for this session'}. Capture protection does not pause processing.`
      : 'Ready for a live session. Capture protection leaves transcription and AI available; it does not start recording.';
}
async function refreshProtection() {
  try { renderProtection(await window.go1.captureProtectionInfo()); }
  catch (error) { $('captureProtectionStatus').textContent = `Cannot read protection status: ${error.message || error}`; }
}
$('captureProtectionToggle').addEventListener('change', async event => {
  const toggle = event.target;
  toggle.disabled = true;
  try { renderProtection(await window.go1.setCaptureProtection(toggle.checked)); }
  catch (error) {
    await refreshProtection();
    $('captureProtectionStatus').textContent = `Could not save protection preference: ${error.message || error}. Refresh status to inspect current protection.`;
  } finally { toggle.disabled = false; }
});
$('refreshProtectionButton').addEventListener('click', refreshProtection);
window.go1.onCaptureProtectionChanged(renderProtection);
window.addEventListener('focus', refreshProtection);
void refreshProtection();

$('liveDockToggle').addEventListener('change', async event => {
  const control = event.target;
  control.disabled = true;
  try { renderProtection(await window.go1.setLiveDockHidden(control.checked)); }
  catch (error) { $('liveDockStatus').textContent = `Could not save Dock preference: ${error.message || error}`; }
  finally { control.disabled = false; }
});
