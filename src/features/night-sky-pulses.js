export function starColor(star, accent, paper) {
  return paper ? `color-mix(in srgb, ${accent} 55%, #efe3d9)` : `color-mix(in srgb, ${star.tint} 76%, ${accent})`;
}

export function paintStar(context, size, color, lit, bright) {
  const extent = size * Math.SQRT1_2;
  const fill = gradient => {
    context.fillStyle = gradient;
    context.fillRect(-size / 2, -size / 2, size, size);
  };
  if (lit) {
    const halo = context.createRadialGradient(0, 0, 0, 0, 0, extent * .67);
    halo.addColorStop(0, `color-mix(in srgb, ${color} 60%, transparent)`);
    halo.addColorStop(1, 'transparent');
    fill(halo);
  }
  const light = context.createRadialGradient(0, 0, 0, 0, 0, extent);
  light.addColorStop(0, lit ? '#fff' : '#f8f4ff');
  light.addColorStop(lit ? .11 : .09, color);
  light.addColorStop(lit ? .27 : .32, 'transparent');
  fill(light);
  if (!lit || !bright) return;
  const rayColor = `color-mix(in srgb, ${color} 79%, transparent)`;
  const ray = (width, height) => {
    context.save();
    context.scale(size * 1.48 * width, size * 1.48 * height);
    const gradient = context.createRadialGradient(0, 0, 0, 0, 0, 1);
    gradient.addColorStop(0, rayColor);
    gradient.addColorStop(1, 'transparent');
    context.fillStyle = gradient;
    context.fillRect(-1, -1, 2, 2);
    context.restore();
  };
  ray(.42, .03);
  ray(.04, .51);
}

function preparePulseStars(canvas, createCanvas, { stars, width, height, ratio, accent, paper, lit, blur }) {
  const bandHeight = Math.min(height, Math.ceil(height * .62 + 24 + blur * 6));
  canvas.width = Math.ceil(width * ratio);
  canvas.height = Math.ceil(bandHeight * ratio);
  const context = canvas.getContext('2d');
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  for (const star of stars) {
    const sprite = createCanvas();
    const size = Math.ceil((star.size * 2 + blur * 8 + 2) * ratio);
    sprite.width = sprite.height = size;
    const stamp = sprite.getContext('2d');
    stamp.setTransform(ratio, 0, 0, ratio, size / 2, size / 2);
    stamp.rotate(star.angle);
    paintStar(stamp, star.size, starColor(star, accent, paper), lit, star.bright);
    if (blur) {
      const prepared = createCanvas();
      prepared.width = prepared.height = size;
      const target = prepared.getContext('2d');
      target.filter = `blur(${blur * ratio}px)`;
      target.drawImage(sprite, 0, 0);
      star.sprite = prepared;
    } else {
      star.sprite = sprite;
    }
    star.cx = star.x * width;
    star.cy = star.y * height;
    star.diameter = size / ratio;
  }
  return { context, width, height: bandHeight, lit };
}

function easePulse(progress) {
  // Invert the x coordinate of CSS ease-in-out before evaluating its y coordinate.
  let low = 0, high = 1;
  for (let i = 0; i < 12; i++) {
    const t = (low + high) / 2, remaining = 1 - t;
    if (3 * t * remaining * (.42 * remaining + .58 * t) + t ** 3 < progress) low = t;
    else high = t;
  }
  const t = (low + high) / 2;
  return t * t * (3 - 2 * t);
}

function paintPulseStars(surface, stars, time) {
  const { context, width, height, lit } = surface;
  context.clearRect(0, 0, width, height);
  for (const star of stars) {
    let scale = 1, opacity = lit ? star.resting : star.resting * .5;
    const pulse = star.pulse;
    if (pulse && time < pulse.start + pulse.duration) {
      const progress = Math.max(0, (time - pulse.start) / pulse.duration);
      const next = pulse.frames.findIndex(([offset]) => offset > progress);
      const [from, oldOpacity, oldScale] = pulse.frames[next - 1];
      const [to, newOpacity, newScale] = pulse.frames[next];
      const amount = easePulse((progress - from) / (to - from));
      opacity = oldOpacity + (newOpacity - oldOpacity) * amount;
      scale = oldScale + (newScale - oldScale) * amount;
    }
    const length = star.diameter * scale;
    context.globalAlpha = opacity;
    context.drawImage(star.sprite, star.cx - length / 2, star.cy - length / 2, length, length);
  }
}

export function createStarPulseRenderer(canvas, createCanvas) {
  let surface, stars, frame = 0, previous = -Infinity, interval = 1000 / 60, dirty = false;

  function request() {
    if (!frame && surface) frame = requestAnimationFrame(draw);
  }

  function draw(time) {
    frame = 0;
    const now = performance.timeOrigin + time;
    const moving = stars.some(({ pulse }) => pulse && now < pulse.start + pulse.duration);
    if (dirty || time - previous + .25 >= interval || !moving) {
      paintPulseStars(surface, stars, now);
      dirty = false;
      previous = time;
    }
    if (moving) request();
  }

  return {
    configure(options) {
      stars = options.stars.map(star => ({ ...star }));
      interval = options.interval;
      surface = preparePulseStars(canvas, createCanvas, { ...options, stars });
      dirty = true;
      request();
    },
    update(index, pulse) {
      if (!surface) return;
      stars[index].pulse = pulse;
      request();
    },
    reset() {
      if (!surface) return;
      for (const star of stars) star.pulse = null;
      dirty = true;
      request();
    },
    dispose() {
      cancelAnimationFrame(frame);
      frame = 0;
      surface = stars = undefined;
    },
  };
}
