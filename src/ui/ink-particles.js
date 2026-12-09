export function inkParticleVariation(index, factor) {
  const value = Math.sin(index * 37.61 + factor * 91.37) * 43758.5453;
  return value - Math.floor(value);
}

export function inkParticleTargets(pixels, width, height) {
  const points = [];
  const cell = 4;
  for (let y = 0; y < height; y += cell) {
    for (let x = 0; x < width; x += cell) {
      let best = 0;
      let targetX = x;
      let targetY = y;
      for (let row = y; row < Math.min(y + cell, height); row++) {
        for (let column = x; column < Math.min(x + cell, width); column++) {
          const alpha = pixels[(row * width + column) * 4 + 3];
          const score = alpha - Math.hypot(column - x - 1.5, row - y - 1.5) * 12;
          if (score <= best) continue;
          best = score;
          targetX = column;
          targetY = row;
        }
      }
      if (best > 112) points.push([targetX + .5, targetY + .5]);
    }
  }
  return points;
}

export function createInkParticleWave(points, start, seed = 0) {
  return points.map((point, index) => {
    const indexWithSeed = index + seed;
    return {
      ...point,
      start: start + point.fraction * .44 + inkParticleVariation(indexWithSeed, 20) * .38,
      span: .88 + inkParticleVariation(indexWithSeed, 21) * .43,
      drift: (inkParticleVariation(indexWithSeed, 22) - .5) * 64,
      lift: 8 + inkParticleVariation(indexWithSeed, 23) * 25,
      curve: (inkParticleVariation(indexWithSeed, 24) - .5) * 12,
      radius: .36 + inkParticleVariation(indexWithSeed, 25) * .53,
      brightness: .47 + inkParticleVariation(indexWithSeed, 26) * .43,
    };
  });
}

const smooth = t => t * t * (3 - 2 * t);

export function paintInkParticle(context, dot, time, opacity) {
  const age = time - dot.start;
  if (age <= 0 || opacity <= 0) return;
  const progress = Math.min(1, age / dot.span);
  const appear = smooth(Math.min(1, age / .22));
  const scatter = 1 - smooth(progress);
  const arc = Math.sin(Math.PI * progress);
  context.globalAlpha = dot.brightness * appear * opacity;
  context.beginPath();
  context.arc(dot.x + dot.drift * scatter + dot.curve * arc,
    dot.y + dot.lift * scatter - 2.3 * arc, dot.radius * (.84 + .16 * progress), 0, Math.PI * 2);
  context.fill();
}

export function paintInkParticleWave(context, dots, time, opacity) {
  for (const dot of dots) paintInkParticle(context, dot, time, opacity);
}
