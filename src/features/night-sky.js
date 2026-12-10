import { visualFrames } from '../core/visual-frames.js';
import { createStarPulseRenderer, paintStar, starColor } from './night-sky-pulses.js';

const assets = ['far', 'middle', 'close', 'moon'].map(name => new URL(`../assets/night-sky/${name}.webp`, import.meta.url).href);
const depths = [7, 15, 28];
const themes = {
  nocturne: [260, .91, .95], adaptive: [null, .92, 1.05], blazing: [242, .72, .56],
  midnight: [222, .91, 1.12], paper: [38, 1.03, .79], matrix: [150, .8, 1.22],
  lavender: [279, 1.15, .86], crimson: [349, .85, 1.14],
};

function tint({ r, g, b }, theme) {
  const max = Math.max(r, g, b), delta = max - Math.min(r, g, b);
  const hue = !delta ? 260 : (max === r ? (g - b) / delta : max === g ? 2 + (b - r) / delta : 4 + (r - g) / delta) * 60;
  const [base, brightness, saturation] = themes[theme] || themes.nocturne;
  const difference = ((hue - (base ?? hue) + 540) % 360) - 180;
  const light = theme === 'paper';
  const shift = (base ?? hue) + difference * .65 - 257 + (light ? 180 : 0);
  return `hue-rotate(${shift}deg) ${light ? 'invert(.9)' : 'invert(0)'} saturate(${saturation}) brightness(${brightness})`;
}

const between = (min, max) => min + (max - min) * Math.random();
const profiles = {
  glow: {
    duration: [4800, 8900], rest: [2500, 8100], peaks: [[.38, .78, 1.18], [.61, .6, 1.1], [.82, .28, 1]],
  },
  flicker: {
    duration: [1400, 3100], rest: [1800, 9200], peaks: [[.16, .73, 1.04], [.31, .14, .93], [.51, 1, 1.17], [.72, .23, .98], [.83, .46, 1]],
  },
  flare: {
    duration: [2700, 5100], rest: [5700, 16000], peaks: [[.13, .33, 1.07], [.28, 1, 1.39], [.57, .44, 1.16], [.85, .12, 1]],
  },
  sleeper: {
    duration: [3300, 6800], rest: [9200, 24000], peaks: [[.22, .24, .99], [.39, .93, 1.29], [.52, .78, 1.17], [.76, .17, .94], [.92, .013, .79]],
  },
};

function makeStars() {
  let seed = 3617;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const bright = [[.198, .167], [.252, .32], [.36, .127], [.42, .247], [.48, .403], [.574, .181], [.66, .095], [.685, .352], [.777, .166], [.805, .393], [.932, .443]];
  const faint = { 3: 'glow', 9: 'flicker', 13: 'sleeper' };
  const visibleProfiles = ['glow', 'sleeper', 'flare', 'glow', 'flicker', 'flare', 'sleeper', 'flicker', 'glow', 'flare', 'sleeper'];
  return Array.from({ length: 151 }, (_, index) => {
    const focal = bright[index];
    const xPosition = .019 + random() * .962, drift = random();
    const [x, y] = focal || [xPosition, index % 3 === 0
      ? .2 + .28 * xPosition + (drift - .5) * .25
      : .052 + Math.pow(drift, 1.2) * .56];
    const kind = focal ? visibleProfiles[index] : x > .19 && y > .105 ? faint[index % 29] || 'steady' : 'steady';
    const tone = random(), size = focal ? 13 + random() * 8 : 2.15 + Math.pow(random(), 1.9) * 5.5;
    const resting = kind === 'sleeper' ? .013 : focal ? .33 + random() * .28 : .16 + random() * .32;
    const tint = tone < .28 ? '#ffe5c2' : tone < .71 ? '#c2d0ff' : '#e7c6ff';
    return { x, y, size, tint, resting, kind, profile: profiles[kind], angle: (-37 + tone * 69) * Math.PI / 180, bright: !!focal };
  });
}

function paintSteadyStars(canvas, stars, width, height, accent, paper, lit, blur) {
  const ratio = window.devicePixelRatio || 1;
  const paintedHeight = Math.min(height, Math.ceil(height * .62 + 12 + blur * 4));
  canvas.width = Math.ceil(width * ratio);
  canvas.height = Math.ceil(paintedHeight * ratio);
  canvas.style.height = `${paintedHeight}px`;
  const source = blur ? document.createElement('canvas') : canvas;
  if (blur) {
    source.width = canvas.width;
    source.height = canvas.height;
  }
  const context = source.getContext('2d');
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  for (const star of stars) {
    context.save();
    context.translate(star.x * width, star.y * height);
    context.globalAlpha = lit ? star.resting : star.resting * .5;
    paintStar(context, star.size, starColor(star, accent, paper), lit, false);
    context.restore();
  }
  if (blur) {
    const target = canvas.getContext('2d');
    target.filter = `blur(${blur * ratio}px)`;
    target.drawImage(source, 0, 0);
  }
}

