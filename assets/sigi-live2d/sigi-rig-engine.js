/**
 * Sigi 2.5D Live2D-Style Rigging & Animation Engine
 * -------------------------------------------------
 * Real-time 60fps skeletal + 2.5D spherical parallax + spring physics +
 * 5-viseme audio/phoneme lip-sync engine driven directly from the 29 PNG
 * layers in sigiAssets/, using standard Live2D Cubism parameter names.
 */

const DEFAULT_CONFIG_URL = 'assets/sigi-live2d/rig-config.json';

const DEG = Math.PI / 180;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;
const damp = (cur, target, lambda, dt) => lerp(cur, target, 1 - Math.exp(-lambda * dt));

/** Second-order spring-damper oscillator (Live2D Physics3-style). */
class Spring1D {
  constructor(stiffness = 140, damping = 11, maxVal = 20) {
    this.stiffness = stiffness;
    this.damping = damping;
    this.maxVal = maxVal;
    this.value = 0;
    this.velocity = 0;
  }
  impulse(dv) {
    this.velocity += dv;
  }
  step(target, dt, stiffnessScale = 1, dampingScale = 1) {
    const k = this.stiffness * stiffnessScale;
    const c = this.damping * dampingScale;
    const acc = (target - this.value) * k - this.velocity * c;
    this.velocity += acc * dt;
    this.value += this.velocity * dt;
    if (this.value > this.maxVal) {
      this.value = this.maxVal;
      if (this.velocity > 0) this.velocity *= -0.25;
    } else if (this.value < -this.maxVal) {
      this.value = -this.maxVal;
      if (this.velocity < 0) this.velocity *= -0.25;
    }
    return this.value;
  }
}

/** Shared WebAudio source map so reconnecting the same <audio> element never throws. */
const AUDIO_SOURCE_MAP = new WeakMap();
let sharedAudioCtx = null;

function getAudioContext() {
  if (!sharedAudioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) sharedAudioCtx = new Ctx();
  }
  if (sharedAudioCtx && sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

/** Parse Indonesian text into a timed sequence of mouth visemes for fallback lip-sync. */
function buildPhonemeTimeline(text, charsPerSec = 14) {
  const clean = String(text || '').toLowerCase();
  const events = [];
  let t = 0;
  const step = 1 / charsPerSec;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === 'a') {
      events.push({ t, v: 'A', open: 0.92 });
      t += step * 1.15;
    } else if (ch === 'i' || ch === 'e' || ch === 'y') {
      events.push({ t, v: 'EI', open: 0.66 });
      t += step * 1.0;
    } else if (ch === 'o') {
      events.push({ t, v: 'O', open: 0.85 });
      t += step * 1.15;
    } else if (ch === 'u' || ch === 'w') {
      events.push({ t, v: 'U', open: 0.62 });
      t += step * 1.0;
    } else if (/[.,!?;:]/.test(ch)) {
      events.push({ t, v: 'closed', open: 0 });
      t += step * 3.2;
    } else if (ch === ' ') {
      events.push({ t, v: 'closed', open: 0.08 });
      t += step * 0.7;
    } else if (/[bpmsfvn]/.test(ch)) {
      events.push({ t, v: 'closed', open: 0.14 });
      t += step * 0.55;
    } else {
      t += step * 0.45;
    }
  }
  events.push({ t: t + 0.12, v: 'closed', open: 0 });
  return { events, duration: t + 0.15 };
}

/**
 * Loads PNG assets and tightly crops them into compact offscreen canvases
 * to slash GPU/RAM memory by ~90% while preserving exact 2048px coordinates.
 */
async function loadCroppedParts(config, baseUrl, qualityScale = 0.75) {
  const results = {};
  const assetPrefix = new URL(config.assetBasePath, baseUrl).href;

  await Promise.all(
    config.parts.map(async (part) => {
      const img = new Image();
      img.decoding = 'async';
      img.crossOrigin = 'anonymous';
      const src = new URL(part.file, assetPrefix).href;

      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error(`Gagal memuat aset: ${src}`));
        img.src = src;
      });

      const [sx, sy, sw, sh] = part.crop;
      const dw = Math.max(1, Math.round(sw * qualityScale));
      const dh = Math.max(1, Math.round(sh * qualityScale));

      const off = document.createElement('canvas');
      off.width = dw;
      off.height = dh;
      const ctx = off.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);

      results[part.id] = {
        canvas: off,
        x: sx,
        y: sy,
        w: sw,
        h: sh,
      };
    })
  );

  return results;
}

export class SigiRigEngine {
  constructor(container, options = {}) {
    if (!container) throw new Error('SigiRigEngine memerlukan elemen container.');
    this.container = container;
    this.options = {
      configUrl: options.configUrl || DEFAULT_CONFIG_URL,
      assetBasePath: options.assetBasePath || null,
      initialState: options.initialState || 'idle',
      cursorTracking: options.cursorTracking !== false,
      interactive: options.interactive !== false,
      qualityScale: options.qualityScale || (window.devicePixelRatio > 1 ? 0.85 : 0.65),
      debugSkeleton: Boolean(options.debugSkeleton),
      showHitZones: Boolean(options.showHitZones),
      idleBehaviors: Boolean(options.idleBehaviors),
      dozeAfterSeconds: Number.isFinite(options.dozeAfterSeconds) ? options.dozeAfterSeconds : 90,
      multiZoneInteract: options.multiZoneInteract !== undefined
        ? Boolean(options.multiZoneInteract)
        : Boolean(options.idleBehaviors),
      alignBottom: options.alignBottom !== false,
      onReady: options.onReady || null,
      onFps: options.onFps || null,
      onStateChange: options.onStateChange || null,
      onIdleActivity: options.onIdleActivity || null,
    };

    this.config = null;
    this.parts = null;
    this.ready = false;
    this.destroyed = false;
    this.reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || false;

    // Live2D-compatible parameter values
    this.params = {};
    this.manualOverrides = {};

    // Animation state machine
    this.state = this.options.initialState;
    this.stateTime = 0;
    this.time = 0;
    this.waveBoost = 0;
    this.headpatTimer = 0;
    this.noseBoopTimer = 0;
    this.noseBoopDuration = 2.0;
    this.ideaTimer = 0;
    this.ideaDuration = 1.6;
    this.winkTimer = 0;
    this.winkDuration = 1.05;
    this.winkSide = 'right';
    this.dozeWakeTimer = 0;
    this.dozeWakeDuration = 1.95;
    this.bounceImpulse = 0;

    // Staged idle behavior system
    this.idleElapsed = 0;
    this.idleCooldown = 6.2 + Math.random() * 2.4;
    this.activeIdle = null; // { name, elapsed, duration, fromUser }
    this.lastIdleName = null;
    this.idleMouthOverride = null; // { viseme, open }
    this.idleZoom = 1.0;
    this.musicNotes = [];
    this._musicNoteTimer = 0;
    this.zzzParticles = [];
    this._zzzTimer = 0;
    this.farewellHearts = [];
    this._farewellHeartTimer = 0;
    this._lastPointerWakePos = null;
    this._viewTransform = { scale: 1, ox: 0, oy: 0 };

    // Blink scheduler
    this.blinkTimer = 2.6;
    this.blinkPhase = 0;
    this.blinkActive = false;
    this.doubleBlinkQueued = false;

    // Eye & head pointer target (-1..1)
    this.pointerTarget = { x: 0, y: 0, active: false, lastMove: 0 };
    this.pointerSmooth = { x: 0, y: 0 };

    // Lip-sync state
    this.visemeWeights = { closed: 1, A: 0, EI: 0, O: 0, U: 0 };
    this.forcedViseme = 'auto'; // 'auto' | 'closed' | 'A' | 'EI' | 'O' | 'U'
    this.audioAnalyser = null;
    this.audioFreqBuf = null;
    this.audioTimeBuf = null;
    this.activeAudioEl = null;
    this.micStream = null;
    this.micSource = null;
    this.textTimeline = null;
    this.textTimelineStart = 0;
    this.speechEnergy = 0;

    // Physics settings
    this.physicsEnabled = true;
    this.physicsStiffnessScale = 1.0;
    this.physicsDampingScale = 1.0;
    this.springs = {};
    this.prevHeadX = 0;
    this.prevHeadY = 0;
    this.prevHeadZ = 0;
    this.prevBodyZ = 0;
    this.prevArmR = 0;
    this.prevArmL = 0;

    // Debug skeleton joint positions (canvas space)
    this.debugJoints = {};

    // FPS tracking
    this._fpsFrames = 0;
    this._fpsLast = performance.now();
    this.fps = 60;

    // Create canvas
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'sigi-rig-canvas';
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.canvas.style.display = 'block';
    this.canvas.style.touchAction = 'manipulation';
    this.canvas.setAttribute('role', 'img');
    this.canvas.setAttribute('aria-label', 'Sigi, maskot asisten virtual SPMB');
    this.ctx = this.canvas.getContext('2d', { alpha: true });

    this.container.innerHTML = '';
    this.container.appendChild(this.canvas);

    this._bindEvents();
    this._resize();
    this._init();
  }

  async _init() {
    try {
      const configFullUrl = new URL(this.options.configUrl, document.baseURI).href;
      const res = await fetch(configFullUrl);
      if (!res.ok) throw new Error(`Gagal memuat rig-config.json (${res.status})`);
      this.config = await res.json();
      if (this.options.assetBasePath) {
        this.config.assetBasePath = this.options.assetBasePath;
      }

      // Initialize parameters from config defaults
      for (const [key, meta] of Object.entries(this.config.parameters)) {
        this.params[key] = meta.default;
      }

      // Initialize spring physics
      for (const [key, p] of Object.entries(this.config.physics)) {
        this.springs[key] = new Spring1D(p.stiffness, p.damping, p.maxAngle || p.maxOffset || 18);
      }

      // Load & crop 29 PNG parts
      this.parts = await loadCroppedParts(this.config, document.baseURI, this.options.qualityScale);
      if (this.destroyed) return;

      this.ready = true;
      this._lastFrame = performance.now();
      this._rafId = requestAnimationFrame((now) => this._loop(now));
      if (this.options.onReady) this.options.onReady(this);
    } catch (err) {
      console.error('[SigiRigEngine]', err);
    }
  }

  _bindEvents() {
    this._onResize = () => this._resize();
    if (window.ResizeObserver) {
      this._ro = new ResizeObserver(this._onResize);
      this._ro.observe(this.container);
    }
    window.addEventListener('resize', this._onResize, { passive: true });

    this._onPointerMove = (e) => {
      if (this.destroyed) return;
      // Startle Sigi awake if dozing off and user moves cursor significantly
      if (this.activeIdle?.name === 'dozeOff') {
        const grace = this.activeIdle.fromUser ? 1.45 : 0.25;
        if (this.activeIdle.elapsed >= grace) {
          if (!this._lastPointerWakePos) {
            this._lastPointerWakePos = { x: e.clientX, y: e.clientY };
          } else {
            const moved = Math.hypot(e.clientX - this._lastPointerWakePos.x, e.clientY - this._lastPointerWakePos.y);
            if (moved > 18) {
              this.wakeFromDoze();
            }
          }
        } else {
          this._lastPointerWakePos = { x: e.clientX, y: e.clientY };
        }
      }
      if (!this.options.cursorTracking) return;
      const rect = this.canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.42;
      const nx = clamp((e.clientX - cx) / Math.max(rect.width * 1.15, 320), -1, 1);
      const ny = clamp((e.clientY - cy) / Math.max(rect.height * 1.15, 280), -1, 1);
      this.pointerTarget.x = nx;
      this.pointerTarget.y = ny;
      this.pointerTarget.active = true;
      this.pointerTarget.lastMove = performance.now();
    };

    this._onPointerLeave = () => {
      this.pointerTarget.active = false;
    };

    this._onCanvasClick = (e) => {
      if (!this.options.interactive || !this.ready) return;
      if (this.activeIdle?.name === 'dozeOff') {
        this.wakeFromDoze();
        return;
      }
      if (this.options.multiZoneInteract) {
        const zone = this._hitTestZone(e.clientX, e.clientY);
        if (zone === 'headset') {
          this.triggerIdleActivity('headsetVibe', { fromUser: true });
        } else if (zone === 'nose') {
          this.triggerNoseBoop();
        } else if (zone === 'head') {
          this.triggerHeadpat();
        } else {
          this.triggerWave(2.4);
        }
        return;
      }
      const rect = this.canvas.getBoundingClientRect();
      const relY = (e.clientY - rect.top) / rect.height;
      if (relY < 0.56) {
        this.triggerHeadpat();
      } else {
        this.triggerWave(2.2);
      }
    };

    this._onVisibility = () => {
      if (!document.hidden) {
        this._lastFrame = performance.now();
      }
    };

    window.addEventListener('pointermove', this._onPointerMove, { passive: true });
    document.addEventListener('pointerleave', this._onPointerLeave, { passive: true });
    this.canvas.addEventListener('click', this._onCanvasClick);
    document.addEventListener('visibilitychange', this._onVisibility);
  }

