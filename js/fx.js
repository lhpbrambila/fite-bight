/**
 * ============================================================================
 * FX.JS — ÁUDIO SINTETIZADO (WebAudio), VIBRAÇÃO E PREFERÊNCIAS DO APARELHO
 * ============================================================================
 * Sem arquivos de áudio: funciona 100% offline. Preferências ficam no aparelho
 * (localStorage), não no save/nuvem. Qualquer falha de áudio é silenciosa.
 */
const KEY = 'noctis_dominion_settings_v1';
const DEFAULTS = { sfx: true, vibrate: true, animateCombat: true, ambient: false, volume: 0.6 };

export const FX = {
  settings: { ...DEFAULTS },
  ctx: null,
  master: null,
  noiseBuf: null,
  ambient: null,

  load() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { saved = null; }
    if (saved && typeof saved === 'object') {
      for (const k of Object.keys(DEFAULTS)) {
        if (typeof saved[k] === typeof DEFAULTS[k]) this.settings[k] = saved[k];
      }
    } else {
      // Primeira execução: respeita "reduzir movimento" do sistema.
      try {
        if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
          this.settings.animateCombat = false;
          this.settings.vibrate = false;
        }
      } catch { /* ignora */ }
    }
    this.settings.volume = Math.min(1, Math.max(0, Number(this.settings.volume) || DEFAULTS.volume));
  },

  save() {
    try { localStorage.setItem(KEY, JSON.stringify(this.settings)); } catch { /* ignora */ }
  },

  set(key, value) {
    this.settings[key] = value;
    this.save();
    if (key === 'ambient') (value ? this.startAmbient() : this.stopAmbient());
    if (key === 'volume' && this.master) this.master.gain.value = this.settings.volume * 0.5;
  },

  /** Deve ser chamado dentro de um gesto do usuário (política de autoplay dos navegadores). */
  unlock() {
    try {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return false;
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.gain.value = this.settings.volume * 0.5;
        this.master.connect(this.ctx.destination);
      }
      if (this.ctx.state === 'suspended') this.ctx.resume();
      if (this.settings.ambient && !this.ambient) this.startAmbient();
      return true;
    } catch { return false; }
  },

  _noise() {
    if (this.noiseBuf) return this.noiseBuf;
    const len = Math.floor(this.ctx.sampleRate * 0.6);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this.noiseBuf = buf;
    return buf;
  },

  _osc(type, f0, f1, dur, vol, when = 0) {
    const t = this.ctx.currentTime + when;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1 && f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + dur + 0.05);
  },

  _burst(dur, vol, lo = 200, hi = 4000, when = 0) {
    const t = this.ctx.currentTime + when;
    const src = this.ctx.createBufferSource();
    src.buffer = this._noise();
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(hi, t);
    bp.frequency.exponentialRampToValueAtTime(Math.max(40, lo), t + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(bp); bp.connect(g); g.connect(this.master);
    src.start(t); src.stop(t + dur + 0.05);
  },

  play(name) {
    if (!this.settings.sfx || !this.ctx || this.ctx.state !== 'running') return;
    try {
      switch (name) {
        case 'click':  this._osc('triangle', 520, 380, 0.05, 0.05); break;
        case 'hit':    this._burst(0.14, 0.5, 120, 1800); this._osc('sine', 150, 55, 0.14, 0.4); break;
        case 'crit':   this._burst(0.2, 0.6, 200, 5000); this._osc('sawtooth', 420, 90, 0.22, 0.25); this._osc('sine', 880, 660, 0.18, 0.12, 0.03); break;
        case 'dodge':  this._burst(0.22, 0.25, 300, 3000); break;
        case 'skill':  [392, 523, 659].forEach((f, i) => this._osc('triangle', f, f * 1.02, 0.16, 0.14, i * 0.06)); break;
        case 'bleed':  this._osc('sine', 220, 110, 0.18, 0.18); break;
        case 'heal':   this._osc('sine', 440, 660, 0.25, 0.14); break;
        case 'boss':   this._osc('sawtooth', 70, 45, 0.7, 0.3); this._osc('sine', 55, 40, 0.9, 0.4); break;
        case 'win':    [392, 494, 587, 784].forEach((f, i) => this._osc('triangle', f, f, 0.28, 0.16, i * 0.09)); break;
        case 'lose':   [330, 262, 196].forEach((f, i) => this._osc('sine', f, f * 0.96, 0.32, 0.16, i * 0.13)); break;
        case 'levelup':[523, 659, 784, 1046].forEach((f, i) => this._osc('triangle', f, f, 0.3, 0.17, i * 0.08)); break;
        case 'drop':   this._osc('sine', 1318, 1318, 0.22, 0.12); this._osc('sine', 1760, 1760, 0.3, 0.1, 0.07); break;
        case 'coin':   this._osc('square', 988, 1319, 0.12, 0.06); break;
        default: break;
      }
    } catch { /* silencioso */ }
  },

  vibrate(pattern) {
    if (!this.settings.vibrate) return;
    try { navigator.vibrate?.(pattern); } catch { /* ignora */ }
  },

  startAmbient() {
    if (!this.ctx || this.ambient) return;
    try {
      const t = this.ctx.currentTime;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.05, t + 3);
      g.connect(this.master);
      const a = this.ctx.createOscillator(); a.type = 'sawtooth'; a.frequency.value = 55;
      const b = this.ctx.createOscillator(); b.type = 'sawtooth'; b.frequency.value = 55.6;
      const lp = this.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 180;
      const lfo = this.ctx.createOscillator(); lfo.frequency.value = 0.07;
      const lfoGain = this.ctx.createGain(); lfoGain.gain.value = 70;
      lfo.connect(lfoGain); lfoGain.connect(lp.frequency);
      a.connect(lp); b.connect(lp); lp.connect(g);
      a.start(); b.start(); lfo.start();
      this.ambient = { a, b, lfo, g };
    } catch { this.ambient = null; }
  },

  stopAmbient() {
    if (!this.ambient || !this.ctx) return;
    try {
      const { a, b, lfo, g } = this.ambient;
      const t = this.ctx.currentTime;
      g.gain.cancelScheduledValues(t);
      g.gain.setValueAtTime(Math.max(0.0001, g.gain.value), t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.8);
      [a, b, lfo].forEach(o => o.stop(t + 0.9));
    } catch { /* ignora */ }
    this.ambient = null;
  }
};
