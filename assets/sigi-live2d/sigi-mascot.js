/**
 * Sigi Hybrid Live2D Mascot Loader & Controller
 * ---------------------------------------------
 * Unified mount API that seamlessly supports BOTH:
 *   1. Built-in 2.5D Live2D-style PNG Rig Engine (default, zero external deps, uses sigiAssets/)
 *   2. Native Live2D Cubism 4 (.model3.json + .moc3) via PIXI + pixi-live2d-display
 *      whenever `cubismModelUrl` is provided and reachable.
 */

import { SigiRigEngine } from './sigi-rig-engine.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/**
 * Wrapper around pixi-live2d-display Live2DModel exposing the exact same API
 * as SigiRigEngine, so app pages never need to know which backend is active.
 */
class CubismModelAdapter {
  constructor(container, app, model, options = {}) {
    this.backend = 'cubism';
    this.container = container;
    this.app = app;
    this.model = model;
    this.options = options;
    this.state = options.initialState || 'idle';
    this.manualOverrides = {};
    this.cursorTracking = options.cursorTracking !== false;
    this.destroyed = false;
    this.audioAnalyser = null;
    this.audioTimeBuf = null;
    this.activeAudioEl = null;

    this._fitModel();
    this._bindEvents();
    this._startTicker();
  }

  _fitModel() {
    const w = this.app.renderer.width;
    const h = this.app.renderer.height;
    const bounds = this.model.getLocalBounds();
    const scale = Math.min(w / Math.max(bounds.width, 1), h / Math.max(bounds.height, 1)) * 0.96;
    this.model.scale.set(scale);
    this.model.anchor.set(0.5, 1);
    this.model.position.set(w * 0.5, h);
  }

  _bindEvents() {
    this._onResize = () => {
      if (this.destroyed) return;
      this.app.resize();
      this._fitModel();
    };
    this._onPointerMove = (e) => {
      if (!this.cursorTracking || this.destroyed) return;
      const rect = this.app.view.getBoundingClientRect();
      this.model.focus(e.clientX - rect.left, e.clientY - rect.top);
    };
    window.addEventListener('resize', this._onResize, { passive: true });
    window.addEventListener('pointermove', this._onPointerMove, { passive: true });
  }

  _startTicker() {
    this._tick = () => {
      if (this.destroyed) return;
      const core = this.model.internalModel?.coreModel;
      if (!core) return;

      // Apply audio lip-sync to ParamMouthOpenY if active
      if (this.audioAnalyser && this.activeAudioEl && !this.activeAudioEl.paused) {
        this.audioAnalyser.getByteTimeDomainData(this.audioTimeBuf);
        let sumSq = 0;
        for (let i = 0; i < this.audioTimeBuf.length; i++) {
          const v = (this.audioTimeBuf[i] - 128) / 128;
          sumSq += v * v;
        }
        const open = clamp((Math.sqrt(sumSq / this.audioTimeBuf.length) - 0.015) * 5.0, 0, 1);
        core.setParameterValueById('ParamMouthOpenY', open);
      }

      // Apply manual Live2D parameter overrides
      for (const [id, val] of Object.entries(this.manualOverrides)) {
        core.setParameterValueById(id, val);
      }
    };
    this.app.ticker.add(this._tick);
  }

  setState(nextState, durationMs = 0) {
    clearTimeout(this._stateTimer);
    this.state = nextState || 'idle';
    // Trigger matching Cubism motion/expression groups if defined in model3.json
    try {
      const motionMap = {
        idle: 'Idle',
        greeting: 'TapBody',
        connecting: 'Connecting',
        listening: 'Listening',
        thinking: 'Thinking',
        speaking: 'Speaking',
        success: 'Success',
        farewell: 'Farewell',
        apologetic: 'Apologetic',
        error: 'Apologetic',
      };
      const group = motionMap[this.state];
      if (group) this.model.motion?.(group);
      this.model.expression?.(this.state);
    } catch {}
    if (this.options.onStateChange) this.options.onStateChange(this.state);
    if (durationMs > 0) {
      this._stateTimer = setTimeout(() => this.setState('idle'), durationMs);
    }
  }

  getState() { return this.state; }
  setParam(id, val) {
    if (val === null || val === undefined) delete this.manualOverrides[id];
    else this.manualOverrides[id] = val;
  }
  clearManualOverrides() { this.manualOverrides = {}; }
  getParams() { return { ...this.manualOverrides }; }
  setForcedViseme() {}
  setCursorTracking(enabled) { this.cursorTracking = Boolean(enabled); }
  setDebugSkeleton() {}
  setShowHitZones() {}
  setIdleBehaviors() {}
  setPhysics() {}
  lookAt(nx, ny) {
    const rect = this.app.view.getBoundingClientRect();
    this.model.focus(rect.width * (0.5 + nx * 0.5), rect.height * (0.5 + ny * 0.5));
  }
  triggerWave() { this.setState('greeting', 2400); }
  triggerHeadpat() { this.model.motion?.('TapHead'); }
  triggerNoseBoop() { this.model.motion?.('TapHead'); }
  triggerIdea() {}
  triggerWink() {}
  wakeFromDoze() {}
  triggerIdleActivity() {}

