'use strict';
const { VadLiveSession } = require('./vad-live');
const { LatencyTracker } = require('./latency');

// Source attribution only: multiple voices on one channel share its label.
class SourceLiveSession {
  constructor(options) {
    this.children = {};
    this.stopped = false;
    this.cancelled = false;
    this.translate = options.translate === true;
    this.latency = new LatencyTracker();
    let inference = Promise.resolve();
    for (const source of ['microphone', 'system']) {
      this.children[source] = new VadLiveSession({
        ...options,
        // One persistent Whisper worker serves both independent VAD queues.
        transcribeWindow: (pcm, opts) => {
          const job = inference.catch(() => {}).then(() => {
            if (this.cancelled || options.signal?.aborted) throw Error('Cancelled.');
            return options.transcribeWindow(pcm, opts);
          });
          inference = job;
          return job;
        },
        onUpdate: () => options.onUpdate?.(this.snapshot()),
        onStatus: status => {
          if (status.type === 'latency') status = { ...status, stats: this.latency.record(status.measurement) };
          options.onStatus?.({ ...status, source });
        }
      });
    }
  }
  append(bytes, source) {
    if (!Object.hasOwn(this.children, source)) throw Error('A separated audio frame needs its source.');
    this.children[source].append(bytes);
  }
  snapshot() {
    const parts = Object.entries(this.children).map(([source, session]) => ({ source, result: session.snapshot() }));
    const segments = parts.flatMap(({ source, result }) => result.segments.map(segment => ({
      ...segment, source, speaker: source === 'microphone' ? 'Microphone' : 'System audio'
    }))).sort((a, b) => a.startMs - b.startMs || a.source.localeCompare(b.source));
    return {
      text: segments.map(segment => `[${segment.speaker}] ${segment.text}`).join('\n'),
      segments,
      language: parts.find(part => !['auto', 'unknown'].includes(part.result.language))?.result.language || 'auto',
      durationMs: Math.max(0, ...parts.map(part => part.result.durationMs)),
      translatedToEnglish: this.translate,
      latency: this.latency.snapshot(),
      isLive: !this.stopped,
      sourceSeparated: true,
      speakerAttribution: 'Audio source only; multiple people on one source are not separated.',
      gaps: parts.flatMap(part => part.result.gaps.map(gap => ({ ...gap, source: part.source }))),
      droppedAudioMs: parts.reduce((sum, part) => sum + part.result.droppedAudioMs, 0)
    };
  }
  async stop() {
    this.stopped = true;
    await Promise.all(Object.values(this.children).map(session => session.stop()));
    return this.snapshot();
  }
  cancel() {
    this.cancelled = this.stopped = true;
    for (const session of Object.values(this.children)) session.cancel();
  }
}
module.exports = { SourceLiveSession };