  _resize() {
    const rect = this.container.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  _clientToRig(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return { x: 1024, y: 1024 };
    const cx = ((clientX - rect.left) / rect.width) * this.canvas.width;
    const cy = ((clientY - rect.top) / rect.height) * this.canvas.height;
    const vt = this._viewTransform;
    return {
      x: (cx - vt.ox) / Math.max(vt.scale, 0.0001),
      y: (cy - vt.oy) / Math.max(vt.scale, 0.0001),
    };
  }

  _hitTestZone(clientX, clientY) {
    const pt = this._clientToRig(clientX, clientY);
    // 1. Headset earcups & top band
    const inLeftCup = pt.x >= 445 && pt.x <= 675 && pt.y >= 650 && pt.y <= 1010;
    const inRightCup = pt.x >= 1373 && pt.x <= 1603 && pt.y >= 650 && pt.y <= 1010;
    const bandDist = Math.hypot(pt.x - 1024, pt.y - 840);
    const inBand = pt.y < 640 && bandDist >= 420 && bandDist <= 530;
    if (inLeftCup || inRightCup || inBand) return 'headset';

    // 2. Nose & muzzle (ellipse centered at 1024, 1090)
    const ndx = (pt.x - 1024) / 225;
    const ndy = (pt.y - 1090) / 155;
    if (ndx * ndx + ndy * ndy <= 1) return 'nose';

    // 3. Head, ears, antlers
    if (pt.y < 1235) return 'head';

    // 4. Body, scarf, emblem, arms
    return 'body';
  }

  /* ==================== PUBLIC API ==================== */

  setState(nextState, durationMs = 0) {
    clearTimeout(this._stateResetTimer);
    const normalized = nextState === 'error' ? 'apologetic' : nextState;
    const valid = [
      'idle',
      'greeting',
      'connecting',
      'listening',
      'thinking',
      'speaking',
      'success',
      'farewell',
      'apologetic',
    ];
    const target = valid.includes(normalized) ? normalized : 'idle';
    if (this.state !== target) {
      const prevState = this.state;
      this.state = target;
      this.stateTime = 0;
      // Smoothly interrupt any idle behavior or reaction when leaving idle
      if (target !== 'idle') {
        this._clearIdleActivity();
        this.idleElapsed = 0;
        this.noseBoopTimer = 0;
        this.headpatTimer = 0;
        this.dozeWakeTimer = 0;
        this.winkTimer = 0;
      } else {
        this.idleElapsed = 0;
        this.idleCooldown = 6.0 + Math.random() * 2.5;
      }
      // Auto-trigger glowing lightbulb when transitioning directly from thinking -> speaking
      if (prevState === 'thinking' && target === 'speaking' && this.ideaTimer <= 0) {
        this.triggerIdea(1.55);
      } else if (target === 'listening' || target === 'idle' || target === 'apologetic' || target === 'farewell') {
        this.ideaTimer = 0;
      }
      if (target === 'greeting' || target === 'success') {
        this.bounceImpulse = 1.0;
        this.springs.earL?.impulse(-45);
        this.springs.earR?.impulse(45);
      } else if (target === 'connecting') {
        this.bounceImpulse = 0.45;
        this.springs.earL?.impulse(-42);
        this.springs.earR?.impulse(42);
        this.springs.armRFollow?.impulse(-45);
      } else if (target === 'listening') {
        this.springs.earL?.impulse(-30);
        this.springs.earR?.impulse(30);
      } else if (target === 'apologetic') {
        this.springs.earL?.impulse(50);
        this.springs.earR?.impulse(-50);
        this.springs.emblem?.impulse(-24);
      } else if (target === 'farewell') {
        this.bounceImpulse = 0.32;
        this.springs.earL?.impulse(-24);
        this.springs.earR?.impulse(24);
        this._farewellHeartTimer = 0.95;
      }
      if (this.options.onStateChange) this.options.onStateChange(target);
    }
    if (durationMs > 0) {
      this._stateResetTimer = setTimeout(() => this.setState('idle'), durationMs);
    }
  }

  getState() {
    return this.state;
  }

  setParam(name, value) {
    if (value === null || value === undefined) {
      delete this.manualOverrides[name];
      return;
    }
    const meta = this.config?.parameters?.[name];
    const clamped = meta ? clamp(value, meta.min, meta.max) : value;
    this.manualOverrides[name] = clamped;
    this.params[name] = clamped;
  }

  clearManualOverrides() {
    this.manualOverrides = {};
  }

  getParams() {
    return { ...this.params };
  }

  setForcedViseme(viseme) {
    this.forcedViseme = viseme || 'auto';
  }

  setCursorTracking(enabled) {
    this.options.cursorTracking = Boolean(enabled);
    if (!enabled) this.pointerTarget.active = false;
  }

  setDebugSkeleton(enabled) {
    this.options.debugSkeleton = Boolean(enabled);
  }

  setShowHitZones(enabled) {
    this.options.showHitZones = Boolean(enabled);
  }

  setIdleBehaviors(enabled) {
    this.options.idleBehaviors = Boolean(enabled);
    if (!enabled) {
      this._clearIdleActivity();
    } else if (this.state === 'idle') {
      this.idleCooldown = Math.min(this.idleCooldown, 5.5);
    }
  }

  _clearIdleActivity() {
    if (this.activeIdle) {
      const endedName = this.activeIdle.name;
      this.activeIdle = null;
      this.idleMouthOverride = null;
      if (this.options.onIdleActivity) this.options.onIdleActivity(endedName, 'end');
    }
  }

  triggerIdleActivity(name, { fromUser = false } = {}) {
    if (name === 'wink') {
      this.triggerWink('right', 1.05);
      return;
    }
    const durations = {
      lookAround: 4.4,
      inviteWave: 3.1,
      headsetVibe: 5.4,
      yawnStretch: 4.1,
      curiousLean: 3.8,
      dozeOff: 9.5,
    };
    const duration = durations[name];
    if (!duration) return;

    // Ensure idle state if triggered directly by user/studio
    if (this.state !== 'idle' && fromUser) {
      this.setState('idle');
    }
    if (this.state !== 'idle') return;

    this.headpatTimer = 0;
    this.noseBoopTimer = 0;
    this.waveBoost = 0;
    this.winkTimer = 0;
    this.dozeWakeTimer = 0;
    this.activeIdle = { name, elapsed: 0, duration, fromUser };
    this.lastIdleName = name;

    // Initial spring accents for crisp character feel
    if (name === 'headsetVibe') {
      this.bounceImpulse = 0.7;
      this.springs.earL?.impulse(-35);
      this.springs.earR?.impulse(35);
      this._spawnMusicNote(-1);
      this._spawnMusicNote(1);
      this._musicNoteTimer = 0.45;
    } else if (name === 'inviteWave') {
      this.bounceImpulse = 0.55;
      this.springs.armRFollow?.impulse(55);
    } else if (name === 'curiousLean') {
      this.springs.earL?.impulse(-38);
      this.springs.earR?.impulse(38);
    } else if (name === 'dozeOff') {
      this._zzzTimer = 0.55;
      this._lastPointerWakePos = null;
      this.springs.earL?.impulse(28);
      this.springs.earR?.impulse(-28);
    }

    if (this.options.onIdleActivity) {
      this.options.onIdleActivity(name, 'start', { fromUser });
    }
  }

  /** Playful single-eye wink (uses ParamEyeLOpen / ParamEyeROpen independently). */
  triggerWink(side = 'right', seconds = 1.05) {
    if (this.activeIdle?.name === 'dozeOff') this._clearIdleActivity();
    this.winkSide = side === 'left' ? 'left' : 'right';
    this.winkDuration = seconds;
    this.winkTimer = seconds;
    this.bounceImpulse = Math.max(this.bounceImpulse, 0.35);
    if (this.winkSide === 'right') {
      this.springs.earR?.impulse(42);
      this.springs.earL?.impulse(-14);
    } else {
      this.springs.earL?.impulse(-42);
      this.springs.earR?.impulse(14);
    }
    if (this.options.onIdleActivity) {
      this.options.onIdleActivity('wink', 'start', { fromUser: true, side: this.winkSide });
    }
  }

  /** Startled wake-up reaction from dozeOff when cursor moves or user taps. */
  wakeFromDoze(seconds = 1.95) {
    if (this.activeIdle?.name === 'dozeOff') {
      this._clearIdleActivity();
    }
    this._lastPointerWakePos = null;
    this.idleElapsed = 0;
    this.idleCooldown = 7.0 + Math.random() * 4.0;
    this.dozeWakeDuration = seconds;
    this.dozeWakeTimer = seconds;
    this.bounceImpulse = 1.0;
    this.springs.earL?.impulse(-72);
    this.springs.earR?.impulse(72);
    this.springs.emblem?.impulse(42);
    this.springs.armLFollow?.impulse(-40);
    this.springs.armRFollow?.impulse(40);
    // Fade existing Zzz faster on wake
    for (const z of this.zzzParticles) {
      z.age = Math.max(z.age, z.life * 0.72);
    }
    if (this.options.onIdleActivity) {
      this.options.onIdleActivity('dozeWake', 'start', { fromUser: true });
    }
  }

  _spawnZzz() {
    this.zzzParticles.push({
      x: 1455 + Math.random() * 85,
      y: 420 + Math.random() * 45,
      vx: 36 + Math.random() * 24,
      vy: -(92 + Math.random() * 34),
      age: 0,
      life: 2.2 + Math.random() * 0.5,
      size: 56 + Math.random() * 26,
      wobblePhase: Math.random() * Math.PI * 2,
    });
  }

  _spawnFarewellHeart() {
    const isRight = Math.random() < 0.65;
    this.farewellHearts.push({
      x: isRight ? 1565 + Math.random() * 95 : 415 + Math.random() * 75,
      y: 440 + Math.random() * 70,
      vx: (isRight ? 1 : -1) * (20 + Math.random() * 22),
      vy: -(95 + Math.random() * 38),
      age: 0,
      life: 1.7 + Math.random() * 0.45,
      size: 48 + Math.random() * 22,
      color: Math.random() < 0.55 ? '#FFE259' : '#FDA4AF',
      wobblePhase: Math.random() * Math.PI * 2,
    });
  }

  triggerNoseBoop(seconds = 2.0) {
    this._clearIdleActivity();
    this.headpatTimer = 0;
    this.waveBoost = 0;
    this.noseBoopDuration = seconds;
    this.noseBoopTimer = seconds;
    this.bounceImpulse = 0.95;
    this.springs.earL?.impulse(75);
    this.springs.earR?.impulse(-75);
    this.springs.emblem?.impulse(-45);
    if (this.options.onIdleActivity) this.options.onIdleActivity('noseBoop', 'start', { fromUser: true });
  }

  /** Trigger glowing lightbulb "Aha! Answer found" moment (replaces ? marks before speaking). */
  triggerIdea(seconds = 1.65) {
    this._clearIdleActivity();
    this.ideaDuration = seconds;
    this.ideaTimer = seconds;
    this.bounceImpulse = Math.max(this.bounceImpulse, 0.78);
    this.springs.earL?.impulse(-55);
    this.springs.earR?.impulse(55);
    this.springs.emblem?.impulse(28);
    if (this.options.onIdleActivity) this.options.onIdleActivity('idea', 'start', { fromUser: false });
  }

  _spawnMusicNote(side = 1) {
    const symbols = ['♪', '♫', '♩'];
    this.musicNotes.push({
      x: side < 0 ? 480 + Math.random() * 60 : 1510 + Math.random() * 60,
      y: 720 + Math.random() * 60,
      vx: side * (36 + Math.random() * 34),
      vy: -(115 + Math.random() * 55),
      age: 0,
      life: 1.55 + Math.random() * 0.45,
      symbol: symbols[Math.floor(Math.random() * symbols.length)],
      color: Math.random() < 0.6 ? '#FFE259' : '#7DD3FC',
      size: 64 + Math.random() * 24,
      wobblePhase: Math.random() * Math.PI * 2,
    });
  }

  setPhysics(enabled, stiffnessScale = 1, dampingScale = 1) {
    this.physicsEnabled = Boolean(enabled);
    this.physicsStiffnessScale = stiffnessScale;
    this.physicsDampingScale = dampingScale;
  }

  lookAt(nx, ny) {
    this.pointerTarget.x = clamp(nx, -1, 1);
    this.pointerTarget.y = clamp(ny, -1, 1);
    this.pointerTarget.active = true;
    this.pointerTarget.lastMove = performance.now();
  }

  triggerWave(seconds = 2.4) {
    this._clearIdleActivity();
    this.noseBoopTimer = 0;
    this.waveBoost = Math.max(this.waveBoost, seconds);
    this.bounceImpulse = Math.max(this.bounceImpulse, 0.75);
    this.springs.armRFollow?.impulse(65);
    this.springs.earL?.impulse(-25);
    this.springs.earR?.impulse(25);
    if (this.options.onIdleActivity) this.options.onIdleActivity('wave', 'start', { fromUser: true });
  }

  triggerHeadpat(seconds = 1.65) {
    this._clearIdleActivity();
    this.noseBoopTimer = 0;
    this.headpatTimer = Math.max(this.headpatTimer, seconds);
    this.bounceImpulse = Math.max(this.bounceImpulse, 0.9);
    this.springs.earL?.impulse(-55);
    this.springs.earR?.impulse(55);
    this.springs.emblem?.impulse(40);
    if (this.options.onIdleActivity) this.options.onIdleActivity('headpat', 'start', { fromUser: true });
  }

  /**
   * Connect an HTMLAudioElement (e.g., from `sigi:audio` event) for real-time
   * FFT formant-based A/I/U/E/O lip-sync.
   */
  connectAudio(audioEl) {
    if (!audioEl) return;
    this.activeAudioEl = audioEl;
    try {
      const ctx = getAudioContext();
      if (!ctx) return;

      let entry = AUDIO_SOURCE_MAP.get(audioEl);
      if (!entry) {
        const source = ctx.createMediaElementSource(audioEl);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        analyser.smoothingTimeConstant = 0.52;
        source.connect(analyser);
        analyser.connect(ctx.destination);
        entry = { source, analyser };
        AUDIO_SOURCE_MAP.set(audioEl, entry);
      }

      this.audioAnalyser = entry.analyser;
      this.audioFreqBuf = new Uint8Array(entry.analyser.frequencyBinCount);
      this.audioTimeBuf = new Uint8Array(entry.analyser.fftSize);
    } catch (err) {
      // Fallback gracefully to phoneme timeline if browser blocks MediaElementSource
      console.warn('[SigiRigEngine] Audio analyser fallback ke phoneme:', err.message);
    }
  }

  /** Connect live microphone MediaStream for studio lip-sync testing. */
  async connectMicrophone() {
    this.disconnectMicrophone();
    const ctx = getAudioContext();
    if (!ctx) throw new Error('Web Audio API tidak didukung browser ini.');
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.5;
    source.connect(analyser);

    this.micStream = stream;
    this.micSource = source;
    this.audioAnalyser = analyser;
    this.audioFreqBuf = new Uint8Array(analyser.frequencyBinCount);
    this.audioTimeBuf = new Uint8Array(analyser.fftSize);
    return stream;
  }

  disconnectMicrophone() {
    if (this.micSource) {
      try { this.micSource.disconnect(); } catch {}
      this.micSource = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((tr) => tr.stop());
      this.micStream = null;
    }
    if (!this.activeAudioEl) {
      this.audioAnalyser = null;
    }
  }

  /** Drive phoneme-timed lip-sync from Indonesian text (used on `sigi:say` & Studio demo). */
  speakText(text, { charsPerSec = 14.5, autoState = false } = {}) {
    if (!text) return;
    this.textTimeline = buildPhonemeTimeline(text, charsPerSec);
    this.textTimelineStart = this.time;
    if (autoState) {
      this.setState('speaking', Math.round(this.textTimeline.duration * 1000) + 250);
    }
  }

  stopSpeaking() {
    this.textTimeline = null;
    this.speechEnergy = 0;
  }

  destroy() {
    this.destroyed = true;
    cancelAnimationFrame(this._rafId);
    clearTimeout(this._stateResetTimer);
    this.disconnectMicrophone();
    if (this._ro) this._ro.disconnect();
    window.removeEventListener('resize', this._onResize);
    window.removeEventListener('pointermove', this._onPointerMove);
    document.removeEventListener('pointerleave', this._onPointerLeave);
    this.canvas.removeEventListener('click', this._onCanvasClick);
    document.removeEventListener('visibilitychange', this._onVisibility);
  }

  /* ==================== UPDATE LOOP ==================== */

  _loop(now) {
    if (this.destroyed) return;
    const rawDt = (now - this._lastFrame) / 1000;
    this._lastFrame = now;
    const dt = clamp(rawDt, 0.001, 0.05);

    this._update(dt, now);
    this._render();

    // FPS meter
    this._fpsFrames++;
    if (now - this._fpsLast >= 500) {
      this.fps = Math.round((this._fpsFrames * 1000) / (now - this._fpsLast));
      this._fpsFrames = 0;
      this._fpsLast = now;
      if (this.options.onFps) this.options.onFps(this.fps);
    }

    this._rafId = requestAnimationFrame((t) => this._loop(t));
  }

  _sampleLipSync(dt) {
    // 1. Forced viseme from studio
    if (this.forcedViseme !== 'auto') {
      const openVal = this.forcedViseme === 'closed' ? 0 : (this.manualOverrides.ParamMouthOpenY ?? 0.85);
      for (const k of Object.keys(this.visemeWeights)) {
        this.visemeWeights[k] = damp(this.visemeWeights[k], k === this.forcedViseme ? 1 : 0, 18, dt);
      }
      this.speechEnergy = damp(this.speechEnergy, openVal, 16, dt);
      return openVal;
    }

    // 2. Real-time Audio Analyser (Web Audio FFT formant classifier)
    const audioPlaying =
      (this.activeAudioEl && !this.activeAudioEl.paused && !this.activeAudioEl.ended) ||
      Boolean(this.micStream);

    if (this.audioAnalyser && audioPlaying) {
      this.audioAnalyser.getByteTimeDomainData(this.audioTimeBuf);
      this.audioAnalyser.getByteFrequencyData(this.audioFreqBuf);

      // Compute RMS amplitude
      let sumSq = 0;
      for (let i = 0; i < this.audioTimeBuf.length; i++) {
        const v = (this.audioTimeBuf[i] - 128) / 128;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / this.audioTimeBuf.length);
      const energy = clamp((rms - 0.014) * 5.2, 0, 1);

      if (energy > 0.05) {
        // Rough formant bands (assuming ~44.1-48kHz, bin ~90Hz)
        let low = 0, mid = 0, high = 0;
        for (let i = 2; i <= 6; i++) low += this.audioFreqBuf[i];
        for (let i = 7; i <= 18; i++) mid += this.audioFreqBuf[i];
        for (let i = 19; i <= 48; i++) high += this.audioFreqBuf[i];
        low /= 5;
        mid /= 12;
        high /= 30;
        const total = low + mid + high + 1;
        const lowR = low / total;
        const midR = mid / total;
        const highR = high / total;

        let targetV = 'A';
        if (highR > 0.30 || (midR > 0.38 && energy < 0.55)) targetV = 'EI';
        else if (lowR > 0.52 && energy < 0.42) targetV = 'U';
        else if (lowR > 0.46) targetV = 'O';
        else targetV = 'A';

        for (const k of Object.keys(this.visemeWeights)) {
          this.visemeWeights[k] = damp(this.visemeWeights[k], k === targetV ? 1 : 0, 20, dt);
        }
        this.speechEnergy = damp(this.speechEnergy, energy, 22, dt);
        return this.speechEnergy;
      }
    }

    // 3. Phoneme timeline from `speakText`
    if (this.textTimeline) {
      const elapsed = this.time - this.textTimelineStart;
      if (elapsed <= this.textTimeline.duration) {
        let active = { v: 'closed', open: 0 };
        for (let i = 0; i < this.textTimeline.events.length; i++) {
          if (this.textTimeline.events[i].t <= elapsed) active = this.textTimeline.events[i];
          else break;
        }
        for (const k of Object.keys(this.visemeWeights)) {
          this.visemeWeights[k] = damp(this.visemeWeights[k], k === active.v ? 1 : 0, 20, dt);
        }
        this.speechEnergy = damp(this.speechEnergy, active.open, 20, dt);
        return this.speechEnergy;
      } else {
        this.textTimeline = null;
      }
    }

    // 4. Procedural speaking fallback when state === 'speaking' without audio stream
    if (this.state === 'speaking') {
      const t = this.time;
      const syllable = Math.max(0, Math.sin(t * 14.5) * 0.55 + Math.sin(t * 23.1) * 0.3 + 0.35);
      const open = clamp(syllable, 0, 1);
      const cycle = Math.floor(t * 5.2) % 5;
      const map = ['A', 'EI', 'O', 'A', 'U'];
      const v = open > 0.14 ? map[cycle] : 'closed';
      for (const k of Object.keys(this.visemeWeights)) {
        this.visemeWeights[k] = damp(this.visemeWeights[k], k === v ? 1 : 0, 18, dt);
      }
      this.speechEnergy = damp(this.speechEnergy, open, 18, dt);
      return this.speechEnergy;
    }

    // 5. Idle expression mouth override (e.g. cute yawn O->A->U or surprised nose-boop O)
    if (this.idleMouthOverride && this.idleMouthOverride.open > 0.02) {
      const targetV = this.idleMouthOverride.viseme || 'O';
      for (const k of Object.keys(this.visemeWeights)) {
        this.visemeWeights[k] = damp(this.visemeWeights[k], k === targetV ? 1 : 0, 14, dt);
      }
      this.speechEnergy = damp(this.speechEnergy, this.idleMouthOverride.open, 14, dt);
      return this.speechEnergy;
    }

    // Closed resting smile
    for (const k of Object.keys(this.visemeWeights)) {
      this.visemeWeights[k] = damp(this.visemeWeights[k], k === 'closed' ? 1 : 0, 14, dt);
    }
    this.speechEnergy = damp(this.speechEnergy, 0, 14, dt);
    return 0;
  }

  _update(dt, now) {
    const motionScale = this.reducedMotion ? 0.2 : 1.0;
    this.time += dt;
    this.stateTime += dt;
    if (this.waveBoost > 0) {
      this.waveBoost = Math.max(0, this.waveBoost - dt);
      if (this.waveBoost === 0 && this.options.onIdleActivity) {
        this.options.onIdleActivity('wave', 'end');
      }
    }
    if (this.headpatTimer > 0) {
      this.headpatTimer = Math.max(0, this.headpatTimer - dt);
      if (this.headpatTimer === 0 && this.options.onIdleActivity) {
        this.options.onIdleActivity('headpat', 'end');
      }
    }
    if (this.noseBoopTimer > 0) {
      this.noseBoopTimer = Math.max(0, this.noseBoopTimer - dt);
      if (this.noseBoopTimer === 0 && this.options.onIdleActivity) {
        this.options.onIdleActivity('noseBoop', 'end');
      }
    }
    if (this.ideaTimer > 0) {
      this.ideaTimer = Math.max(0, this.ideaTimer - dt);
      if (this.ideaTimer === 0 && this.options.onIdleActivity) {
        this.options.onIdleActivity('idea', 'end');
      }
    }
    if (this.winkTimer > 0) {
      this.winkTimer = Math.max(0, this.winkTimer - dt);
      if (this.winkTimer === 0 && this.options.onIdleActivity) {
        this.options.onIdleActivity('wink', 'end');
      }
    }
    if (this.dozeWakeTimer > 0) {
      this.dozeWakeTimer = Math.max(0, this.dozeWakeTimer - dt);
      if (this.dozeWakeTimer === 0 && this.options.onIdleActivity) {
        this.options.onIdleActivity('dozeWake', 'end');
      }
    }
    this.bounceImpulse = damp(this.bounceImpulse, 0, 6.5, dt);
    this.idleMouthOverride = null;

    // Update floating music notes particles
    for (let i = this.musicNotes.length - 1; i >= 0; i--) {
      const n = this.musicNotes[i];
      n.age += dt;
      n.x += n.vx * dt + Math.sin(n.age * 4.5 + n.wobblePhase) * 28 * dt;
      n.y += n.vy * dt;
      if (n.age >= n.life) this.musicNotes.splice(i, 1);
    }

    // Update floating Zzz sleepy particles
    for (let i = this.zzzParticles.length - 1; i >= 0; i--) {
      const z = this.zzzParticles[i];
      z.age += dt;
      z.x += z.vx * dt + Math.sin(z.age * 2.6 + z.wobblePhase) * 22 * dt;
      z.y += z.vy * dt;
      if (z.age >= z.life) this.zzzParticles.splice(i, 1);
    }

    // Update floating farewell heart particles
    for (let i = this.farewellHearts.length - 1; i >= 0; i--) {
      const h = this.farewellHearts[i];
      h.age += dt;
      h.x += h.vx * dt + Math.sin(h.age * 3.8 + h.wobblePhase) * 20 * dt;
      h.y += h.vy * dt;
      if (h.age >= h.life) this.farewellHearts.splice(i, 1);
    }

    // Staged Idle Activity Scheduler (0-6s calm -> 6-20s light fidgets -> 20-90s playful -> >=90s sleepy dozeOff)
    if (this.state === 'idle' && !this.reducedMotion) {
      const busyWithReaction =
        this.waveBoost > 0 ||
        this.headpatTimer > 0 ||
        this.noseBoopTimer > 0 ||
        this.winkTimer > 0 ||
        this.dozeWakeTimer > 0;
      if (this.activeIdle) {
        this.activeIdle.elapsed += dt;
        if (this.activeIdle.elapsed >= this.activeIdle.duration) {
          this._clearIdleActivity();
          this.idleCooldown = this.idleElapsed > 20
            ? 8.0 + Math.random() * 6.0
            : 7.0 + Math.random() * 5.0;
        }
      } else if (this.options.idleBehaviors && !busyWithReaction && Object.keys(this.manualOverrides).length === 0) {
        this.idleElapsed += dt;
        this.idleCooldown -= dt;
        if (this.idleCooldown <= 0 && this.idleElapsed >= 6.0) {
          const dozeThreshold = Math.max(30, this.options.dozeAfterSeconds || 90);
          let pick;
          if (this.idleElapsed >= dozeThreshold && this.lastIdleName !== 'dozeOff') {
            // After long inactivity (>90s), naturally nod off to attract kiosk passersby
            pick = Math.random() < 0.72 ? 'dozeOff' : 'yawnStretch';
          } else {
            const pool = this.idleElapsed < 20
              ? ['lookAround', 'inviteWave']
              : ['headsetVibe', 'yawnStretch', 'curiousLean', 'headsetVibe', 'inviteWave', 'lookAround'];
            const choices = pool.filter((item) => item !== this.lastIdleName);
            pick = choices[Math.floor(Math.random() * choices.length)] || pool[0];
          }
          this.triggerIdleActivity(pick, { fromUser: false });
        }
      }
    } else if (this.activeIdle) {
      this._clearIdleActivity();
    }

    // Smooth pointer return-to-center if idle > 4.5s
    const pointerStale = now - this.pointerTarget.lastMove > 4500;
    const ptx = this.pointerTarget.active && !pointerStale ? this.pointerTarget.x : 0;
    const pty = this.pointerTarget.active && !pointerStale ? this.pointerTarget.y : 0;
    this.pointerSmooth.x = damp(this.pointerSmooth.x, ptx, 6.5, dt);
    this.pointerSmooth.y = damp(this.pointerSmooth.y, pty, 6.5, dt);

    // Natural blinking scheduler (with occasional cute double-blink)
    this.blinkTimer -= dt;
    if (this.blinkTimer <= 0 && !this.blinkActive) {
      this.blinkActive = true;
      this.blinkPhase = 0;
      this.doubleBlinkQueued = !this.doubleBlinkQueued && Math.random() < 0.22;
    }
    let blinkEyeOpen = 1.0;
    if (this.blinkActive) {
      this.blinkPhase += dt / 0.165;
      if (this.blinkPhase >= 1) {
        this.blinkActive = false;
        this.blinkTimer = this.doubleBlinkQueued ? 0.14 : 2.6 + Math.random() * 3.2;
      } else {
        // Fast close, smooth open curve
        blinkEyeOpen = Math.abs(Math.cos(this.blinkPhase * Math.PI));
        blinkEyeOpen = Math.pow(blinkEyeOpen, 1.4);
      }
    }

    // Organic breath cycle (~3.8s period)
    const t = this.time;
    const breath = (Math.sin(t * 1.65) * 0.5 + 0.5) * motionScale;

    // Lip sync
    const mouthOpen = this._sampleLipSync(dt);

    // Target pose by state
    let tAngleX = this.pointerSmooth.x * 16 * motionScale + Math.sin(t * 0.65) * 2.2 * motionScale;
    let tAngleY = -this.pointerSmooth.y * 12 * motionScale + Math.sin(t * 0.92 + 0.7) * 1.6 * motionScale;
    let tAngleZ = this.pointerSmooth.x * 3.8 * motionScale + Math.sin(t * 0.8) * 1.8 * motionScale;

    let tBodyX = this.pointerSmooth.x * 3.6 * motionScale;
    let tBodyY = -this.pointerSmooth.y * 2.2 * motionScale;
    let tBodyZ = Math.sin(t * 0.82) * 1.6 * motionScale + this.pointerSmooth.x * 1.4 * motionScale;

    let tEyeL = blinkEyeOpen;
    let tEyeR = blinkEyeOpen;
    let tEyeBallX = this.pointerSmooth.x * 0.85;
    let tEyeBallY = this.pointerSmooth.y * 0.72;

    let tEarL = Math.sin(t * 1.1) * 0.12 * motionScale;
    let tEarR = Math.sin(t * 1.1 + 0.4) * 0.12 * motionScale;

    // Arms default resting pose (viewer-left resting gentle sway, viewer-right relaxed lower)
    let tArmLSh = Math.sin(t * 1.3) * 3.2 * motionScale;
    let tArmLEl = Math.sin(t * 1.3 - 0.5) * 3.5 * motionScale;
    let tArmLWr = Math.sin(t * 1.3 - 0.9) * 3.0 * motionScale;

    let tArmRSh = 18 + Math.sin(t * 1.4 + 0.6) * 2.5 * motionScale;
    let tArmREl = 14 + Math.sin(t * 1.4) * 3.0 * motionScale;
    let tArmRWr = 6 + Math.sin(t * 1.4 - 0.4) * 3.0 * motionScale;

    let tCheek = 0.08;
    let tIdleZoom = 1.0;

    // State-specific choreography
    if (this.state === 'greeting' || this.waveBoost > 0) {
      const waveT = t * 6.8;
      tAngleZ += Math.sin(t * 3.4) * 5.5 * motionScale + 4.5 * motionScale;
      tAngleY += 3.5 * motionScale;
      tBodyZ += Math.sin(t * 3.4) * 2.5 * motionScale;
      tArmRSh = -6 + Math.sin(waveT) * 11 * motionScale;
      tArmREl = -10 + Math.sin(waveT - 0.65) * 17 * motionScale;
      tArmRWr = Math.sin(waveT - 1.2) * 18 * motionScale;
      tArmLSh = -8 + Math.sin(t * 3.4) * 4 * motionScale;
      tEarL = 0.55;
      tEarR = 0.55;
      tCheek = 0.65;
      if (this.state === 'greeting' && Math.sin(this.stateTime * 2.2) > 0.35) {
        tEyeL = Math.min(tEyeL, 0.12);
        tEyeR = Math.min(tEyeR, 0.12);
      }
    } else if (this.state === 'connecting') {
      // "Ketuk Headset" comm check pose when user presses Mulai ngobrol
      const st = this.stateTime;
      const tapBurst = st < 0.9 ? Math.sin(st * 15.5) * Math.exp(-st * 1.4) : Math.sin(st * 4.2) * 0.25;
      tAngleX = 5.5 * motionScale + Math.sin(t * 1.8) * 1.6 * motionScale;
      tAngleY = 3.5 * motionScale + Math.sin(t * 2.4) * 1.2 * motionScale;
      tAngleZ = 7.0 * motionScale + tapBurst * 2.2 * motionScale;
      tBodyY += 2.2 * motionScale;
      tBodyZ += 1.4 * motionScale;
      tEyeL = blinkEyeOpen * 1.07;
      tEyeR = blinkEyeOpen * 1.07;
      tEyeBallX = lerp(tEyeBallX, 0.18, 0.5);
      tEyeBallY = lerp(tEyeBallY, -0.08, 0.5);
      tEarL = 0.82 + Math.sin(t * 4.8) * 0.09;
      tEarR = 0.85 + Math.cos(t * 4.8) * 0.09;
      // Right hand raised to tap the outer rim of the right headset earcup cleanly
      tArmRSh = -15 + tapBurst * 3.5 * motionScale;
      tArmREl = -14 + tapBurst * 4.5 * motionScale;
      tArmRWr = -8 + tapBurst * 6.0 * motionScale;
      tArmLSh = -5 + Math.sin(t * 1.6) * 2.2 * motionScale;
      tArmLEl = 4;
      tCheek = 0.26;
    } else if (this.state === 'apologetic') {
      // Warm apologetic/error pose: droopy ears, gentle 2x head shake, slight sympathetic bow
      const st = this.stateTime;
      const shakeEnv = Math.exp(-st * 1.15);
      const shake = Math.sin(st * 8.4) * 12.5 * shakeEnv * motionScale;
      const bowIn = clamp((st - 0.55) / 0.8, 0, 1);
      const bowEase = bowIn * bowIn * (3 - 2 * bowIn);
      tAngleX = shake + Math.sin(t * 0.9) * 1.5 * motionScale;
      tAngleY = (-3.5 - 7.5 * bowEase) * motionScale;
      tAngleZ = (-4.0 - 4.5 * bowEase) * motionScale;
      tBodyY = (-1.5 - 2.6 * bowEase) * motionScale;
      tBodyZ = -1.6 * motionScale;
      tEyeL = blinkEyeOpen * 0.82;
      tEyeR = blinkEyeOpen * 0.82;
      tEyeBallX = -0.22;
      tEyeBallY = 0.34;
      tEarL = -0.74 + Math.sin(t * 1.6) * 0.06;
      tEarR = -0.74 - Math.sin(t * 1.6) * 0.06;
      // Shoulders gently lowered
      tArmLSh = 11 + Math.sin(t * 1.1) * 1.5 * motionScale;
      tArmLEl = 10;
      tArmRSh = 27 + Math.sin(t * 1.1) * 1.5 * motionScale;
      tArmREl = 22;
      tArmRWr = 11;
      tCheek = 0.36;
    } else if (this.state === 'farewell') {
      // Respectful light bow (0..1.15s) followed by slow warm parting wave
      const st = this.stateTime;
      const bowP = clamp(st / 1.15, 0, 1);
      const bow = Math.sin(bowP * Math.PI);
      const waveEnv = clamp((st - 0.92) / 0.38, 0, 1);
      const waveT = (st - 0.92) * 4.3;

      tBodyY = lerp(-7.2 * bow * motionScale, 1.5 * motionScale, waveEnv);
      tAngleY = lerp(-16.5 * bow * motionScale, 3.2 * motionScale, waveEnv);
      tAngleZ = (3.5 * bow + (6.2 + Math.sin(st * 2.2) * 3.0) * waveEnv) * motionScale;
      tBodyZ = Math.sin(st * 2.2) * 2.0 * waveEnv * motionScale;

      // Warm smiling closed eyes during bow & peak wave
      if (st < 1.95) {
        tEyeL = Math.min(tEyeL, 0.05);
        tEyeR = Math.min(tEyeR, 0.05);
      }
      tEarL = lerp(0.28, 0.58, waveEnv);
      tEarR = lerp(0.28, 0.58, waveEnv);

      // Arms tuck slightly during bow, then right arm lifts into slow gentle wave clear of headset
      tArmLSh = lerp(7 * bow, -5, waveEnv);
      tArmLEl = lerp(6 * bow, -3, waveEnv);
      tArmRSh = lerp(18, -1 + Math.sin(waveT) * 8.5 * motionScale, waveEnv);
      tArmREl = lerp(15, -5 + Math.sin(waveT - 0.6) * 12.5 * motionScale, waveEnv);
      tArmRWr = lerp(8, Math.sin(waveT - 1.1) * 14 * motionScale, waveEnv);
      tCheek = 0.82;

      // Spawn a couple gentle warm hearts during the parting wave
      if (waveEnv > 0.3) {
        this._farewellHeartTimer -= dt;
        if (this._farewellHeartTimer <= 0) {
          this._spawnFarewellHeart();
          this._farewellHeartTimer = 0.72 + Math.random() * 0.35;
        }
      }
    } else if (this.state === 'listening') {
      tAngleZ += 7.5 * motionScale;
      tAngleY += 3.0 * motionScale;
      tBodyY += 2.6 * motionScale;
      tEyeL = blinkEyeOpen * 1.07;
      tEyeR = blinkEyeOpen * 1.07;
      tEarL = 0.72 + Math.sin(t * 3.8) * 0.14;
      tEarR = 0.72 + Math.cos(t * 3.8) * 0.14;
      tArmRSh = 14 + Math.sin(t * 2.0) * 2.0;
      tArmREl = 10;
      tCheek = 0.25;
    } else if (this.state === 'thinking') {
      tAngleX = -11 * motionScale + Math.sin(t * 1.1) * 3.5 * motionScale;
      tAngleY = 9 * motionScale + Math.sin(t * 0.85) * 2.5 * motionScale;
      tAngleZ = -6.5 * motionScale;
      tEyeBallX = -0.58 + Math.sin(t * 1.2) * 0.15;
      tEyeBallY = -0.58;
      tEarL = -0.25 + Math.sin(t * 1.6) * 0.15;
      tEarR = 0.35 + Math.sin(t * 1.6) * 0.15;
      tArmRSh = 8 + Math.sin(t * 1.4) * 3;
      tArmREl = -14 + Math.sin(t * 1.4) * 4;
      tArmRWr = -10;
    } else if (this.state === 'speaking') {
      const e = this.speechEnergy;
      tAngleY += (e * 6.5 - 1.5) * motionScale + Math.sin(t * 4.2) * 2.2 * motionScale;
      tAngleZ += Math.sin(t * 2.4) * 4.2 * motionScale;
      tBodyZ += Math.sin(t * 2.4 - 0.4) * 2.2 * motionScale;
      tEarL = 0.25 + e * 0.45;
      tEarR = 0.25 + e * 0.45;
      // Expressive conversational gestures
      tArmRSh = 4 - e * 10 + Math.sin(t * 3.1) * 6 * motionScale;
      tArmREl = -4 - e * 12 + Math.sin(t * 3.1 - 0.5) * 10 * motionScale;
      tArmRWr = Math.sin(t * 4.5) * (6 + e * 10) * motionScale;
      tArmLSh = -4 + Math.sin(t * 2.6 + 1.0) * (4 + e * 5) * motionScale;
      tArmLEl = Math.sin(t * 2.6 + 0.5) * 6 * motionScale;
      tCheek = 0.28 + e * 0.2;
    } else if (this.state === 'success') {
      tAngleY += 5 * motionScale + Math.sin(t * 5.2) * 3 * motionScale;
      tAngleZ += Math.sin(t * 4.5) * 5 * motionScale;
      tEyeL = 0.05;
      tEyeR = 0.05;
      tEarL = 0.85;
      tEarR = 0.85;
      tArmRSh = -14 + Math.sin(t * 6.2) * 8 * motionScale;
      tArmREl = -18 + Math.sin(t * 6.2 - 0.4) * 10 * motionScale;
      tArmRWr = Math.sin(t * 6.2 - 0.8) * 12 * motionScale;
      tArmLSh = -24 + Math.sin(t * 6.2 + 0.6) * 7 * motionScale;
      tArmLEl = -16;
      tCheek = 0.9;
    } else if (this.state === 'idle' && this.activeIdle) {
      const act = this.activeIdle;
      const p = clamp(act.elapsed / act.duration, 0, 1);
      // Smooth fade-in and fade-out envelope so transitions are always buttery
      const env = Math.sin(clamp(p / 0.14, 0, 1) * Math.PI * 0.5) * Math.sin(clamp((1 - p) / 0.16, 0, 1) * Math.PI * 0.5);

      if (act.name === 'lookAround') {
        let lookDir = 0;
        if (p < 0.34) lookDir = Math.sin((p / 0.34) * Math.PI * 0.5);
        else if (p < 0.72) lookDir = lerp(1, -1, clamp((p - 0.34) / 0.24, 0, 1));
        else lookDir = lerp(-1, 0, clamp((p - 0.72) / 0.22, 0, 1));
        tAngleX = lerp(tAngleX, lookDir * 19 * motionScale, env);
        tAngleY = lerp(tAngleY, Math.sin(p * Math.PI * 2) * 5 * motionScale, env);
        tAngleZ = lerp(tAngleZ, lookDir * 5.5 * motionScale, env);
        tEyeBallX = lerp(tEyeBallX, lookDir * 0.9, env);
        tEyeBallY = lerp(tEyeBallY, -0.15 * Math.abs(lookDir), env);
        tEarL = lerp(tEarL, lookDir < 0 ? 0.65 : -0.1, env);
        tEarR = lerp(tEarR, lookDir > 0 ? 0.65 : -0.1, env);
        tBodyX = lerp(tBodyX, lookDir * 3.5 * motionScale, env);
      } else if (act.name === 'inviteWave') {
        const waveT = act.elapsed * 6.4;
        tBodyY += 3.2 * env * motionScale;
        tIdleZoom = 1 + 0.024 * env;
        tAngleZ += (5.5 + Math.sin(act.elapsed * 3.2) * 4.0) * env * motionScale;
        tAngleY += 3.5 * env * motionScale;
        tArmRSh = lerp(tArmRSh, -7 + Math.sin(waveT) * 10 * motionScale, env);
        tArmREl = lerp(tArmREl, -11 + Math.sin(waveT - 0.6) * 15 * motionScale, env);
        tArmRWr = lerp(tArmRWr, Math.sin(waveT - 1.1) * 16 * motionScale, env);
        tEarL = 0.55 * env;
        tEarR = 0.55 * env;
        tCheek = Math.max(tCheek, 0.55 * env);
        // Cute friendly wink midway through inviting wave
        if (p > 0.54 && p < 0.80) {
          tEyeR = 0.04;
          tEyeL = Math.max(tEyeL, 1.06);
          tCheek = Math.max(tCheek, 0.72 * env);
        }
      } else if (act.name === 'dozeOff') {
        // Sleepy kiosk standby: 2 gradual drowsy head-droops + floating Zzz
        let droop = 0;
        if (p < 0.16) {
          // Getting sleepy
          const sp = p / 0.16;
          droop = 0.32 * Math.sin(sp * Math.PI * 0.5);
          tEyeL = lerp(blinkEyeOpen, 0.28, sp);
          tEyeR = lerp(blinkEyeOpen, 0.28, sp);
        } else if (p < 0.46) {
          // First slow drowsy nod down & slight half-jerk recovery
          const sp = (p - 0.16) / 0.30;
          if (sp < 0.78) {
            droop = lerp(0.32, 0.82, sp / 0.78);
          } else {
            // Brief sleepy bob back up slightly
            droop = lerp(0.82, 0.46, (sp - 0.78) / 0.22);
          }
          tEyeL = 0.05;
          tEyeR = 0.05;
        } else if (p < 0.86) {
          // Second deeper nod down with peaceful Zzz breathing
          const sp = (p - 0.46) / 0.40;
          const settle = clamp(sp / 0.45, 0, 1);
          droop = lerp(0.46, 1.0, settle * settle * (3 - 2 * settle)) + Math.sin(act.elapsed * 1.4) * 0.05;
          tEyeL = 0.04;
          tEyeR = 0.04;
          // Soft peaceful breathing mouth "U"
          const sleepBreath = (Math.sin(act.elapsed * 1.6) * 0.5 + 0.5);
          if (sleepBreath > 0.45) {
            this.idleMouthOverride = { viseme: 'U', open: (sleepBreath - 0.45) * 0.32 };
          }
        } else {
          // Gentle natural wake-up if nobody moved cursor
          const sp = (p - 0.86) / 0.14;
          droop = lerp(1.0, 0, sp * sp * (3 - 2 * sp));
          tEyeL = lerp(0.04, blinkEyeOpen, clamp((sp - 0.35) / 0.65, 0, 1));
          tEyeR = lerp(0.04, blinkEyeOpen, clamp((sp - 0.35) / 0.65, 0, 1));
          tCheek = Math.max(tCheek, 0.48 * Math.sin(sp * Math.PI));
        }

        // Ignore pointer tracking while dozing so Sigi stays genuinely asleep
        tAngleX = Math.sin(act.elapsed * 0.55) * 2.5 * motionScale;
        tAngleY = (-24 * droop + Math.sin(act.elapsed * 1.45) * 1.5) * motionScale;
        tAngleZ = (-12.5 * droop + Math.sin(act.elapsed * 0.85) * 1.8) * motionScale;
        tBodyY = -5.8 * droop * motionScale;
        tBodyZ = -2.8 * droop * motionScale;
        tEarL = -0.62 * droop;
        tEarR = -0.62 * droop;
        tArmLSh = lerp(tArmLSh, 9 * droop, 0.7);
        tArmRSh = lerp(tArmRSh, 26 * droop + 12 * (1 - droop), 0.7);
        tArmREl = lerp(tArmREl, 22, 0.7);
        tCheek = Math.max(tCheek, 0.25 * droop);

        // Emit floating Zzz particles as soon as Sigi nods off
        if (p > 0.14 && p < 0.84) {
          this._zzzTimer -= dt;
          if (this._zzzTimer <= 0) {
            this._spawnZzz();
            this._zzzTimer = 0.8 + Math.random() * 0.3;
          }
        }
      } else if (act.name === 'headsetVibe') {
        // ~118 BPM groovy musical head-bob + floating notes
        const beat = act.elapsed * 12.35;
        const halfBeat = act.elapsed * 6.175;
        const bob = Math.abs(Math.sin(beat * 0.5));
        tAngleY = lerp(tAngleY, -6 + bob * 11 * motionScale, env);
        tAngleZ = lerp(tAngleZ, Math.sin(halfBeat) * 10.5 * motionScale, env);
        tBodyZ = lerp(tBodyZ, Math.sin(halfBeat - 0.35) * 4.8 * motionScale, env);
        tBodyY = lerp(tBodyY, -2 + bob * 4.2 * motionScale, env);
        tEarL = 0.45 * env + Math.sin(beat) * 0.35 * env;
        tEarR = 0.45 * env - Math.sin(beat) * 0.35 * env;
        tArmLSh = lerp(tArmLSh, -8 + Math.sin(halfBeat) * 9 * motionScale, env);
        tArmLEl = lerp(tArmLEl, -6 + Math.cos(halfBeat) * 8 * motionScale, env);
        tArmRSh = lerp(tArmRSh, 6 - Math.sin(halfBeat) * 10 * motionScale, env);
        tArmREl = lerp(tArmREl, -12 + Math.sin(beat) * 10 * motionScale, env);
        tArmRWr = lerp(tArmRWr, Math.sin(beat - 0.5) * 12 * motionScale, env);
        tCheek = Math.max(tCheek, 0.62 * env);
        // Happy vibing closed eyes during main groove
        if (p > 0.12 && p < 0.86) {
          tEyeL = Math.min(tEyeL, 0.08);
          tEyeR = Math.min(tEyeR, 0.08);
        }
        // Periodically emit musical notes from alternating earcups
        this._musicNoteTimer -= dt;
        if (this._musicNoteTimer <= 0 && p < 0.86) {
          this._spawnMusicNote(Math.random() < 0.5 ? -1 : 1);
          this._musicNoteTimer = 0.48 + Math.random() * 0.25;
        }
      } else if (act.name === 'yawnStretch') {
        if (p < 0.66) {
          const sp = clamp(p / 0.24, 0, 1);
          const stretch = Math.sin(sp * Math.PI * 0.5);
          tAngleY = lerp(tAngleY, 10 * motionScale, stretch);
          tAngleZ = lerp(tAngleZ, -5 * motionScale, stretch);
          tBodyY = lerp(tBodyY, 3.8 * motionScale, stretch);
          tArmLSh = lerp(tArmLSh, -26 * motionScale, stretch);
          tArmLEl = lerp(tArmLEl, -14 * motionScale, stretch);
          tArmRSh = lerp(tArmRSh, -14 * motionScale, stretch);
          tArmREl = lerp(tArmREl, -16 * motionScale, stretch);
          tEarL = -0.35 * stretch;
          tEarR = -0.35 * stretch;
          tEyeL = lerp(tEyeL, 0.06, stretch);
          tEyeR = lerp(tEyeR, 0.06, stretch);
          // Smooth yawn mouth curve: O -> A -> U
          if (p > 0.16) {
            const yp = clamp((p - 0.16) / 0.48, 0, 1);
            const openAmt = Math.sin(yp * Math.PI) * 0.9;
            const vis = yp < 0.3 ? 'O' : yp < 0.72 ? 'A' : 'U';
            this.idleMouthOverride = { viseme: vis, open: openAmt };
          }
        } else {
          // Cute shake-off & shy smile
          const rp = (p - 0.66) / 0.34;
          const shake = Math.sin(rp * Math.PI * 4) * (1 - rp);
          tAngleZ += shake * 9 * motionScale;
          tEarL = shake * 0.6;
          tEarR = -shake * 0.6;
          tCheek = Math.max(tCheek, 0.65 * (1 - rp * 0.3));
        }
      } else if (act.name === 'curiousLean') {
        tIdleZoom = 1 + 0.038 * env;
        tBodyY += 4.5 * env * motionScale;
        tAngleZ = lerp(tAngleZ, 12.5 * motionScale, env);
        tAngleY = lerp(tAngleY, 3.0 * motionScale, env);
        tAngleX = lerp(tAngleX, 6.0 * motionScale, env);
        tEyeL = blinkEyeOpen * (1 + 0.09 * env);
        tEyeR = blinkEyeOpen * (1 + 0.09 * env);
        tEarL = 0.8 * env;
        tEarR = 0.8 * env;
        tArmRSh = lerp(tArmRSh, 4, env);
        tArmREl = lerp(tArmREl, -16 + Math.sin(act.elapsed * 4.2) * 5, env);
        tCheek = Math.max(tCheek, 0.38 * env);
      }
    }

    // Head-pat happy override
    if (this.headpatTimer > 0) {
      tEyeL = 0.04;
      tEyeR = 0.04;
      tAngleY -= 5 * motionScale;
      tAngleZ += Math.sin(t * 9) * 5.5 * motionScale;
      tEarL = -0.35 + Math.sin(t * 11) * 0.25;
      tEarR = -0.35 - Math.sin(t * 11) * 0.25;
      tCheek = 0.95;
    }

    // Nose-boop cute startled -> shy giggle override
    if (this.noseBoopTimer > 0) {
      const bp = 1 - this.noseBoopTimer / Math.max(this.noseBoopDuration, 0.1);
      if (bp < 0.34) {
        // Startled hop & surprised "O"
        const sp = Math.sin((bp / 0.34) * Math.PI);
        tAngleY += 9 * sp * motionScale;
        tAngleZ -= 7 * sp * motionScale;
        tEyeL = 1.14;
        tEyeR = 1.14;
        tEarL = -0.75;
        tEarR = -0.75;
        tArmLSh = -14;
        tArmRSh = -8;
        tCheek = 0.65;
        this.idleMouthOverride = { viseme: 'O', open: 0.56 * sp + 0.15 };
      } else {
        // Shy giggle with closed smiling eyes & warm blush
        const gp = (bp - 0.34) / 0.66;
        const envG = Math.sin(clamp((1 - gp) / 0.25, 0, 1) * Math.PI * 0.5);
        tEyeL = 0.05;
        tEyeR = 0.05;
        tAngleY -= 4 * envG * motionScale;
        tAngleZ += Math.sin(t * 10.5) * 6.5 * envG * motionScale;
        tEarL = 0.3 * envG;
        tEarR = 0.3 * envG;
        tCheek = 0.96 * envG;
      }
    }

    // Startled wake-up from dozeOff -> wide eyes, perked ears, then shy blush recovery
    if (this.dozeWakeTimer > 0) {
      const wp = 1 - this.dozeWakeTimer / Math.max(this.dozeWakeDuration, 0.1);
      if (wp < 0.38) {
        // Sudden startled jolt awake!
        const sp = Math.sin((wp / 0.38) * Math.PI);
        tAngleY = lerp(tAngleY, 12.5 * motionScale, clamp(sp + 0.35, 0, 1));
        tAngleZ = lerp(tAngleZ, 6.5 * sp * motionScale, 0.85);
        tBodyY += 4.2 * sp * motionScale;
        tEyeL = 1.14;
        tEyeR = 1.14;
        tEarL = 0.92;
        tEarR = 0.92;
        tArmLSh = -16;
        tArmRSh = -10;
        tArmREl = -14;
        tCheek = 0.72;
        this.idleMouthOverride = { viseme: 'O', open: 0.48 * sp + 0.14 };
      } else {
        // Embarrassed shy recovery with rosy blush & cute head wiggle
        const rp = (wp - 0.38) / 0.62;
        const envR = Math.sin(clamp((1 - rp) / 0.28, 0, 1) * Math.PI * 0.5);
        tAngleY -= 3.5 * envR * motionScale;
        tAngleZ += Math.sin(rp * Math.PI * 3.5) * 6.5 * envR * motionScale;
        tEyeL = rp < 0.45 ? 0.05 : blinkEyeOpen;
        tEyeR = rp < 0.45 ? 0.05 : blinkEyeOpen;
        tEarL = 0.4 * envR;
        tEarR = 0.4 * envR;
        tCheek = Math.max(tCheek, 0.94 * envR);
      }
    }

    // Playful single-eye Wink override (independent ParamEyeLOpen / ParamEyeROpen)
    if (this.winkTimer > 0) {
      const kp = 1 - this.winkTimer / Math.max(this.winkDuration, 0.1);
      const envW =
        Math.sin(clamp(kp / 0.18, 0, 1) * Math.PI * 0.5) *
        Math.sin(clamp((1 - kp) / 0.22, 0, 1) * Math.PI * 0.5);
      const dir = this.winkSide === 'left' ? -1 : 1;
      tAngleZ += dir * 8.5 * envW * motionScale;
      tAngleY += 3.2 * envW * motionScale;
      if (this.winkSide === 'left') {
        tEyeL = lerp(tEyeL, 0.04, clamp(envW * 1.4, 0, 1));
        tEyeR = Math.max(tEyeR, blinkEyeOpen * (1 + 0.07 * envW));
        tEarL = lerp(tEarL, 0.78, envW);
        tEarR = lerp(tEarR, 0.32, envW);
      } else {
        tEyeR = lerp(tEyeR, 0.04, clamp(envW * 1.4, 0, 1));
        tEyeL = Math.max(tEyeL, blinkEyeOpen * (1 + 0.07 * envW));
        tEarR = lerp(tEarR, 0.78, envW);
        tEarL = lerp(tEarL, 0.32, envW);
      }
      tCheek = Math.max(tCheek, 0.72 * envW);
    }

    // Eureka / lightbulb "answer found" brightening accent
    if (this.ideaTimer > 0) {
      const ip = 1 - this.ideaTimer / Math.max(this.ideaDuration, 0.1);
      const envI = Math.sin(clamp(ip / 0.2, 0, 1) * Math.PI * 0.5) * clamp((1 - ip) / 0.35, 0, 1);
      tAngleX = lerp(tAngleX, 0, envI * 0.85);
      tAngleY = lerp(tAngleY, 5.5 * motionScale, envI * 0.8);
      tAngleZ = lerp(tAngleZ, 4.5 * motionScale, envI * 0.75);
      tEyeBallX = lerp(tEyeBallX, 0, envI * 0.85);
      tEyeBallY = lerp(tEyeBallY, -0.1, envI * 0.85);
      tEyeL = Math.max(tEyeL, blinkEyeOpen * (1 + 0.09 * envI));
      tEyeR = Math.max(tEyeR, blinkEyeOpen * (1 + 0.09 * envI));
      tEarL = lerp(tEarL, 0.85, envI);
      tEarR = lerp(tEarR, 0.85, envI);
      tCheek = Math.max(tCheek, 0.55 * envI);
    }

    this.idleZoom = damp(this.idleZoom, tIdleZoom, 6.5, dt);

    // Re-sample mouth if an idle expression (yawn/boop) set idleMouthOverride
    const finalMouthOpen = this.idleMouthOverride ? this._sampleLipSync(dt) : mouthOpen;

    // Smoothly damp every parameter unless manually overridden
    const apply = (key, target, speed = 10) => {
      if (Object.prototype.hasOwnProperty.call(this.manualOverrides, key)) {
        this.params[key] = this.manualOverrides[key];
      } else {
        this.params[key] = damp(this.params[key] ?? target, target, speed, dt);
      }
    };

    apply('ParamAngleX', tAngleX, 8.5);
    apply('ParamAngleY', tAngleY, 8.5);
    apply('ParamAngleZ', tAngleZ, 8.0);
    apply('ParamBodyAngleX', tBodyX, 6.0);
    apply('ParamBodyAngleY', tBodyY, 6.0);
    apply('ParamBodyAngleZ', tBodyZ, 6.0);
    apply('ParamEyeLOpen', tEyeL, 28);
    apply('ParamEyeROpen', tEyeR, 28);
    apply('ParamEyeBallX', tEyeBallX, 12);
    apply('ParamEyeBallY', tEyeBallY, 12);
    apply('ParamMouthOpenY', finalMouthOpen, 22);
    apply('ParamBreath', breath, 8);
    apply('ParamEarL', tEarL, 9);
    apply('ParamEarR', tEarR, 9);
    apply('ParamArmLShoulder', tArmLSh, 8);
    apply('ParamArmLElbow', tArmLEl, 8);
    apply('ParamArmLWrist', tArmLWr, 9);
    apply('ParamArmRShoulder', tArmRSh, 11);
    apply('ParamArmRElbow', tArmREl, 11);
    apply('ParamArmRWrist', tArmRWr, 12);
    apply('ParamCheek', tCheek, 7);

    // Step spring physics driven by bone velocities
    const headVelX = (this.params.ParamAngleX - this.prevHeadX) / dt;
    const headVelY = (this.params.ParamAngleY - this.prevHeadY) / dt;
    const headVelZ = (this.params.ParamAngleZ - this.prevHeadZ) / dt;
    const bodyVelZ = (this.params.ParamBodyAngleZ - this.prevBodyZ) / dt;
    const armRVel = (this.params.ParamArmRShoulder - this.prevArmR) / dt;
    const armLVel = (this.params.ParamArmLShoulder - this.prevArmL) / dt;

    this.prevHeadX = this.params.ParamAngleX;
    this.prevHeadY = this.params.ParamAngleY;
    this.prevHeadZ = this.params.ParamAngleZ;
    this.prevBodyZ = this.params.ParamBodyAngleZ;
    this.prevArmR = this.params.ParamArmRShoulder;
    this.prevArmL = this.params.ParamArmLShoulder;

    if (this.physicsEnabled && !this.reducedMotion) {
      const ks = this.physicsStiffnessScale;
      const ds = this.physicsDampingScale;
      this.springs.earL.step(-headVelZ * 0.14 - headVelY * 0.12 - headVelX * 0.06, dt, ks, ds);
      this.springs.earR.step(-headVelZ * 0.14 + headVelY * 0.12 - headVelX * 0.06, dt, ks, ds);
      this.springs.antler.step(-headVelZ * 0.05 - headVelX * 0.03, dt, ks, ds);
      this.springs.scarf.step(-bodyVelZ * 0.35 - headVelX * 0.08, dt, ks, ds);
      this.springs.emblem.step(-bodyVelZ * 0.55 - headVelZ * 0.15, dt, ks, ds);
      this.springs.armLFollow.step(-armLVel * 0.12 - bodyVelZ * 0.25, dt, ks, ds);
      this.springs.armRFollow.step(-armRVel * 0.14 - bodyVelZ * 0.18, dt, ks, ds);
    } else {
      for (const s of Object.values(this.springs)) {
        s.value = damp(s.value, 0, 12, dt);
        s.velocity = 0;
      }
    }
  }

  /* ==================== RENDER PIPELINE ==================== */

  _drawPart(id, offsetX = 0, offsetY = 0) {
    const p = this.parts[id];
    if (!p) return;
    this.ctx.drawImage(p.canvas, p.x + offsetX, p.y + offsetY, p.w, p.h);
  }

  _recordJoint(name, x, y) {
    if (!this.options.debugSkeleton) return;
    const m = this.ctx.getTransform();
    this.debugJoints[name] = {
      x: m.a * x + m.c * y + m.e,
      y: m.b * x + m.d * y + m.f,
    };
  }

  _render() {
    if (!this.ready) return;
    const ctx = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    ctx.clearRect(0, 0, W, H);

    const vc = this.config.viewCrop;
    const scale = Math.min(W / vc.w, H / vc.h);
    const drawW = vc.w * scale;
    const drawH = vc.h * scale;
    const ox = (W - drawW) * 0.5 - vc.x * scale;
    const oy = (this.options.alignBottom ? H - drawH : (H - drawH) * 0.5) - vc.y * scale;
    this._viewTransform = { scale, ox, oy };

    const P = this.params;
    const pv = this.config.pivots;
    const nx = clamp(P.ParamAngleX / 30, -1, 1);
    const ny = clamp(P.ParamAngleY / 30, -1, 1);
    const headRoll = P.ParamAngleZ * DEG;

    const bodyX = P.ParamBodyAngleX;
    const bodyY = P.ParamBodyAngleY;
    const bodyRoll = P.ParamBodyAngleZ * DEG;
    const breath = P.ParamBreath;

    const bounceY = -Math.sin(this.bounceImpulse * Math.PI) * 34;
    const breathY = -breath * 14;
    const breathScaleY = 1 + breath * 0.014;
    const breathScaleX = 1 + breath * 0.009;

    const spEarL = this.springs.earL?.value || 0;
    const spEarR = this.springs.earR?.value || 0;
    const spAntler = this.springs.antler?.value || 0;
    const spScarf = this.springs.scarf?.value || 0;
    const spEmblem = this.springs.emblem?.value || 0;
    const spArmL = this.springs.armLFollow?.value || 0;
    const spArmR = this.springs.armRFollow?.value || 0;

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(ox, oy);
    ctx.scale(scale, scale);

    // ===== ROOT / BODY TRANSFORM =====
    ctx.translate(pv.root.x, pv.root.y);
    ctx.translate(bodyX * 2.2, bounceY - bodyY * 1.6);
    ctx.rotate(bodyRoll * 0.55);
    ctx.scale(breathScaleX * this.idleZoom, breathScaleY * this.idleZoom);
    ctx.translate(-pv.root.x, -pv.root.y);
    this._recordJoint('root', pv.root.x, pv.root.y);
    this._recordJoint('body', pv.body.x, pv.body.y);

    // ----- 1. LEFT ARM (viewer-left, behind torso) -----
    ctx.save();
    ctx.translate(pv.armLShoulder.x, pv.armLShoulder.y + breathY * 0.6);
    ctx.rotate((P.ParamArmLShoulder * DEG));
    ctx.translate(-pv.armLShoulder.x, -pv.armLShoulder.y);
    this._recordJoint('armLShoulder', pv.armLShoulder.x, pv.armLShoulder.y);

    // Lower left arm + hand drawn BEHIND upper left arm for seamless rounded elbow
    ctx.save();
    ctx.translate(pv.armLElbow.x, pv.armLElbow.y);
    ctx.rotate((P.ParamArmLElbow + spArmL * 0.6) * DEG);
    ctx.translate(-pv.armLElbow.x, -pv.armLElbow.y);
    this._recordJoint('armLElbow', pv.armLElbow.x, pv.armLElbow.y);

    ctx.save();
    ctx.translate(pv.armLWrist.x, pv.armLWrist.y);
    ctx.rotate((P.ParamArmLWrist + spArmL) * DEG);
    ctx.translate(-pv.armLWrist.x, -pv.armLWrist.y);
    this._recordJoint('armLWrist', pv.armLWrist.x, pv.armLWrist.y);
    this._drawPart('tanganL');
    ctx.restore();

    this._drawPart('lenganBawahL');
    ctx.restore();

    this._drawPart('lenganAtasL');
    ctx.restore();

    // ----- 2. RIGHT ARM (viewer-right waving arm, behind torso) -----
    ctx.save();
    ctx.translate(pv.armRShoulder.x, pv.armRShoulder.y + breathY * 0.6);
    ctx.rotate((P.ParamArmRShoulder * DEG));
    ctx.translate(-pv.armRShoulder.x, -pv.armRShoulder.y);
    this._recordJoint('armRShoulder', pv.armRShoulder.x, pv.armRShoulder.y);

    ctx.save();
    ctx.translate(pv.armRElbow.x, pv.armRElbow.y);
    ctx.rotate((P.ParamArmRElbow + spArmR * 0.55) * DEG);
    ctx.translate(-pv.armRElbow.x, -pv.armRElbow.y);
    this._recordJoint('armRElbow', pv.armRElbow.x, pv.armRElbow.y);

    ctx.save();
    ctx.translate(pv.armRWrist.x, pv.armRWrist.y);
    ctx.rotate((P.ParamArmRWrist + spArmR * 0.95) * DEG);
    ctx.translate(-pv.armRWrist.x, -pv.armRWrist.y);
    this._recordJoint('armRWrist', pv.armRWrist.x, pv.armRWrist.y);
    this._drawPart('tanganR');
    ctx.restore();

    this._drawPart('lenganBawahR');
    ctx.restore();

    this._drawPart('lenganAtasR');
    ctx.restore();

    // ----- 3. TORSO -----
    ctx.save();
    ctx.translate(pv.body.x, pv.body.y);
    ctx.transform(1, 0, bodyX * 0.003, 1, 0, 0); // subtle torso twist
    ctx.translate(-pv.body.x, -pv.body.y);
    this._drawPart('torso');
    ctx.restore();

    // ----- 4. NECK -----
    ctx.save();
    ctx.translate(pv.neck.x, pv.neck.y);
    ctx.rotate(headRoll * 0.35);
    ctx.translate(-pv.neck.x, -pv.neck.y);
    this._recordJoint('neck', pv.neck.x, pv.neck.y);
    this._drawPart('leher', nx * 8, breathY * 0.45);
    ctx.restore();

    // ----- 5. YELLOW SCARF & S-EMBLEM (with spring follow-through) -----
    ctx.save();
    ctx.translate(pv.scarf.x + bodyX * 1.4 + spScarf * 0.55, pv.scarf.y + breathY * 0.75);
    ctx.rotate((bodyRoll * 0.25) + spScarf * 0.12 * DEG);
    ctx.scale(1 + breath * 0.012, 1);
    ctx.translate(-pv.scarf.x, -pv.scarf.y);
    this._drawPart('syal');
    ctx.restore();

    ctx.save();
    ctx.translate(pv.emblem.x + bodyX * 2.2 + spScarf * 0.75, pv.emblem.y + breathY * 0.85);
    ctx.rotate(spEmblem * DEG);
    ctx.translate(-pv.emblem.x, -pv.emblem.y);
    this._drawPart('emblem');
    ctx.restore();

    // ===== 6. HEAD HIERARCHY (2.5D Spherical Parallax) =====
    ctx.save();
    const headOffsetX = nx * 16;
    const headOffsetY = -ny * 14 + breathY * 0.95;
    ctx.translate(pv.head.x + headOffsetX, pv.head.y + headOffsetY);
    ctx.rotate(headRoll);
    ctx.translate(-pv.head.x, -pv.head.y);
    this._recordJoint('head', pv.head.x, pv.head.y);

    // 6a. ANTLERS (behind skull/headset, inverse parallax)
    ctx.save();
    ctx.translate(pv.antlerL.x - nx * 24, pv.antlerL.y + ny * 16);
    ctx.rotate((spAntler - nx * 4) * DEG);
    ctx.translate(-pv.antlerL.x, -pv.antlerL.y);
    this._recordJoint('antlerL', pv.antlerL.x, pv.antlerL.y);
    this._drawPart('tandukL');
    ctx.restore();

    ctx.save();
    ctx.translate(pv.antlerR.x - nx * 24, pv.antlerR.y + ny * 16);
    ctx.rotate((spAntler - nx * 4) * DEG);
    ctx.translate(-pv.antlerR.x, -pv.antlerR.y);
    this._recordJoint('antlerR', pv.antlerR.x, pv.antlerR.y);
    this._drawPart('tandukR');
    ctx.restore();

    // 6b. EARS (behind skull, spring physics + perk + 2.5D foreshortening)
    ctx.save();
    const earLRot = (-P.ParamEarL * 11 + spEarL) * DEG;
    ctx.translate(pv.earL.x - nx * 32, pv.earL.y + ny * 12);
    ctx.rotate(earLRot);
    ctx.scale(1 + nx * 0.08, 1);
    ctx.translate(-pv.earL.x, -pv.earL.y);
    this._recordJoint('earL', pv.earL.x, pv.earL.y);
    this._drawPart('telingaL');
    ctx.restore();

    ctx.save();
    const earRRot = (P.ParamEarR * 11 + spEarR) * DEG;
    ctx.translate(pv.earR.x - nx * 32, pv.earR.y + ny * 12);
    ctx.rotate(earRRot);
    ctx.scale(1 - nx * 0.08, 1);
    ctx.translate(-pv.earR.x, -pv.earR.y);
    this._recordJoint('earR', pv.earR.x, pv.earR.y);
    this._drawPart('telingaR');
    ctx.restore();

    // 6c. HEADSET BAND
    ctx.save();
    ctx.translate(pv.headsetBand.x - nx * 6, pv.headsetBand.y + ny * 8);
    ctx.scale(1 - Math.abs(nx) * 0.025, 1 - ny * 0.02);
    ctx.translate(-pv.headsetBand.x, -pv.headsetBand.y);
    this._drawPart('headsetBand');
    ctx.restore();

    // 6d. HEAD BASE (subtle 2.5D volumetric skew & perspective squeeze)
    ctx.save();
    const headCenterX = 1024;
    const headCenterY = 864;
    ctx.translate(headCenterX, headCenterY);
    ctx.transform(1 - Math.abs(nx) * 0.028, 0, nx * 0.022, 1 - Math.abs(ny) * 0.022, 0, 0);
    ctx.translate(-headCenterX, -headCenterY);
    this._drawPart('kepala');
    ctx.restore();

    // 6e. CHEEK BLUSH OVERLAY (moves with face parallax)
    if (P.ParamCheek > 0.02) {
      ctx.save();
      ctx.globalAlpha = clamp(P.ParamCheek * 0.45, 0, 0.55);
      const blushDx = nx * 24;
      const blushDy = -ny * 16;
      const drawBlush = (cx, cy) => {
        const grad = ctx.createRadialGradient(cx, cy, 8, cx, cy, 78);
        grad.addColorStop(0, 'rgba(255, 118, 112, 0.95)');
        grad.addColorStop(1, 'rgba(255, 118, 112, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.ellipse(cx, cy, 82, 46, 0, 0, Math.PI * 2);
        ctx.fill();
      };
      drawBlush(700 + blushDx, 1020 + blushDy);
      drawBlush(1348 + blushDx, 1020 + blushDy);
      ctx.restore();
    }

    // 6f. HEADSET EARCUPS (spherical perspective foreshortening + listening rings)
    const drawHeadsetCup = (partId, pivot, side) => {
      // side: -1 for left, +1 for right
      const cupDx = nx * (side < 0 ? 22 : 16);
      const cupDy = -ny * 8;
      const cupScaleX = clamp(1 - side * nx * 0.16, 0.78, 1.12);
      ctx.save();
      ctx.translate(pivot.x + cupDx, pivot.y + cupDy);
      ctx.scale(cupScaleX, 1);
      ctx.translate(-pivot.x, -pivot.y);
      this._drawPart(partId);

      // Listening / Headset Vibe / Connecting pulse rings around headset earcup
      if (
        this.state === 'listening' ||
        this.activeIdle?.name === 'headsetVibe' ||
        (this.state === 'connecting' && side > 0)
      ) {
        const isVibe = this.activeIdle?.name === 'headsetVibe';
        const isConn = this.state === 'connecting';
        const bx = pivot.x + (side < 0 ? 12 : -12);
        const by = pivot.y - 6;
        const ringCount = isConn ? 3 : 2;
        for (let r = 0; r < ringCount; r++) {
          const p = (this.time * (isConn ? 1.15 : isVibe ? 1.05 : 0.78) + r / ringCount) % 1;
          ctx.save();
          ctx.strokeStyle = isConn ? (r % 2 === 0 ? '#38BDF8' : '#FFE259') : isVibe ? '#FFE259' : '#F6D75D';
          ctx.lineWidth = (isConn ? 9 : isVibe ? 8 : 10) * (1 - p * 0.45);
          ctx.globalAlpha = (1 - p) * (isConn ? 0.9 : isVibe ? 0.65 : 0.85);
          ctx.beginPath();
          if (isConn) {
            // Directional comm-signal wave arcs radiating outward from right headset
            ctx.arc(bx + 26, by, 48 + p * 145, -Math.PI * 0.42, Math.PI * 0.42);
          } else {
            ctx.arc(bx, by, 55 + p * (isVibe ? 105 : 125), 0, Math.PI * 2);
          }
          ctx.stroke();
          ctx.restore();
        }
        // Pulsing comm LED glow on the right headset button while connecting
        if (isConn) {
          const ledPulse = 0.6 + 0.4 * Math.sin(this.time * 10);
          ctx.save();
          const ledGrad = ctx.createRadialGradient(bx, by, 4, bx, by, 42);
          ledGrad.addColorStop(0, `rgba(125, 211, 252, ${0.95 * ledPulse})`);
          ledGrad.addColorStop(0.5, `rgba(56, 189, 248, ${0.45 * ledPulse})`);
          ledGrad.addColorStop(1, 'rgba(56, 189, 248, 0)');
          ctx.fillStyle = ledGrad;
          ctx.beginPath();
          ctx.arc(bx, by, 42, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }

      ctx.restore();
    };

    // Draw far earcup first if turning strongly, both over head edge
    drawHeadsetCup('headsetL', pv.headsetL, -1);
    drawHeadsetCup('headsetR', pv.headsetR, +1);

    // 6g. EYES (2.5D parallax + pupil gaze + smooth blink/happy-arc crossfade)
    const drawEye = (openId, blinkId, pivot, openVal, side) => {
      const eyeParallaxX = nx * 36 + P.ParamEyeBallX * 22;
      const eyeParallaxY = -ny * 26 + P.ParamEyeBallY * 16;
      const perspScaleX = clamp(1 - side * nx * 0.08, 0.88, 1.06);

      ctx.save();
      ctx.translate(pivot.x + eyeParallaxX, pivot.y + eyeParallaxY);
      ctx.scale(perspScaleX, 1);

      // Open eye layer (squashes smoothly toward blink midline y=847)
      if (openVal > 0.14) {
        const squashY = clamp(openVal, 0.15, 1.12);
        const widenX = openVal < 1 ? 1 + (1 - openVal) * 0.1 : 1;
        const alpha = openVal < 0.32 ? (openVal - 0.14) / 0.18 : 1;
        ctx.save();
        ctx.globalAlpha = clamp(alpha, 0, 1);
        ctx.translate(0, 9);
        ctx.scale(widenX, squashY);
        ctx.translate(-pivot.x, -(pivot.y + 9));
        this._drawPart(openId);
        ctx.restore();
      }

      // Closed / happy blink arc layer
      if (openVal < 0.38) {
        const blinkAlpha = clamp((0.38 - openVal) / 0.24, 0, 1);
        ctx.save();
        ctx.globalAlpha = blinkAlpha;
        ctx.translate(-pivot.x, -pivot.y);
        this._drawPart(blinkId);
        ctx.restore();
      }

      ctx.restore();
    };

    drawEye('mataL', 'kedipL', pv.eyeL, P.ParamEyeLOpen, -1);
    drawEye('mataR', 'kedipR', pv.eyeR, P.ParamEyeROpen, +1);

    // 6h. MUZZLE (protrudes forward in 2.5D + subtle jaw bounce when speaking)
    const jawDrop = P.ParamMouthOpenY * 7;
    const muzzleDx = nx * 42;
    const muzzleDy = -ny * 28;
    ctx.save();
    ctx.translate(pv.muzzle.x + muzzleDx, pv.muzzle.y + muzzleDy + jawDrop * 0.35);
    ctx.scale(1 - Math.abs(nx) * 0.055, 1 + P.ParamMouthOpenY * 0.025);
    ctx.translate(-pv.muzzle.x, -pv.muzzle.y);
    this._drawPart('moncong');
    ctx.restore();

    // 6i. NOSE (highest 3D depth protrusion!)
    const noseDx = nx * 52;
    const noseDy = -ny * 33;
    ctx.save();
    ctx.translate(pv.nose.x + noseDx, pv.nose.y + noseDy);
    ctx.scale(1 - Math.abs(nx) * 0.06, 1);
    ctx.translate(-pv.nose.x, -pv.nose.y);
    this._drawPart('hidung');
    ctx.restore();

    // 6j. MOUTH (smooth 5-viseme cross-fading + vertical mouth opening squash/stretch)
    const mouthDx = nx * 46;
    const mouthDy = -ny * 30 + jawDrop * 0.65;
    const openY = clamp(P.ParamMouthOpenY, 0, 1);
    const visemeIds = {
      closed: 'mulutClosed',
      A: 'mulutA',
      EI: 'mulutEI',
      O: 'mulutO',
      U: 'mulutU',
    };

    // Determine blend between closed smile and open vowel visemes
    const closedBlend = this.forcedViseme !== 'auto'
      ? this.visemeWeights.closed
      : clamp(1 - openY * 3.8, 0, 1);
    const openBlend = 1 - closedBlend;

    ctx.save();
    ctx.translate(pv.mouth.x + mouthDx, pv.mouth.y + mouthDy);
    ctx.scale(1 - Math.abs(nx) * 0.06, 1);

    if (closedBlend > 0.02) {
      ctx.save();
      ctx.globalAlpha = closedBlend;
      const smileStretch =
        this.state === 'success' ||
        this.state === 'farewell' ||
        this.headpatTimer > 0 ||
        this.winkTimer > 0
          ? 1.09
          : 1;
      ctx.scale(smileStretch, smileStretch);
      ctx.translate(-pv.mouth.x, -pv.mouth.y);
      this._drawPart('mulutClosed');
      ctx.restore();
    }

    if (openBlend > 0.02) {
      // Normalize open vowel weights
      const vowelKeys = ['A', 'EI', 'O', 'U'];
      let vSum = 0;
      for (const k of vowelKeys) vSum += this.visemeWeights[k];
      const scaleY = 0.52 + 0.52 * openY;
      const scaleX = 0.92 + 0.1 * openY;

      for (const k of vowelKeys) {
        const w = vSum > 0.001 ? this.visemeWeights[k] / vSum : (k === 'A' ? 1 : 0);
        const alpha = openBlend * w;
        if (alpha > 0.02) {
          ctx.save();
          ctx.globalAlpha = clamp(alpha, 0, 1);
          ctx.scale(scaleX, scaleY);
          ctx.translate(-pv.mouth.x, -pv.mouth.y);
          this._drawPart(visemeIds[k]);
          ctx.restore();
        }
      }
    }
    ctx.restore();

    // 6k. STATE DECORATIONS (Thinking ? marks -> Eureka glowing lightbulb / Success sparkles)
    if (this.state === 'thinking' && this.ideaTimer <= 0) {
      ctx.save();
      const popIn = Math.min(1, this.stateTime / 0.28);
      const easePop = 1 - Math.pow(1 - popIn, 3);

      const drawQuestionMark = (qx, qy, sz, rot, alpha, phase) => {
        const floatY = Math.sin(this.time * 3.3 + phase) * (sz * 0.14);
        const tilt = rot + Math.sin(this.time * 2.5 + phase) * 0.12;
        const pulse = (0.94 + 0.08 * Math.sin(this.time * 4.0 + phase)) * easePop;

        ctx.save();
        ctx.translate(qx, qy + floatY);
        ctx.rotate(tilt);
        ctx.scale(pulse, pulse);
        ctx.globalAlpha = alpha * easePop;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        const traceHook = () => {
          ctx.beginPath();
          ctx.moveTo(-sz * 0.26, -sz * 0.26);
          ctx.bezierCurveTo(-sz * 0.28, -sz * 0.62, sz * 0.32, -sz * 0.62, sz * 0.28, -sz * 0.22);
          ctx.bezierCurveTo(sz * 0.26, -sz * 0.02, 0, 0.02 * sz, 0, sz * 0.22);
        };

        // Deep outline matching Sigi's illustration linework
        traceHook();
        ctx.strokeStyle = '#3B2618';
        ctx.lineWidth = sz * 0.36;
        ctx.stroke();

        // Warm golden body
        traceHook();
        ctx.strokeStyle = '#FFE259';
        ctx.lineWidth = sz * 0.2;
        ctx.stroke();

        // Subtle bright top highlight
        traceHook();
        ctx.strokeStyle = '#FFF7C2';
        ctx.lineWidth = sz * 0.06;
        ctx.stroke();

        // Question mark dot
        ctx.beginPath();
        ctx.arc(0, sz * 0.48, sz * 0.17, 0, Math.PI * 2);
        ctx.fillStyle = '#3B2618';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(0, sz * 0.48, sz * 0.1, 0, Math.PI * 2);
        ctx.fillStyle = '#FFE259';
        ctx.fill();

        ctx.restore();
      };

      // Main playful "?" plus two smaller trailing "?" accents
      drawQuestionMark(1555, 420, 134, 0.14, 1.0, 0);
      drawQuestionMark(1680, 505, 80, 0.32, 0.85, -1.1);
      drawQuestionMark(1455, 320, 62, -0.14, 0.72, -2.0);
      ctx.restore();
    }

    // Glowing Lightbulb ("Eureka! Ketemu jawabannya!") replacing ? right before speaking
    if (this.ideaTimer > 0) {
      ctx.save();
      const elapsed = this.ideaDuration - this.ideaTimer;
      const inT = clamp(elapsed / 0.26, 0, 1);
      // Elastic easeOutBack pop-in
      const c1 = 1.70158;
      const c3 = c1 + 1;
      const popScale = 1 + c3 * Math.pow(inT - 1, 3) + c1 * Math.pow(inT - 1, 2);
      const fadeOut = clamp(this.ideaTimer / 0.34, 0, 1);
      const scaleBulb = Math.max(0.01, popScale * (0.88 + 0.12 * fadeOut));
      const floatY = Math.sin(this.time * 4.2) * 10;
      const glowPulse = 0.88 + 0.14 * Math.sin(this.time * 8.5);

      const lx = 1565;
      const ly = 410 + floatY;
      ctx.translate(lx, ly);
      ctx.scale(scaleBulb, scaleBulb);
      ctx.globalAlpha = fadeOut;

      // 1. Warm luminous radial glow halo
      const haloR = 175 * glowPulse;
      const halo = ctx.createRadialGradient(0, -18, 12, 0, -18, haloR);
      halo.addColorStop(0, 'rgba(255, 245, 165, 0.92)');
      halo.addColorStop(0.42, 'rgba(255, 224, 72, 0.45)');
      halo.addColorStop(0.78, 'rgba(255, 200, 40, 0.12)');
      halo.addColorStop(1, 'rgba(255, 200, 40, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(0, -18, haloR, 0, Math.PI * 2);
      ctx.fill();

      // 2. Animated light rays around the bulb
      ctx.save();
      ctx.lineCap = 'round';
      const rayAngles = [-2.55, -2.1, -1.57, -1.04, -0.59, -0.15, -2.99];
      for (let i = 0; i < rayAngles.length; i++) {
        const ang = rayAngles[i];
        const rPulse = 0.8 + 0.25 * Math.sin(this.time * 9.0 + i * 0.9);
        const r0 = 84;
        const r1 = 84 + 34 * rPulse;
        ctx.strokeStyle = '#FFF3A1';
        ctx.lineWidth = 11;
        ctx.beginPath();
        ctx.moveTo(Math.cos(ang) * r0, -18 + Math.sin(ang) * r0);
        ctx.lineTo(Math.cos(ang) * r1, -18 + Math.sin(ang) * r1);
        ctx.stroke();
      }
      ctx.restore();

      // 3. Glass bulb silhouette (classic pear-round shape)
      const bulbGrad = ctx.createRadialGradient(-14, -36, 8, 0, -16, 78);
      bulbGrad.addColorStop(0, '#FFFFFF');
      bulbGrad.addColorStop(0.32, '#FFF5A8');
      bulbGrad.addColorStop(0.75, '#FFE047');
      bulbGrad.addColorStop(1, '#F2B21B');

      ctx.beginPath();
      ctx.moveTo(-26, 44);
      ctx.bezierCurveTo(-28, 22, -62, 10, -62, -24);
      ctx.bezierCurveTo(-62, -64, -34, -90, 0, -90);
      ctx.bezierCurveTo(34, -90, 62, -64, 62, -24);
      ctx.bezierCurveTo(62, 10, 28, 22, 26, 44);
      ctx.closePath();
      ctx.fillStyle = bulbGrad;
      ctx.fill();
      ctx.lineWidth = 11;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#3B2618';
      ctx.stroke();

      // 4. Inner glowing filament & glass gloss
      ctx.strokeStyle = '#D97706';
      ctx.lineWidth = 6.5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(-11, 36);
      ctx.lineTo(-14, -4);
      ctx.lineTo(-5, -14);
      ctx.lineTo(0, -4);
      ctx.lineTo(5, -14);
      ctx.lineTo(14, -4);
      ctx.lineTo(11, 36);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.arc(0, -24, 42, -2.45, -1.75);
      ctx.stroke();

      // 5. Metal screw base matching Sigi's navy/gold palette
      ctx.fillStyle = '#47689E';
      ctx.strokeStyle = '#3B2618';
      ctx.lineWidth = 9;
      ctx.beginPath();
      ctx.roundRect(-24, 44, 48, 30, 10);
      ctx.fill();
      ctx.stroke();

      // Base ridges
      ctx.strokeStyle = '#93B4E8';
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.moveTo(-15, 55);
      ctx.lineTo(15, 55);
      ctx.moveTo(-13, 64);
      ctx.lineTo(13, 64);
      ctx.stroke();

      // Contact nub
      ctx.fillStyle = '#3B2618';
      ctx.beginPath();
      ctx.arc(0, 79, 11, 0, Math.PI);
      ctx.fill();

      ctx.restore();
    }

    // Apologetic / Error cute illustrated sweat drop near right temple
    if (this.state === 'apologetic') {
      ctx.save();
      const dropCycle = (this.stateTime * 0.58) % 1;
      const dropY = 635 + dropCycle * 78;
      const dropAlpha =
        Math.sin(clamp(dropCycle / 0.2, 0, 1) * Math.PI * 0.5) *
        clamp((1 - dropCycle) / 0.28, 0, 1);
      const dropX = 1358 + nx * 24;
      ctx.translate(dropX, dropY - ny * 16);
      ctx.globalAlpha = dropAlpha * 0.95;

      const grad = ctx.createLinearGradient(0, -44, 0, 36);
      grad.addColorStop(0, '#E0F2FE');
      grad.addColorStop(0.55, '#7DD3FC');
      grad.addColorStop(1, '#38BDF8');

      ctx.beginPath();
      ctx.moveTo(0, -44);
      ctx.bezierCurveTo(26, -6, 32, 22, 0, 34);
      ctx.bezierCurveTo(-32, 22, -26, -6, 0, -44);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.lineWidth = 9;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#3B2618';
      ctx.stroke();

      // Gloss highlight on sweat drop
      ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.beginPath();
      ctx.ellipse(-8, 6, 6, 13, -0.25, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Clear high-contrast disconnected signal badge floating cleanly above right ear/headset
      ctx.save();
      const pulse = 0.78 + 0.22 * Math.sin(this.time * 4.6);
      const bobY = Math.sin(this.time * 2.8) * 8;
      ctx.translate(1575, 425 + bobY);
      ctx.globalAlpha = pulse;
      ctx.lineCap = 'round';
      // Soft dark badge pill behind signal icon for instant contrast on both navy & cream backgrounds
      ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
      ctx.strokeStyle = '#3B2618';
      ctx.lineWidth = 9;
      ctx.beginPath();
      ctx.arc(0, 0, 62, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Signal arcs
      for (let i = 0; i < 2; i++) {
        const rad = 24 + i * 20;
        ctx.strokeStyle = '#FFE259';
        ctx.lineWidth = 8.5;
        ctx.beginPath();
        ctx.arc(0, 22, rad, -Math.PI * 0.78, -Math.PI * 0.22);
        ctx.stroke();
      }
      // Signal dot
      ctx.fillStyle = '#FFE259';
      ctx.beginPath();
      ctx.arc(0, 22, 7.5, 0, Math.PI * 2);
      ctx.fill();
      // Crisp coral-red slash indicating interrupted signal
      ctx.strokeStyle = '#3B2618';
      ctx.lineWidth = 15;
      ctx.beginPath();
      ctx.moveTo(-30, -28);
      ctx.lineTo(30, 28);
      ctx.stroke();
      ctx.strokeStyle = '#FB7185';
      ctx.lineWidth = 8.5;
      ctx.beginPath();
      ctx.moveTo(-30, -28);
      ctx.lineTo(30, 28);
      ctx.stroke();
      ctx.restore();
    }

    // Startled "!" pop when jolting awake from dozeOff
    if (this.dozeWakeTimer > 0) {
      const wp = 1 - this.dozeWakeTimer / Math.max(this.dozeWakeDuration, 0.1);
      if (wp < 0.44) {
        const popT = clamp(wp / 0.12, 0, 1);
        const fadeT = clamp((0.44 - wp) / 0.14, 0, 1);
        const sc = (0.4 + 0.72 * Math.sin(popT * Math.PI * 0.65)) * fadeT;
        ctx.save();
        ctx.translate(1525, 430 - wp * 35);
        ctx.rotate(0.18);
        ctx.scale(Math.max(0.01, sc), Math.max(0.01, sc));
        ctx.globalAlpha = fadeT;
        ctx.lineCap = 'round';

        // Exclamation bar
        ctx.beginPath();
        ctx.moveTo(0, -68);
        ctx.lineTo(0, 14);
        ctx.strokeStyle = '#3B2618';
        ctx.lineWidth = 42;
        ctx.stroke();
        ctx.strokeStyle = '#FFE259';
        ctx.lineWidth = 22;
        ctx.stroke();

        // Exclamation dot
        ctx.beginPath();
        ctx.arc(0, 52, 21, 0, Math.PI * 2);
        ctx.fillStyle = '#3B2618';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(0, 52, 12, 0, Math.PI * 2);
        ctx.fillStyle = '#FFE259';
        ctx.fill();
        ctx.restore();
      }
    }

    // Playful sparkle beside the winked eye (clear of headset cup edge)
    if (this.winkTimer > 0) {
      const kp = 1 - this.winkTimer / Math.max(this.winkDuration, 0.1);
      const envW = Math.sin(clamp(kp / 0.2, 0, 1) * Math.PI * 0.5) * clamp((1 - kp) / 0.25, 0, 1);
      const wx = (this.winkSide === 'left' ? 715 : 1335) + nx * 28;
      const wy = 718 - ny * 22;
      ctx.save();
      ctx.translate(wx, wy);
      ctx.scale(envW * 0.92, envW * 0.92);
      ctx.rotate(this.time * 2.2);
      ctx.fillStyle = '#FFE259';
      ctx.strokeStyle = '#3B2618';
      ctx.lineWidth = 6;
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const rad = i % 2 === 0 ? 36 : 13;
        const ang = (i * Math.PI) / 4;
        if (i === 0) ctx.moveTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
        else ctx.lineTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    if (
      this.state === 'success' ||
      this.state === 'farewell' ||
      this.headpatTimer > 0 ||
      this.noseBoopTimer > 0 ||
      this.activeIdle?.name === 'curiousLean'
    ) {
      ctx.save();
      const drawSparkle = (sx, sy, r, phase) => {
        const s = 0.65 + 0.45 * Math.sin(this.time * 5.2 + phase);
        ctx.save();
        ctx.translate(sx, sy);
        ctx.scale(s, s);
        ctx.rotate(Math.sin(this.time * 2.5 + phase) * 0.25);
        ctx.fillStyle = '#FFE15A';
        ctx.beginPath();
        for (let i = 0; i < 8; i++) {
          const rad = i % 2 === 0 ? r : r * 0.34;
          const ang = (i * Math.PI) / 4;
          if (i === 0) ctx.moveTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
          else ctx.lineTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
        }
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      };
      drawSparkle(430, 390, 44, 0);
      drawSparkle(1620, 420, 50, 1.7);
      drawSparkle(1540, 290, 28, 3.1);
      ctx.restore();
    }

    ctx.restore(); // end head

    // 7. FLOATING MUSICAL NOTES (Headset Vibe idle / headset tap)
    if (this.musicNotes.length > 0) {
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const n of this.musicNotes) {
        const tLife = n.age / n.life;
        const alpha = Math.sin(clamp(tLife / 0.18, 0, 1) * Math.PI * 0.5) * clamp((1 - tLife) / 0.35, 0, 1);
        const rot = Math.sin(n.age * 5 + n.wobblePhase) * 0.22;
        ctx.save();
        ctx.translate(n.x, n.y);
        ctx.rotate(rot);
        ctx.globalAlpha = alpha * 0.95;
        ctx.font = `700 ${Math.round(n.size)}px system-ui, sans-serif`;
        ctx.lineWidth = 10;
        ctx.strokeStyle = 'rgba(0, 30, 66, 0.55)';
        ctx.strokeText(n.symbol, 0, 0);
        ctx.fillStyle = n.color;
        ctx.fillText(n.symbol, 0, 0);
        ctx.restore();
      }
      ctx.restore();
    }

    // 7b. FLOATING SLEEPY "Zzz" PARTICLES (dozeOff idle)
    if (this.zzzParticles.length > 0) {
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const z of this.zzzParticles) {
        const tLife = z.age / z.life;
        const alpha = Math.sin(clamp(tLife / 0.2, 0, 1) * Math.PI * 0.5) * clamp((1 - tLife) / 0.32, 0, 1);
        const grow = 0.72 + tLife * 0.52;
        const rot = Math.sin(z.age * 3.0 + z.wobblePhase) * 0.16;
        ctx.save();
        ctx.translate(z.x, z.y);
        ctx.rotate(rot);
        ctx.scale(grow, grow);
        ctx.globalAlpha = alpha * 0.95;
        ctx.font = `800 ${Math.round(z.size)}px "DM Sans", system-ui, sans-serif`;
        ctx.lineJoin = 'round';
        ctx.lineWidth = 12;
        ctx.strokeStyle = '#3B2618';
        ctx.strokeText('Z', 0, 0);
        ctx.fillStyle = '#E0F2FE';
        ctx.fillText('Z', 0, 0);
        ctx.restore();
      }
      ctx.restore();
    }

    // 7c. FLOATING WARM FAREWELL HEARTS (farewell state)
    if (this.farewellHearts.length > 0) {
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const h of this.farewellHearts) {
        const tLife = h.age / h.life;
        const alpha = Math.sin(clamp(tLife / 0.2, 0, 1) * Math.PI * 0.5) * clamp((1 - tLife) / 0.35, 0, 1);
        const sc = 0.75 + Math.sin(clamp(tLife / 0.3, 0, 1) * Math.PI * 0.5) * 0.3;
        ctx.save();
        ctx.translate(h.x, h.y);
        ctx.rotate(Math.sin(h.age * 4 + h.wobblePhase) * 0.18);
        ctx.scale(sc, sc);
        ctx.globalAlpha = alpha * 0.92;
        ctx.font = `700 ${Math.round(h.size)}px system-ui, sans-serif`;
        ctx.lineWidth = 9;
        ctx.strokeStyle = '#3B2618';
        ctx.strokeText('♥', 0, 0);
        ctx.fillStyle = h.color;
        ctx.fillText('♥', 0, 0);
        ctx.restore();
      }
      ctx.restore();
    }

    // 8. OPTIONAL HIT-ZONE GUIDE OVERLAY (Studio preview)
    if (this.options.showHitZones) {
      ctx.save();
      ctx.lineWidth = 8;
      ctx.setLineDash([18, 12]);
      ctx.font = '700 34px system-ui, sans-serif';
      ctx.textAlign = 'center';

      // Headset cups
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.85)';
      ctx.fillStyle = 'rgba(250, 204, 21, 0.14)';
      ctx.beginPath();
      ctx.roundRect(455, 655, 215, 345, 70);
      ctx.roundRect(1378, 655, 215, 345, 70);
      ctx.fill();
      ctx.stroke();

      // Nose / Muzzle
      ctx.strokeStyle = 'rgba(251, 113, 133, 0.9)';
      ctx.fillStyle = 'rgba(251, 113, 133, 0.16)';
      ctx.beginPath();
      ctx.ellipse(1024, 1090, 220, 150, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Head / Top pat zone
      ctx.strokeStyle = 'rgba(56, 224, 255, 0.85)';
      ctx.fillStyle = 'rgba(56, 224, 255, 0.10)';
      ctx.beginPath();
      ctx.roundRect(685, 415, 678, 495, 160);
      ctx.fill();
      ctx.stroke();

      // Labels
      ctx.setLineDash([]);
      ctx.fillStyle = '#FFFFFF';
      ctx.strokeStyle = 'rgba(0, 30, 66, 0.85)';
      ctx.lineWidth = 8;
      const drawTag = (txt, x, y) => {
        ctx.strokeText(txt, x, y);
        ctx.fillText(txt, x, y);
      };
      drawTag('HEAD-PAT', 1024, 585);
      drawTag('MUSIK ♪', 560, 1045);
      drawTag('MUSIK ♪', 1488, 1045);
      drawTag('BOOP', 1024, 1110);
      drawTag('WAVE / SALAM', 1024, 1630);
      ctx.restore();
    }

    ctx.restore(); // end root/canvas transform

    // Optional live bone skeleton debug overlay
    if (this.options.debugSkeleton) {
      this._renderDebugSkeleton();
    }
  }

  _renderDebugSkeleton() {
    const ctx = this.ctx;
    const j = this.debugJoints;
    const links = [
      ['root', 'body'],
      ['body', 'neck'],
      ['neck', 'head'],
      ['head', 'earL'],
      ['head', 'earR'],
      ['head', 'antlerL'],
      ['head', 'antlerR'],
      ['body', 'armLShoulder'],
      ['armLShoulder', 'armLElbow'],
      ['armLElbow', 'armLWrist'],
      ['body', 'armRShoulder'],
      ['armRShoulder', 'armRElbow'],
      ['armRElbow', 'armRWrist'],
    ];

    ctx.save();
    ctx.strokeStyle = 'rgba(56, 224, 255, 0.85)';
    ctx.lineWidth = Math.max(2, this.canvas.width * 0.003);
    for (const [a, b] of links) {
      if (j[a] && j[b]) {
        ctx.beginPath();
        ctx.moveTo(j[a].x, j[a].y);
        ctx.lineTo(j[b].x, j[b].y);
        ctx.stroke();
      }
    }

    const r = Math.max(4, this.canvas.width * 0.007);
    for (const [name, pt] of Object.entries(j)) {
      ctx.fillStyle = name.startsWith('armR') ? '#FACC15' : name.startsWith('armL') ? '#FB7185' : '#38E0FF';
      ctx.strokeStyle = '#001E42';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }
}

export default SigiRigEngine;