  connectAudio(audioEl) {
    this.activeAudioEl = audioEl;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx || !audioEl) return;
      const ctx = new Ctx();
      const src = ctx.createMediaElementSource(audioEl);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      src.connect(analyser);
      analyser.connect(ctx.destination);
      this.audioAnalyser = analyser;
      this.audioTimeBuf = new Uint8Array(analyser.fftSize);
    } catch {}
  }

  async connectMicrophone() { return null; }
  disconnectMicrophone() {}
  speakText() {}
  stopSpeaking() {}

  destroy() {
    this.destroyed = true;
    clearTimeout(this._stateTimer);
    window.removeEventListener('resize', this._onResize);
    window.removeEventListener('pointermove', this._onPointerMove);
    this.app.ticker.remove(this._tick);
    this.app.destroy(true, { children: true, texture: true, baseTexture: true });
  }
}

async function tryLoadCubism(container, modelUrl, options) {
  if (!modelUrl) return null;
  if (!window.PIXI?.live2d?.Live2DModel) {
    console.info('[SigiMascot] cubismModelUrl disetel, namun PIXI + pixi-live2d-display belum dimuat. Menggunakan 2.5D PNG Rig Engine.');
    return null;
  }
  try {
    const probe = await fetch(modelUrl, { method: 'HEAD' });
    if (!probe.ok) return null;

    container.innerHTML = '';
    const app = new window.PIXI.Application({
      resizeTo: container,
      backgroundAlpha: 0,
      antialias: true,
      autoDensity: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
    });
    container.appendChild(app.view);

    const model = await window.PIXI.live2d.Live2DModel.from(modelUrl, { autoInteract: false });
    app.stage.addChild(model);
    const adapter = new CubismModelAdapter(container, app, model, options);
    if (options.onReady) options.onReady(adapter);
    return adapter;
  } catch (err) {
    console.warn('[SigiMascot] Fallback ke 2.5D PNG Rig Engine:', err);
    return null;
  }
}

/**
 * Mount Sigi mascot into a DOM element or selector.
 * Automatically uses Cubism (.model3.json) if available, otherwise our 2.5D PNG Rig Engine.
 */
export async function mountSigiMascot(target, options = {}) {
  const container = typeof target === 'string' ? document.querySelector(target) : target;
  if (!container) throw new Error(`Container maskot Sigi tidak ditemukan: ${target}`);

  const cubismUrl = options.cubismModelUrl || container.dataset.cubismModel || null;
  if (cubismUrl) {
    const cubism = await tryLoadCubism(container, cubismUrl, options);
    if (cubism) return cubism;
  }

  return await new Promise((resolve) => {
    let resolved = false;
    const engine = new SigiRigEngine(container, {
      ...options,
      onReady(inst) {
        inst.backend = 'png-rig';
        if (options.onReady) options.onReady(inst);
        if (!resolved) {
          resolved = true;
          resolve(inst);
        }
      },
    });
    engine.backend = 'png-rig';
    // Safety resolve if config loads async after caller awaits
    setTimeout(() => {
      if (!resolved) {
        resolved = true;
        resolve(engine);
      }
    }, 3500);
  });
}

/**
 * Wire `widget.js` custom events (`sigi:state`, `sigi:say`, `sigi:audio`, `sigi:error`)
 * directly into a mounted Sigi mascot instance for synchronized animations & lip-sync.
 */
export function bindSigiWidgetEvents(sigi) {
  const validStates = [
    'idle',
    'connecting',
    'listening',
    'thinking',
    'speaking',
    'greeting',
    'success',
    'farewell',
    'apologetic',
    'error',
  ];
  const onState = (e) => {
    const state = e.detail?.state;
    if (!validStates.includes(state)) return;
    if (state !== 'speaking') sigi.stopSpeaking?.();
    sigi.setState(state);
  };
  const onSay = (e) => {
    if (e.detail?.text) sigi.speakText?.(e.detail.text, { autoState: false });
  };
  const onAudio = (e) => {
    if (e.detail?.audio) sigi.connectAudio?.(e.detail.audio);
  };
  const onFound = () => {
    sigi.triggerIdea?.(1.75);
  };
  const onError = () => {
    sigi.stopSpeaking?.();
    sigi.setState('apologetic', 4500);
  };

  window.addEventListener('sigi:state', onState);
  window.addEventListener('sigi:say', onSay);
  window.addEventListener('sigi:audio', onAudio);
  window.addEventListener('sigi:found', onFound);
  window.addEventListener('sigi:error', onError);

  return () => {
    window.removeEventListener('sigi:state', onState);
    window.removeEventListener('sigi:say', onSay);
    window.removeEventListener('sigi:audio', onAudio);
    window.removeEventListener('sigi:found', onFound);
    window.removeEventListener('sigi:error', onError);
  };
}

if (typeof window !== 'undefined') {
  window.SigiMascot = {
    mount: mountSigiMascot,
    bindWidgetEvents: bindSigiWidgetEvents,
    SigiRigEngine,
  };
}

export default { mount: mountSigiMascot, bindWidgetEvents: bindSigiWidgetEvents };
