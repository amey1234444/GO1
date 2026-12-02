'use strict';
class AutomaticAnswerGate {
  constructor({ cooldownMs = 15000, maxRequests = 20 } = {}) {
    this.cooldownMs = cooldownMs;
    this.maxRequests = maxRequests;
    this.reset();
  }
  reset() { this.seen = new Set(); this.last = -Infinity; this.count = 0; }
  claim(question, now = Date.now()) {
    const key = String(question).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    if (key.length < 4 || this.seen.has(key) || this.count >= this.maxRequests || now - this.last < this.cooldownMs) return false;
    // Failed requests also consume the budget; repeated provider errors cannot loop.
    this.seen.add(key);
    this.last = now;
    this.count++;
    return true;
  }
}
if (typeof module !== 'undefined') module.exports = { AutomaticAnswerGate };
if (typeof window !== 'undefined') window.AutomaticAnswerGate = AutomaticAnswerGate;
