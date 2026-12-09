import { visualFrames } from '../core/visual-frames.js';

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

function makeStars() {
  let seed = 3617;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  return Array.from({ length: 66 }, (_, index) => ({
    x: .02 + random() * .96, y: .03 + random() * .64,
    radius: .43 + random() * .66, light: .25 + random() * .53,
    speed: 2 * Math.PI / (4000 + random() * 8000), phase: random() * Math.PI * 2,
    flare: index % 11 === 0,
  }));
}

function raster(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  context.imageSmoothingQuality = 'high';
  return [canvas, context];
}

function glint(color) {
  const [canvas, context] = raster(32, 32);
  const halo = context.createRadialGradient(16, 16, 0, 16, 16, 15);
  halo.addColorStop(0, '#fff');
  halo.addColorStop(.2, color);
  halo.addColorStop(1, 'transparent');
  context.fillStyle = halo;
  context.fillRect(0, 0, 32, 32);
  return canvas;
}

export class NightSky {
  constructor(shell) {
    this.shell = shell;
    this.element = document.createElement('div');
    this.element.className = 'night-sky';
    this.element.setAttribute('aria-hidden', 'true');
    this.canvas = document.createElement('canvas');
    this.context = this.canvas.getContext('2d', { alpha: false });
    this.element.append(this.canvas);
    shell.prepend(this.element);
    this.stars = makeStars();
    this.motion = matchMedia('(prefers-reduced-motion: reduce)');
    this.x = this.y = this.targetX = this.targetY = 0;
    this.offsets = [0, 0, 0];
    this.onPointer = event => {
      if (event.pointerType === 'touch') return;
      this.targetX = Math.max(-1, Math.min(1, event.clientX / innerWidth * 2 - 1));
      this.targetY = Math.max(-1, Math.min(1, event.clientY / innerHeight * 2 - 1));
      this.requestFrame(true);
    };
    this.onLeave = () => { this.targetX = this.targetY = 0; this.requestFrame(true); };
    this.onAvailability = () => this.syncMotion();
    this.resize = new ResizeObserver(() => this.requestFrame(true));
    this.resize.observe(this.element);
  }