function preparePlate(canvas, image, width, height, effect, padding = 0, cleanSky = false, blur = 0) {
  const cover = Math.max(width / image.naturalWidth, height / image.naturalHeight);
  const density = Math.min(window.devicePixelRatio || 1, 1 / cover);
  const rasterWidth = Math.ceil(width * density), rasterHeight = Math.ceil(height * density);
  const scale = Math.max(rasterWidth / image.naturalWidth, rasterHeight / image.naturalHeight);
  const w = image.naturalWidth * scale, h = image.naturalHeight * scale;
  const imageTop = (rasterHeight - h) / 2;
  // The two landscape overlays are clear above the horizon except for near-transparent compression noise.
  const trim = padding && !cleanSky ? Math.max(0, Math.floor(imageTop + h * .60 - blur * density * 4)) : 0;
  const top = imageTop - trim;
  canvas.width = rasterWidth;
  canvas.height = rasterHeight - trim;
  const trimCss = trim * height / rasterHeight;
  Object.assign(canvas.style, { width: `${width}px`, height: `${height - trimCss}px`, left: `${-padding}px`, top: `${trimCss - padding}px` });
  const context = canvas.getContext('2d');
  context.filter = effect(density);
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, (canvas.width - w) / 2, top, w, h);
  if (trim) {
    const edge = Math.max(1, Math.round(16 * density));
    const fade = context.createLinearGradient(0, 0, 0, edge);
    fade.addColorStop(0, 'transparent');
    fade.addColorStop(1, '#fff');
    context.filter = 'none';
    context.globalCompositeOperation = 'destination-in';
    context.fillStyle = fade;
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  if (!cleanSky) return;

  context.filter = 'none';
  // Replace the old moon's halo and JPEG bands before blending back into the original clouds.
  const horizon = context.createLinearGradient(0, top + h * .54, 0, top + h * .74);
  horizon.addColorStop(0, 'transparent');
  horizon.addColorStop(1, '#fff');
  context.globalCompositeOperation = 'destination-in';
  context.fillStyle = horizon;
  context.fillRect(0, 0, canvas.width, canvas.height);

  const sky = context.createLinearGradient(0, top, 0, top + h);
  sky.addColorStop(0, '#080613');
  sky.addColorStop(.19, '#0b0916');
  sky.addColorStop(.38, '#0e0c1e');
  sky.addColorStop(.55, '#131127');
  sky.addColorStop(.71, '#1a1830');
  sky.addColorStop(1, '#201932');
  context.globalCompositeOperation = 'destination-over';
  context.filter = effect(density);
  context.fillStyle = sky;
  const bleed = 64 * density;
  context.fillRect(-bleed, -bleed, canvas.width + bleed * 2, canvas.height + bleed * 2);
}

export class NightSky {
  constructor(shell) {
    this.shell = shell;
    this.element = document.createElement('div');
    this.element.className = 'night-sky';
    this.element.setAttribute('aria-hidden', 'true');
    this.element.innerHTML = `
      <div class="night-sky-plane"><canvas></canvas><canvas class="night-sky-moon"></canvas><div class="night-stars"></div></div>
      <div class="night-sky-plane"><canvas></canvas></div>
      <div class="night-sky-plane"><canvas></canvas></div>
      <div class="night-sky-shade"></div><div class="night-sky-veil"></div>`;
    shell.prepend(this.element);
    this.planes = [...this.element.querySelectorAll('.night-sky-plane')];
    this.plates = this.planes.map(plane => plane.firstElementChild);
    this.moon = this.element.querySelector('.night-sky-moon');
    this.starLayer = this.element.querySelector('.night-stars');
    const stars = makeStars();
    this.stars = stars.filter(star => star.profile);
    this.steadyStars = stars.filter(star => !star.profile);
    this.starPlate = document.createElement('canvas');
    this.pulsePlate = document.createElement('canvas');
    this.starLayer.prepend(this.starPlate, this.pulsePlate);
    this.motion = matchMedia('(prefers-reduced-motion: reduce)');
    this.x = this.y = this.targetX = this.targetY = 0;
    this.offsets = [0, 0, 0];
    this.onPointer = event => {
      if (event.pointerType === 'touch') return;
      this.targetX = Math.max(-1, Math.min(1, event.clientX / innerWidth * 2 - 1));
      this.targetY = Math.max(-1, Math.min(1, event.clientY / innerHeight * 2 - 1));
      this.requestFrame();
    };
    this.onLeave = () => { this.targetX = this.targetY = 0; this.requestFrame(); };
    this.onAvailability = () => this.syncMotion();
    this.resize = new ResizeObserver(() => this.requestFrame(true));
    this.resize.observe(this.element);
  }

