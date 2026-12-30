/**
 * Efeitos Sonoros Procedurais 100% Offline (Web Audio API) + Vibração Háptica Mobile
 * Zero arquivos externos de áudio necessários!
 */

(function (global) {
  class SoundFX {
    constructor() {
      this.ctx = null;
      this.enabled = localStorage.getItem('fdp_sfx_enabled') !== 'false';
      this.hapticsEnabled = true;
    }

    ensureContext() {
      if (!this.enabled) return null;
      if (!this.ctx) {
        const AudioCtx = global.AudioContext || global.webkitAudioContext;
        if (AudioCtx) this.ctx = new AudioCtx();
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }

    toggle() {
      this.enabled = !this.enabled;
      localStorage.setItem('fdp_sfx_enabled', String(this.enabled));
      if (this.enabled) this.playTap();
      return this.enabled;
    }

    vibrate(pattern) {
      if (!this.hapticsEnabled) return;
      if (navigator && typeof navigator.vibrate === 'function') {
        try {
          navigator.vibrate(pattern);
        } catch (_) {}
      }
    }

    playTone(freq, duration, type = 'sine', volume = 0.14, delay = 0, endFreq = null) {
      const ctx = this.ensureContext();
      if (!ctx) return;
      const now = ctx.currentTime + delay;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (endFreq) {
        osc.frequency.exponentialRampToValueAtTime(endFreq, now + duration);
      }
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(volume, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    }

    playTap() {
      this.vibrate(12);
      this.playTone(520, 0.055, 'triangle', 0.1, 0, 320);
    }

    playCardSelect() {
      this.vibrate(18);
      this.playTone(440, 0.07, 'triangle', 0.12, 0, 660);
    }

    playSubmit() {
      this.vibrate([20, 30, 35]);
      this.playTone(392, 0.09, 'triangle', 0.14, 0);
      this.playTone(587.33, 0.14, 'triangle', 0.15, 0.08);
    }

    playFlip() {
      this.vibrate(30);
      this.playTone(220, 0.11, 'sawtooth', 0.09, 0, 540);
    }

    playReaction() {
      this.vibrate(10);
      this.playTone(680 + Math.random() * 220, 0.08, 'sine', 0.08, 0, 920);
    }

    playNewRound() {
      this.vibrate([25, 40, 25]);
      this.playTone(330, 0.1, 'triangle', 0.13, 0);
      this.playTone(440, 0.1, 'triangle', 0.13, 0.1);
      this.playTone(554.37, 0.18, 'triangle', 0.15, 0.2);
    }

    playWinRound() {
      this.vibrate([40, 50, 80, 50, 120]);
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((n, idx) => {
        this.playTone(n, idx === 3 ? 0.35 : 0.11, 'triangle', 0.16, idx * 0.09);
      });
    }
  }

  global.SFX = new SoundFX();
})(typeof window !== 'undefined' ? window : globalThis);