  apply(settings, accent, reduceMobile) {
    this.settings = settings;
    this.accent = accent;
    this.reduceMobile = reduceMobile;
    this.filter = tint(accent, settings.theme);
    this.blur = settings.windowMaterial && settings.nightSkyBlur ? settings.nightSkyBlurStrength : 0;
    this.element.style.setProperty('--night-opacity', settings.nightSkyOpacity / 100);
    this.element.hidden = !settings.nightSkyEnabled || settings.nightSkyOpacity === 0;
    this.shell.classList.toggle('night-sky-enabled', !this.element.hidden && !!this.images);
    if (!this.element.hidden && !this.lifecycle) {
      this.lifecycle = new AbortController();
      const { signal } = this.lifecycle;
      document.addEventListener('visibilitychange', this.onAvailability, { signal });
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
      }).catch(() => { this.element.hidden = true; this.syncMotion(); });
    }
    this.syncMotion();
  }

  syncMotion() {
    const available = !this.element.hidden && !document.hidden;
    const moving = available && !this.reduceMobile && !this.motion.matches;
    const parallax = moving && this.settings.nightSkyParallax;
    this.moving = moving;
    this.parallax = parallax;
    if (parallax && !this.pointer) {
      this.pointer = new AbortController();
      const { signal } = this.pointer;
      window.addEventListener('pointermove', this.onPointer, { passive: true, signal });
      document.documentElement.addEventListener('pointerleave', this.onLeave, { passive: true, signal });
      window.addEventListener('blur', this.onLeave, { signal });
    } else if (!parallax && this.pointer) {
      this.pointer.abort();
      this.pointer = null;
      this.x = this.y = this.targetX = this.targetY = 0;
    }
    if (moving && this.settings.nightSkyStars) this.scheduleMeteor();
    else {
      clearTimeout(this.meteorTimer);
      this.meteorTimer = null;
      this.meteor = null;
    }
    if (available) this.requestFrame(true);
    else this.stopFrame();
  }

  stopFrame() {
    clearTimeout(this.nextFrame);
    this.nextFrame = null;
    visualFrames.cancel(this.frame);
    this.frame = null;
  }

  requestFrame(soon = false) {
    if (!this.images || this.element.hidden || document.hidden) return;
    if (soon) { clearTimeout(this.nextFrame); this.nextFrame = null; }
    if (this.frame || this.nextFrame) return;
    const draw = () => {
      this.nextFrame = null;
      this.frame = visualFrames.request(time => this.paint(time));
    };
    if (soon) draw();
    else {
      const changing = this.meteor || Math.abs(this.targetX - this.x) + Math.abs(this.targetY - this.y) > .01;
      const period = changing ? 33 : 55;
      this.nextFrame = setTimeout(draw, Math.max(0, period - (performance.now() - this.lastFrame) - 6));
    }
  }

  prepare() {
    const { clientWidth, clientHeight } = this.element;
    if (!clientWidth || !clientHeight) return false;
    const key = `${clientWidth}:${clientHeight}:${this.filter}:${this.blur}:${this.settings.accent}`;
    if (key === this.rasterKey) return true;
    this.rasterKey = key;
    // Reuse the filtered rasters so movement never filters the viewport at every frame.
    this.ratio = Math.min(1, Math.sqrt(375000 / (clientWidth * clientHeight)));
    const { ratio, filter, blur } = this;
    this.width = this.canvas.width = Math.round(clientWidth * ratio);
    this.height = this.canvas.height = Math.round(clientHeight * ratio);
    this.padding = Math.ceil((54 + blur * 1.4) * ratio);
    const width = this.width + this.padding * 2, height = this.height + this.padding * 2;
    const effect = `${filter}${blur ? ` blur(${blur * ratio}px)` : ''}`;
    this.plates = this.images.slice(0, 3).map(image => {
      const [canvas, context] = raster(width, height);
      context.filter = effect;
      const cover = Math.max(width / image.width, height / image.height);
      const w = image.width * cover, h = image.height * cover;
      context.drawImage(image, (width - w) / 2, (height - h) / 2, w, h);
      return canvas;
    });
    const moonSize = Math.round(Math.min(292, Math.max(166, clientWidth * .17)) * ratio);
    const [moon, moonContext] = raster(moonSize, Math.round(moonSize * .96));
    moonContext.filter = `${effect}${this.settings.theme === 'paper' ? ' invert(.82)' : ''}`;
    moonContext.drawImage(this.images[3], 0, 0, moon.width, moon.height);
    this.moon = moon;
    this.moonX = this.width - (clientWidth < 900 ? clientWidth * .13 : Math.min(180, Math.max(78, clientWidth * .095))) * ratio;
    this.moonY = Math.min(184, Math.max(86, clientHeight * .17)) * ratio;
    const { r, g, b } = this.accent;
    this.glints = [glint(`rgba(${r * .42 + 148},${g * .36 + 148},${b * .36 + 146},.82)`), glint('#c2cfffaf')];
    const context = this.context;
    this.shade = context.createLinearGradient(0, 0, 0, this.height);
    this.shade.addColorStop(.62, 'transparent');
    this.shade.addColorStop(1, this.settings.theme === 'paper' ? 'rgba(255,248,230,.14)' : 'rgba(5,4,9,.25)');
    this.shell.classList.add('night-sky-enabled');
    return true;
  }

  paint(time) {
    this.frame = null;
    if (this.element.hidden || !this.prepare()) return;
    const dt = Math.min(64, Math.max(0, time - (this.lastFrame ?? time)));
    this.lastFrame = time;
    const amount = 1 - Math.exp(-dt / 112);
    this.x += (this.targetX - this.x) * amount;
    this.y += (this.targetY - this.y) * amount;
    const context = this.context, ratio = this.ratio, strength = this.settings.nightSkyParallaxStrength / 100;
    for (let index = 0; index < this.plates.length; index++) {
      const sway = this.parallax ? Math.sin(time / (4300 + index * 430) + index * 2.3) : 0;
      const depth = depths[index] * strength;
      const x = this.offsets[index] = -this.x * depth * ratio;
      const y = -this.y * depth * .64 * ratio;
      context.drawImage(this.plates[index], x + sway * 4 * ratio - this.padding, y + sway * 2 * ratio - this.padding);
      if (index === 0) this.paintSky(time, x, y);
    }
    context.fillStyle = this.shade;
    context.fillRect(0, 0, this.width, this.height);
    if (this.moving && (this.parallax || this.settings.nightSkyStars)) this.requestFrame();
  }

  paintSky(time, dx, dy) {
    const context = this.context, ratio = this.ratio;
    const sway = this.parallax ? Math.sin(time / 3500) : 0;
    context.save();
    context.translate(this.moonX + dx + sway * 2 * ratio, this.moonY + dy - sway * 3 * ratio);
    context.rotate(sway * .066);
    context.drawImage(this.moon, -this.moon.width / 2, -this.moon.height / 2);
    context.restore();
    const glow = this.settings.nightSkyStars;
    context.fillStyle = this.settings.theme === 'paper' ? '#fffcf7' : '#ece7ff';
    for (const star of this.stars) {
      const wave = this.moving && glow ? (Math.sin(time * star.speed + star.phase) + 1) / 2 : .34;
      const x = star.x * this.width + dx, y = star.y * this.height + dy;
      context.globalAlpha = star.light * (glow ? .4 + wave * .6 : .33);
      const radius = star.radius * ratio;
      if (glow && (star.flare || this.blur)) {
        const size = (star.flare ? 13 : 4) * ratio + this.blur * ratio;
        context.drawImage(this.glints[wave > .57 ? 1 : 0], x - size / 2, y - size / 2, size, size);
      }
      if (!this.blur) {
        context.beginPath();
        context.arc(x, y, radius, 0, Math.PI * 2);
        context.fill();
      }
    }
    context.globalAlpha = 1;
    if (this.meteor) this.paintMeteor(time);
  }

  scheduleMeteor() {
    if (this.meteorTimer || this.meteor) return;
    this.meteorTimer = setTimeout(() => {
      this.meteorTimer = null;
      this.shoot();
    }, 115000 + Math.random() * 170000);
  }

  shoot() {
    if (this.element.hidden || !this.settings.nightSkyStars || !this.moving || this.meteor) return;
    this.meteor = { time: performance.now(), x: .17 + Math.random() * .49, y: .09 + Math.random() * .19, angle: .33 + Math.random() * .32 };
    this.requestFrame(true);
  }

  paintMeteor(time) {
    const progress = Math.max(0, (time - this.meteor.time) / 1260);
    if (progress >= 1) { this.meteor = null; this.scheduleMeteor(); return; }
    const { x, y, angle } = this.meteor, context = this.context, ratio = this.ratio;
    const distance = Math.min(320 * ratio, Math.max(130 * ratio, this.width * .22));
    const travelled = distance * (.24 * progress + .76 * progress * progress);
    const tail = distance * (.07 + .44 * Math.sin(progress * Math.PI * .74));
    context.save();
    context.translate(x * this.width + travelled * Math.cos(angle), y * this.height + travelled * Math.sin(angle));
    context.rotate(angle);
    context.globalAlpha = Math.min(1, progress * 8) * Math.pow(1 - progress, .7);
    const streak = context.createLinearGradient(-tail, 0, 0, 0);
    streak.addColorStop(0, 'transparent');
    streak.addColorStop(.65, '#9d8be182');
    streak.addColorStop(.94, '#e4d6ffbd');
    streak.addColorStop(1, '#fff8ff');
    context.fillStyle = streak;
    context.beginPath();
    context.moveTo(-tail, 0);
    context.quadraticCurveTo(-tail * .26, -1.8 * ratio, 0, -ratio);
    context.quadraticCurveTo(ratio, 0, 0, ratio);
    context.quadraticCurveTo(-tail * .36, ratio, -tail, 0);
    context.fill();
    const size = (13 + this.blur * .45) * ratio;
    context.drawImage(this.glints[0], -size / 2, -size / 2, size, size);
    context.restore();
  }

  destroy() {
    this.stopFrame();
    this.lifecycle?.abort();
    this.pointer?.abort();
    this.resize.disconnect();
    clearTimeout(this.meteorTimer);
    this.element.remove();
  }
}