  createPulseRenderer() {
    if (!this.pulseWorkerUnavailable && this.pulsePlate.transferControlToOffscreen && typeof Worker === 'function') {
      let worker, surface;
      const replacePlate = () => {
        const plate = document.createElement('canvas');
        this.pulsePlate.replaceWith(plate);
        this.pulsePlate = plate;
        this.starKey = null;
      };
      try {
        worker = new Worker(new URL('./night-sky-pulse-worker.js', import.meta.url), { type: 'module' });
        surface = this.pulsePlate.transferControlToOffscreen();
        const recover = () => {
          if (this.pulseWorker !== worker) return;
          worker.terminate();
          this.pulseWorker = this.pulseRenderer = null;
          this.pulseWorkerUnavailable = true;
          replacePlate();
          this.requestFrame(true);
        };
        this.pulseWorker = worker;
        worker.addEventListener('error', recover, { once: true });
        worker.addEventListener('message', recover, { once: true });
        worker.postMessage({ method: 'init', args: [surface] }, [surface]);
        const send = (method, ...args) => worker.postMessage({ method, args });
        return {
          configure: options => send('configure', options),
          update: (index, pulse) => send('update', index, pulse),
          reset: () => send('reset'),
          dispose: () => worker.terminate(),
        };
      } catch {
        worker?.terminate();
        this.pulseWorker = null;
        this.pulseWorkerUnavailable = true;
        if (surface) replacePlate();
      }
    }
    return createStarPulseRenderer(this.pulsePlate, () => document.createElement('canvas'));
  }

  apply(settings, accent, reduceMobile) {
    this.settings = settings;
    this.reduceMobile = reduceMobile;
    this.starAccent = `rgb(${accent.r} ${accent.g} ${accent.b})`;
    this.filter = tint(accent, settings.theme);
    this.blur = settings.windowMaterial && settings.nightSkyBlur ? settings.nightSkyBlurStrength : 0;
    this.element.style.setProperty('--night-opacity', settings.nightSkyOpacity / 100);
    this.element.style.setProperty('--star-blur', `${this.blur * .28}px`);
    this.starLayer.classList.toggle('night-stars-softened', this.blur > 0);
    this.element.hidden = !settings.nightSkyEnabled || settings.nightSkyOpacity === 0;
    this.shell.classList.toggle('night-sky-enabled', !this.element.hidden && !!this.rasterKey);
    if (!this.element.hidden && !this.lifecycle) {
      this.lifecycle = new AbortController();
      const { signal } = this.lifecycle;
      document.addEventListener('visibilitychange', this.onAvailability, { signal });
      window.addEventListener('resize', () => this.requestFrame(true), { signal });
      this.motion.addEventListener('change', this.onAvailability, { signal });
    } else if (this.element.hidden && this.lifecycle) {
      this.lifecycle.abort();
      this.lifecycle = null;
    }
    if (!this.element.hidden && !this.loading) {
      this.loading = Promise.all(assets.map(async url => {
        const image = new Image();
        image.src = url;
        await image.decode();
        return image;
      })).then(images => {
        if (!this.element.isConnected) return;
        this.images = images;
        this.requestFrame(true);
      }).catch(() => {
        this.loading = null;
        this.element.hidden = true;
        this.syncMotion();
      });
    }
    this.syncMotion();
  }

  syncMotion() {
    const available = !this.element.hidden && !document.hidden;
    this.moving = available && !this.reduceMobile && !this.motion.matches;
    this.parallax = this.moving && this.settings.nightSkyParallax;
    this.element.classList.toggle('night-sky-parallax', this.parallax);
    if (this.parallax && !this.pointer) {
      this.pointer = new AbortController();
      const { signal } = this.pointer;
      window.addEventListener('pointermove', this.onPointer, { passive: true, signal });
      document.documentElement.addEventListener('pointerleave', this.onLeave, { passive: true, signal });
      window.addEventListener('blur', this.onLeave, { signal });
    } else if (!this.parallax && this.pointer) {
      this.pointer.abort();
      this.pointer = null;
      this.x = this.y = this.targetX = this.targetY = 0;
    }
    const starlight = this.moving && this.settings.nightSkyStars;
    if (starlight && !this.starlight) {
      this.starlight = true;
      const start = performance.now();
      for (const star of this.stars) star.nextPulse = start + between(250, 10200);
      this.scheduleStars();
      this.scheduleMeteor();
    } else if (!starlight && this.starlight) {
      this.starlight = false;
      this.stopStarlight();
    }
    if (available) this.requestFrame(true);
    else this.stopFrame();
  }

  stopFrame() {
    clearTimeout(this.nextFrame);
    this.nextFrame = null;
    visualFrames.cancel(this.frame);
    this.frame = null;
    this.element.classList.remove('night-sky-tracking');
  }

  requestFrame(soon = false) {
    if (!this.images || this.element.hidden || document.hidden) return;
    if (soon) { clearTimeout(this.nextFrame); this.nextFrame = null; }
    if (this.frame || this.nextFrame) return;
    const draw = () => {
      this.nextFrame = null;
      this.frame = visualFrames.request(time => this.paint(time));
    };
    const interval = this.settings.windowMaterial ? 1000 / 30 : 1000 / 60;
    const wait = interval - (performance.now() - (this.lastFrame ?? 0)) - 7;
    if (soon || wait <= 0) draw();
    else this.nextFrame = setTimeout(draw, wait);
  }

  prepare() {
    const { clientWidth: width, clientHeight: height } = this.element;
    if (!width || !height) return false;
    const key = `${width}:${height}:${window.devicePixelRatio}:${this.filter}:${this.blur}`;
    if (key === this.rasterKey) return true;
    // Crop at the display's pixel density, then move the already tinted textures.
    const padding = Math.ceil(54 + this.blur * 1.8);
    const effect = density => `${this.filter}${this.blur ? ` blur(${this.blur * density}px)` : ''}`;
    this.plates.forEach((plate, index) => preparePlate(plate, this.images[index], width + padding * 2, height + padding * 2,
      effect, padding, index === 0, this.blur));
    const chrome = [...this.shell.querySelectorAll('.toolbar, .mobile-topbar')].find(node => node.offsetHeight > 0);
    const chromeBottom = chrome ? chrome.getBoundingClientRect().bottom - this.element.getBoundingClientRect().top : 0;
    this.starLayer.style.top = `${Math.min(height * .42, chromeBottom + 44)}px`;
    const moonWidth = Math.min(292, Math.max(166, width * .17), height * .41, Math.max(1, height - chromeBottom - 44) / .96);
    const moonHeight = moonWidth * .96;
    preparePlate(this.moon, this.images[3], moonWidth, moonHeight, density => `${effect(density)}${this.settings.theme === 'paper' ? ' invert(.82)' : ''}`);
    const right = Math.max(moonWidth / 2 + 22, width * (width < 900 ? .13 : .095));
    this.moon.style.left = `${width - right - moonWidth / 2}px`;
    const moonTop = Math.min(height - moonHeight - 22, Math.max(height * .285 - moonHeight / 2, chromeBottom + 22));
    this.moon.style.top = `${Math.max(18, moonTop)}px`;
    this.rasterKey = key;
    this.shell.classList.add('night-sky-enabled');
    return true;
  }

  paint(time) {
    this.frame = null;
    if (this.element.hidden || !this.prepare()) return;
    const interval = 1000 / (this.settings.windowMaterial ? 30 : 60);
    const starKey = `${this.rasterKey}:${this.starAccent}:${this.settings.theme}:${this.settings.nightSkyStars}:${interval}`;
    if (this.starKey !== starKey) {
      const { clientWidth, clientHeight } = this.starLayer;
      if (clientWidth && clientHeight) {
        const paper = this.settings.theme === 'paper', lit = this.settings.nightSkyStars, blur = this.blur * .28;
        paintSteadyStars(this.starPlate, this.steadyStars, clientWidth, clientHeight, this.starAccent, paper, lit, blur);
        this.pulsePlate.style.height = `${Math.min(clientHeight, Math.ceil(clientHeight * .62 + 24 + blur * 6))}px`;
        this.pulseRenderer ??= this.createPulseRenderer();
        this.pulseRenderer.configure({
          stars: this.stars, width: clientWidth, height: clientHeight, ratio: window.devicePixelRatio || 1,
          accent: this.starAccent, paper, lit, blur, interval,
        });
        this.starKey = starKey;
      }
    }
    const elapsed = time - (this.lastFrame ?? time);
    const dt = elapsed > 100 || elapsed <= 0 ? 16 : Math.min(64, elapsed);
    this.lastFrame = time;
    const amount = 1 - Math.exp(-dt / 112);
    this.x += (this.targetX - this.x) * amount;
    this.y += (this.targetY - this.y) * amount;
    const tracking = this.parallax && Math.abs(this.targetX - this.x) + Math.abs(this.targetY - this.y) > .006;
    if (!tracking) { this.x = this.targetX; this.y = this.targetY; }
    this.element.classList.toggle('night-sky-tracking', tracking);
    const strength = this.settings.nightSkyParallaxStrength / 100;
    const density = window.devicePixelRatio || 1;
    const pixel = value => tracking ? value : Math.round(value * density) / density;
    this.planes.forEach((plane, index) => {
      const depth = depths[index] * strength;
      const x = this.offsets[index] = pixel(-this.x * depth);
      const y = pixel(-this.y * depth * .64);
      const translation = x || y ? `${x.toFixed(2)}px ${y.toFixed(2)}px` : 'none';
      if (plane.style.translate !== translation) plane.style.translate = translation;
    });
    if (tracking) this.requestFrame();
  }

  scheduleStars() {
    const next = Math.min(...this.stars.map(star => star.nextPulse));
    this.starTimer = setTimeout(() => {
      const now = performance.now();
      for (const [index, star] of this.stars.entries()) {
        if (star.nextPulse > now) continue;
        const { profile, resting } = star;
        const duration = between(...profile.duration);
        const strength = between(.74, 1);
        const peaks = profile.peaks.map(([offset, light, scale]) => [offset, light * strength, scale]);
        star.pulse = { start: performance.timeOrigin + now, duration, frames: [[0, resting, 1], ...peaks, [1, resting, 1]] };
        star.nextPulse = now + duration + between(...profile.rest);
        this.pulseRenderer?.update(index, star.pulse);
      }
      if (this.starlight) this.scheduleStars();
    }, Math.max(0, next - performance.now()));
  }

  scheduleMeteor() {
    if (this.meteorTimer || this.meteor) return;
    this.meteorTimer = setTimeout(() => {
      this.meteorTimer = null;
      this.shoot();
    }, between(115000, 285000));
  }

  shoot() {
    if (!this.starlight || this.meteor) return;
    clearTimeout(this.meteorTimer);
    this.meteorTimer = null;
    const meteor = document.createElement('i');
    meteor.className = 'night-meteor';
    meteor.innerHTML = '<i></i>';
    const distance = Math.min(320, Math.max(130, this.element.clientWidth * .22));
    const angle = between(.33, .65);
    Object.assign(meteor.style, { left: `${between(17, 66)}%`, top: `${between(9, 27)}%`, rotate: `${angle}rad` });
    meteor.style.setProperty('--meteor-tail', `${distance * .52}px`);
    this.starLayer.append(meteor);
    this.meteor = meteor;
    const flight = meteor.animate([
      { translate: '0 0', opacity: 0 }, { opacity: .93, offset: .19 }, { opacity: .74, offset: .55 },
      { translate: `${distance * Math.cos(angle)}px ${distance * Math.sin(angle)}px`, opacity: 0 },
    ], { duration: 1260, easing: 'cubic-bezier(.33,.15,.62,.95)', fill: 'both' });
    flight.onfinish = () => {
      if (this.meteor !== meteor) return;
      this.meteor = null;
      meteor.remove();
      this.scheduleMeteor();
    };
  }

  stopStarlight() {
    clearTimeout(this.starTimer);
    clearTimeout(this.meteorTimer);
    this.meteorTimer = null;
    for (const star of this.stars) star.pulse = null;
    this.pulseRenderer?.reset();
    this.meteor?.remove();
    this.meteor = null;
  }

  destroy() {
    this.stopFrame();
    this.stopStarlight();
    this.pulseRenderer?.dispose();
    this.pulseWorker = this.pulseRenderer = null;
    this.lifecycle?.abort();
    this.pointer?.abort();
    this.resize.disconnect();
    this.element.remove();
  }
}
