export function mountInkPreloader(scene, { archiveMode = false, startup = false } = {}) {
  const canvas = scene.querySelector('.ink-preloader-canvas');
  const fallback = scene.querySelector('.ink-preloader-title');
  const statusLabel = scene.querySelector('.ink-preloader-status');
  const replay = scene.querySelector('.ink-preloader-replay');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const context = canvas.getContext('2d', { alpha: true });
  if (!context || typeof Path2D !== 'function') {
    scene.classList.remove('ink-preloader-pending');
    return;
  }

  const playbackRate = archiveMode ? 1 : 1.06;
  const writingRate = archiveMode ? 1 : 1.12;
  const listeners = new AbortController();
  const { signal } = listeners;
  let complete;
  const finished = new Promise(resolve => { complete = resolve; });

  const touch = 62;
  const corner = 176;
  const draw = 324;
  const carry = 462;
  const sweep = 580;

  // Each cubic specifies end pressure, end speed and an optional mid-stroke push.
  const lettering = [
    { start: [-21, -18, .10], curves: [
      [-10, 3, 7, 5, 20, -7, .53, draw],
      [39, -24, 48, -66, 57, -95, .75, carry, sweep],
      [62, -111, 67, -127, 74, -123, .25, touch],
      [81, -119, 78, -88, 82, -66, .83, carry],
      [87, -41, 96, -9, 105, -2, .69, corner, carry],
      [115, 7, 127, -49, 139, -79, .30, carry, sweep],
      [149, -105, 157, -121, 169, -124, .57, corner, carry],
      [184, -128, 187, -114, 177, -109, .11, touch, draw],
    ] },
    { start: [140, -5, .10], curves: [
      [148, -11, 151, -40, 168, -56, .35, carry],
      [182, -70, 197, -66, 194, -44, .34, draw],
      [191, -25, 174, 3, 156, 0, .85, corner, carry],
      [141, -3, 146, -29, 159, -47, .54, carry],
      [168, -62, 182, -68, 184, -59, .22, corner],
      [183, -46, 194, -42, 211, -47, .15, carry],
      [227, -52, 236, -65, 240, -59, .26, touch, carry],
      [247, -49, 231, -68, 217, -57, .40, draw],
      [201, -45, 191, -10, 204, -2, .90, corner, carry],
      [224, 12, 248, -18, 263, -44, .20, sweep],
      [274, -65, 279, -89, 284, -92, .15, touch],
      [289, -97, 279, -76, 275, -69, .36, draw],
      [261, -44, 239, -9, 247, -2, .96, corner, carry],
      [254, 5, 270, -2, 283, -19, .12, touch, carry],
    ] },
    { start: [238, -53, .12], curves: [
      [257, -58, 279, -58, 299, -63, .40, draw, sweep],
      [306, -65, 310, -67, 309, -64, .18, touch],
      [301, -49, 276, -13, 283, -3, .85, corner, carry],
      [291, 10, 311, -9, 320, -26, .30, sweep],
      [329, -40, 335, -58, 340, -64, .26, touch],
      [345, -68, 311, -9, 320, -2, .86, corner, carry],
      [332, 8, 357, -18, 369, -52, .20, carry, sweep],
      [372, -66, 379, -68, 379, -60, .43, corner],
      [373, -40, 390, -50, 399, -54, .45, corner, draw],
      [404, -57, 403, -53, 399, -47, .53, draw],
      [391, -35, 369, -9, 380, 0, .85, corner, carry],
      [393, 8, 422, -25, 435, -55, .21, carry, sweep],
      [442, -69, 439, -67, 432, -53, .38, corner],
      [427, -44, 425, -42, 424, -40, .75, draw],
      [415, -23, 407, -8, 404, -2, .9, corner],
      [402, 2, 402, 3, 405, 0, .56, corner],
      [423, -22, 442, -56, 456, -61, .22, carry, sweep],
      [475, -66, 465, -45, 452, -25, .76, draw],
      [434, 7, 452, 8, 476, -19, .20, carry],
      [490, -32, 509, -42, 509, -54, .38, corner, carry],
      [508, -67, 489, -62, 475, -47, .59, draw],
      [457, -26, 462, -7, 478, -1, .93, corner, carry],
      [495, 8, 525, -6, 548, -26, .43, sweep],
      [559, -37, 572, -47, 584, -40, .09, touch],
    ] },
  ];

  const clamp = (value, low = 0, high = 1) => Math.max(low, Math.min(high, value));
  const lerp = (from, to, t) => from + (to - from) * t;
  const smooth = t => t * t * (3 - 2 * t);
  const phase = (time, from, to) => clamp((time - from) / (to - from));
  const inkSettleTime = .62;

  function cubic(from, first, second, to, t) {
    const inverse = 1 - t;
    return inverse ** 3 * from + 3 * inverse ** 2 * t * first + 3 * inverse * t ** 2 * second + t ** 3 * to;
  }

  function interpolateMotion(from, to, fromRate, toRate, duration, progress) {
    const handle = duration / 3;
    return cubic(from, from + fromRate * handle, to - toRate * handle, to, progress);
  }

  function sampleStroke({ start, curves }) {
    let [startX, startY, startPressure] = start;
    let startSpeed = touch;
    let distance = 0;
    const points = [{ x: startX, y: startY, pressure: startPressure, speed: startSpeed, distance, roll: 0 }];
    for (const [x1, y1, x2, y2, x, y, pressure, endSpeed, peakSpeed] of curves) {
      const length = Math.hypot(x1 - startX, y1 - startY) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(x - x2, y - y2);
      const steps = Math.max(6, Math.ceil(length / 2));
      const middle = (startSpeed + endSpeed) / 2;
      const push = peakSpeed === undefined ? 0 : peakSpeed - middle;
      for (let step = 1; step <= steps; step++) {
        const t = step / steps;
        const nextX = cubic(startX, x1, x2, x, t);
        const nextY = cubic(startY, y1, y2, y, t);
        const previous = points.at(-1);
        distance += Math.hypot(nextX - previous.x, nextY - previous.y);
        const speed = lerp(startSpeed, endSpeed, smooth(t)) + push * (4 * t * (1 - t)) ** 1.3;
        points.push({ x: nextX, y: nextY, pressure: lerp(startPressure, pressure, smooth(t)), speed, distance });
      }
      [startX, startY, startPressure, startSpeed] = [x, y, pressure, endSpeed];
    }
    let elapsed = 0;
    points[0].elapsed = elapsed;
    for (let index = 1; index < points.length; index++) {
      const point = points[index];
      const previous = points[index - 1];
      const before = points[Math.max(0, index - 3)];
      const after = points[Math.min(points.length - 1, index + 3)];
      const inX = point.x - before.x;
      const inY = point.y - before.y;
      const outX = after.x - point.x;
      const outY = after.y - point.y;
      const turn = Math.abs(Math.atan2(inX * outY - inY * outX, inX * outX + inY * outY));
      const pressure = (previous.pressure + point.pressure) / 2;
      const speed = (point.speed + previous.speed) / 2 * (1 - .18 * pressure) / (1 + turn * .47);
      const interval = (point.distance - previous.distance) / speed;
      elapsed += interval;
      point.elapsed = elapsed / writingRate;
      // The grip follows the pull of the stroke with a little lag through reversals.
      const length = Math.hypot(after.x - before.x, after.y - before.y) || 1;
      const roll = (-.10 * (inX + outX) + .042 * (inY + outY)) / length * Math.min(1, speed / carry);
      point.roll = lerp(previous.roll, roll, 1 - Math.exp(-interval / .092));
    }
    for (let index = 0; index < points.length; index++) {
      const from = points[Math.max(0, index - 1)];
      const to = points[Math.min(points.length - 1, index + 1)];
      const interval = to.elapsed - from.elapsed;
      points[index].vx = (to.x - from.x) / interval;
      points[index].vy = (to.y - from.y) / interval;
    }
    return { points, duration: points.at(-1).elapsed };
  }

  function nibWidth(pressure) {
    return .69 + pressure ** 1.64 * 9.15;
  }

  function inkOutline(points, elapsed = Infinity) {
    const left = [];
    const right = [];
    for (let index = 0; index < points.length; index++) {
      const point = points[index];
      const from = points[Math.max(index - 1, 0)];
      const to = points[Math.min(index + 1, points.length - 1)];
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const length = Math.hypot(dx, dy) || 1;
      const dry = smooth(clamp((elapsed - point.elapsed) / inkSettleTime));
      const width = nibWidth(point.pressure) * lerp(.78, 1, dry);
      const offsetX = -dy / length * width / 2;
      const offsetY = dx / length * width / 2;
      left.push([point.x + offsetX, point.y + offsetY]);
      right.push([point.x - offsetX, point.y - offsetY]);
    }
    const outline = new Path2D();
    outline.moveTo(...left[0]);
    for (let index = 1; index < left.length; index++) outline.lineTo(...left[index]);
    for (let index = right.length - 1; index >= 0; index--) outline.lineTo(...right[index]);
    outline.closePath();
    return outline;
  }

  const propAssemblyTime = archiveMode ? 0 : .59;
  const leadIn = Math.max(0, propAssemblyTime - .16);
  const timings = {
    liftStart: .19 + leadIn, nibClears: .58 + leadIn, liftEnd: .97 + leadIn,
    abovePage: 1.62 + leadIn, writingStart: 1.88 + leadIn,
  };
  let nextStart = timings.writingStart;
  const strokes = lettering.map((stroke, index) => {
    const { points, duration } = sampleStroke(stroke);
    const start = nextStart;
    const end = start + duration;
    const next = lettering[index + 1];
    if (next) {
      const last = points.at(-1);
      const transferTime = .25 + Math.hypot(next.start[0] - last.x, next.start[1] - last.y) / 360;
      nextStart = end + transferTime / writingRate;
    }
    return { points, start, end, outline: inkOutline(points) };
  });
  const lastStroke = strokes.at(-1);
  const returnStart = lastStroke.end + .28;
  const returnEnd = returnStart + 1.36;
  const duration = returnEnd + .65;
  const statusStart = 1.12;
  const letterStart = 1.56;
  const waveTextStart = 2.61;
  const waveReady = 3.50;
  const moonStart = lastStroke.end + .26;
  const moonRevealTime = .91;
  const moonReady = moonStart + moonRevealTime;
  const sheenStart = moonReady + .10;
  const sheenEnd = sheenStart + .78;
  const inkEnd = '#c5b0f6';
  const shadowDirection = { x: .84, y: .54 };
  const drips = [
    { stroke: strokes[1], x: 208, y: .5, length: 15, width: 1.70, bend: -.55 },
    { stroke: strokes[2], x: 448, y: 0, length: 12.5, width: 1.45, bend: .42 },
  ].map(({ stroke, x, y, ...shape }) => {
    const distance = point => Math.hypot(point.x - x, point.y - y);
    const contact = stroke.points.reduce((nearest, point) => distance(point) < distance(nearest) ? point : nearest);
    return { ...shape, x: contact.x, y: contact.y, start: stroke.start + contact.elapsed + .095 };
  });

  function depositedPoints(stroke, elapsed) {
    if (elapsed <= 0) return stroke.points.slice(0, 1);
    const index = stroke.points.findIndex(point => point.elapsed >= elapsed);
    if (index === -1) return stroke.points;
    const previous = stroke.points[index - 1];
    const end = stroke.points[index];
    const interval = end.elapsed - previous.elapsed;
    const fraction = (elapsed - previous.elapsed) / interval;
    const point = {
      x: interpolateMotion(previous.x, end.x, previous.vx, end.vx, interval, fraction),
      y: interpolateMotion(previous.y, end.y, previous.vy, end.vy, interval, fraction),
      pressure: lerp(previous.pressure, end.pressure, fraction),
      roll: lerp(previous.roll, end.roll, fraction),
      elapsed,
    };
    return [...stroke.points.slice(0, index), point];
  }

  function currentInk(time) {
    const paths = [];
    const wet = [];
    let active = null;
    for (const stroke of strokes) {
      if (time < stroke.start) break;
      if (time >= stroke.end + inkSettleTime) {
        paths.push(stroke.outline);
        continue;
      }

      const elapsed = time - stroke.start;
      const points = depositedPoints(stroke, elapsed);
      const point = points.at(-1);
      if (points.length > 1) {
        const outline = inkOutline(points, elapsed);
        paths.push(outline);
        wet.push({ points, outline, elapsed });
      }
      if (time < stroke.end) active = { point, contact: smooth(clamp(elapsed / .056)) };
    }
    return { paths, wet, active };
  }

  function stageSize(width, height) {
    const portrait = width / height < .88;
    const scene = portrait
      ? { width: 685, height: 625, top: 0, inkX: 183, inkY: 445, wordX: 61, wordY: 210, propScale: 1.26 }
      : { width: 876, height: 570, top: -81, inkX: 153, inkY: 366, wordX: 156, wordY: 226, propScale: 1.12 };
    const scale = Math.min(width * (portrait ? .95 : .92) / scene.width, height * .88 / scene.height, 1.38);
    const stage = { ...scene, portrait, scale, x: (width - scene.width * scale) / 2, y: (height - scene.height * scale) / 2 - scene.top * scale };
    stage.motion = quillTracks(stage);
    return stage;
  }

  function motionKey(time, x, y, angle, vx, vy, extra = {}) {
    return { time, x, y, angle, vx, vy, ...extra };
  }

  function trackPose(keys, time) {
    const index = keys.findIndex(key => time < key.time);
    if (index <= 0) return index === 0 ? keys[0] : keys.at(-1);
    const from = keys[index - 1];
    const to = keys[index];
    const interval = to.time - from.time;
    const progress = (time - from.time) / interval;
    const x = interpolateMotion(from.x, to.x, from.vx, to.vx, interval, progress);
    const y = interpolateMotion(from.y, to.y, from.vy, to.vy, interval, progress);
    const angle = interpolateMotion(from.angle, to.angle, from.turn ?? 0, to.turn ?? 0, interval, progress);
    const height = from.lift !== undefined || to.lift !== undefined
      ? lerp(from.lift ?? 0, to.lift ?? 0, smooth(progress)) : undefined;
    const pressure = lerp(from.pressure ?? 0, to.pressure ?? 0, smooth(progress));
    return { x, y: y + (height ?? 0), lift: height, angle, pressure };
  }

  function quillTracks(stage) {
    const { inkX, inkY, wordX, wordY, propScale } = stage;
    const seatedX = inkX - 2 * propScale;
    const seatedY = inkY + 35 * propScale;
    const idle = -.62;
    const writing = stage.portrait ? -.27 : .16;
    function pageEdge(stroke, atStart) {
      const from = atStart ? stroke.points[0] : stroke.points.at(-2);
      const to = atStart ? stroke.points[1] : stroke.points.at(-1);
      const point = atStart ? from : to;
      const time = atStart ? stroke.start : stroke.end;
      const pressure = atStart ? 0 : point.pressure;
      const pressureChange = atStart ? 0 : (to.pressure - from.pressure) * .058;
      const turn = (to.roll - from.roll + pressureChange) / (to.elapsed - from.elapsed);
      return motionKey(time, wordX + point.x, wordY + point.y,
        writing + point.roll + pressure * .058, point.vx, point.vy, { lift: 0, pressure, turn });
    }
    const touchDown = stroke => pageEdge(stroke, true);
    const liftOff = stroke => pageEdge(stroke, false);
    const first = touchDown(strokes[0]);
    const last = liftOff(lastStroke);
    const hoverX = inkX - 31 * propScale;
    const hoverY = inkY - 92 * propScale;
    const nearPageX = first.x - 10;
    const nearPageY = first.y - 18;

    // A shared tangent carries speed through each keyframe, including contact with the page.
    const entrance = [
      motionKey(timings.liftStart, seatedX, seatedY, idle, 0, 0),
      motionKey(timings.nibClears, inkX - 25 * propScale, inkY - 9 * propScale, idle + .04,
        -58 * propScale, -160 * propScale, { turn: .34 }),
      motionKey(timings.liftEnd, hoverX, hoverY, -.20,
        (nearPageX - hoverX) * 1.4, Math.min(-85, (nearPageY - hoverY) * 1.5), { turn: stage.portrait ? -.07 : .48 }),
      motionKey(timings.abovePage, nearPageX, nearPageY, writing - .045,
        stage.portrait ? -46 : first.vx + 60, first.vy + 28, { lift: 18, turn: .23 }),
      first,
    ];
    const transfers = strokes.slice(0, -1).map((stroke, index) => {
      const from = liftOff(stroke);
      const to = touchDown(strokes[index + 1]);
      const interval = to.time - from.time;
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const height = Math.min(29, 13 + Math.hypot(dx, dy) * .095, dy < 0 ? 2 - dy * .23 : 29);
      const verticalTravel = dy < 0 ? .23 : .48;
      return [from, motionKey(from.time + interval * .47, from.x + dx * .48,
        from.y + dy * verticalTravel - height, writing - .095, dx / interval * 1.35, dy / interval * 1.35,
        { lift: height }), to];
    });
    const departure = [
      last,
      motionKey(returnStart, last.x + 12, last.y - 24, writing - .14, -168, -107,
        { lift: 24, turn: -.40 }),
      motionKey(returnEnd, inkX - 42 * propScale, inkY - 41 * propScale, idle + .10,
        77 * propScale, 145 * propScale, { turn: -.17 }),
      motionKey(duration, seatedX, seatedY, idle, 0, 0),
    ];
    return { writing, entrance, transfers, departure };
  }

  function quillPosition(time, stage, active) {
    const { entrance, transfers, departure, writing } = stage.motion;
    if (time < timings.writingStart) return trackPose(entrance, time);
    if (active) {
      const { point, contact } = active;
      const pressure = point.pressure * contact;
      return { x: stage.wordX + point.x, y: stage.wordY + point.y,
        lift: 0, pressure, angle: writing + point.roll + pressure * .058 };
    }
    if (time >= lastStroke.end) return trackPose(departure, time);
    const nextIndex = strokes.findIndex(stroke => stroke.start > time);
    return trackPose(transfers[nextIndex - 1], time);
  }

  function pool(x, y, width, height, color, angle = 0) {
    context.save();
    context.translate(x, y);
    context.rotate(angle);
    context.scale(width, height);
    const gradient = context.createRadialGradient(0, 0, 0, 0, 0, 1);
    gradient.addColorStop(0, color);
    gradient.addColorStop(.42, color);
    gradient.addColorStop(1, 'transparent');
    context.fillStyle = gradient;
    context.fillRect(-1, -1, 2, 2);
    context.restore();
  }

  const moon = { x: 298, y: -63, radius: 142, innerRadius: 137, offset: 52, opening: -.58 };

  function crescentGeometry({ x, y, radius, innerRadius, offset, opening }) {
    const insetX = x + Math.cos(opening) * offset;
    const insetY = y + Math.sin(opening) * offset;
    const intersection = Math.acos((radius ** 2 + offset ** 2 - innerRadius ** 2) / (2 * radius * offset));
    const start = opening + intersection;
    const end = opening - intersection + Math.PI * 2;
    const innerAngle = angle => Math.atan2(y + Math.sin(angle) * radius - insetY, x + Math.cos(angle) * radius - insetX);
    const innerStart = innerAngle(end);
    const innerEndAngle = innerAngle(start);
    const innerEnd = innerEndAngle > innerStart ? innerEndAngle - Math.PI * 2 : innerEndAngle;
    const path = new Path2D();
    path.arc(x, y, radius, start, end);
    path.arc(insetX, insetY, innerRadius, innerStart, innerEnd, true);
    path.closePath();
    return {
      path,
      outer: { x, y, radius, start, end },
      inner: { x: insetX, y: insetY, radius: innerRadius, start: innerStart, end: innerEnd },
    };
  }

  function arcBand({ x, y, radius, start, end }, far, near = () => 0, from = 0, to = 1) {
    const band = new Path2D();
    const pointOn = (t, depth) => {
      const angle = lerp(start, end, t);
      const taper = Math.sin(Math.PI * t) ** .72;
      const edge = radius + depth(t) * taper;
      return [x + Math.cos(angle) * edge, y + Math.sin(angle) * edge];
    };
    band.moveTo(...pointOn(from, near));
    for (let index = 1; index <= 64; index++) {
      band.lineTo(...pointOn(lerp(from, to, index / 64), near));
    }
    for (let index = 64; index >= 0; index--) {
      band.lineTo(...pointOn(lerp(from, to, index / 64), far));
    }
    band.closePath();
    return band;
  }

  const crescent = crescentGeometry(moon);
  const outerDepth = t => -lerp(23, 27, t);
  const outerGlass = arcBand(crescent.outer, outerDepth);
  const upperFacet = arcBand(crescent.outer, outerDepth, t => outerDepth(t) * .31, .44, .94);
  const lowerFacet = arcBand(crescent.outer, outerDepth, t => outerDepth(t) * .52, .07, .44);
  const innerGlass = arcBand(crescent.inner, t => lerp(7.4, 5.2, t));
  const facetEdge = arcBand(crescent.outer, outerDepth, t => outerDepth(t) * .87, .19, .91);
  const outerEdge = arcBand(crescent.outer, t => -lerp(1.10, 1.92, t));
  const innerEdge = arcBand(crescent.inner, t => lerp(1.15, .86, t));
  const reflection = arcBand(crescent.outer, () => -6.3, () => -5.13, .55, .85);
  const moonGlass = new Path2D(outerGlass);
  moonGlass.addPath(innerGlass);

  function paintSheen(path, time, strength) {
    if (time <= sheenStart || time >= sheenEnd) return;
    const progress = phase(time, sheenStart, sheenEnd);
    const center = lerp(119, 448, smooth(progress));
    const sheen = context.createLinearGradient(center - 157, -105, center + 133, 37);
    sheen.addColorStop(0, '#e0c9ff1f');
    sheen.addColorStop(.28, '#e0c9ff33');
    sheen.addColorStop(.48, '#f3e3ffae');
    sheen.addColorStop(.54, '#fff5fff3');
    sheen.addColorStop(.71, '#e7d0ff47');
    sheen.addColorStop(1, '#e0c9ff1f');
    context.save();
    context.globalAlpha *= strength * Math.sin(Math.PI * progress) ** 1.75;
    context.fillStyle = sheen;
    context.fill(path);
    context.restore();
  }

  const glintAnchor = strokes[2].points.reduce((closest, point) => (
    Math.hypot(point.x - 277, point.y + 59) < Math.hypot(closest.x - 277, closest.y + 59) ? point : closest
  ));
  const glintShape = new Path2D('M 0 -6.1 Q .64 -.71 5.3 0 Q .73 .59 0 6.1 Q -.65 .66 -5.3 0 Q -.72 -.57 0 -6.1 Z');

  function paintLetterGlint(stage, time) {
    const progress = phase(time, sheenStart + .16, sheenEnd - .16);
    if (!progress || progress === 1) return;
    const light = Math.sin(Math.PI * progress) ** 2;
    const { x, y } = glintAnchor;
    const size = (.71 + .29 * light) * (stage.portrait ? 1.22 : 1);
    pool(x, y, 17 * size, 12 * size, `rgba(206, 175, 255, ${.32 * light})`);
    context.save();
    context.translate(x, y);
    context.rotate(-.24);
    context.scale(size, size);
    context.globalAlpha = light;
    context.shadowColor = '#d8b2ffd1';
    context.shadowBlur = 5.2 * stage.scale * pixelRatio;
    context.fillStyle = '#fff6ff';
    context.fill(glintShape);
    context.restore();
  }

  function paintMoon(time) {
    if (time <= moonStart) return;
    context.save();
    const glassOpacity = .86 * smooth(phase(time, moonStart + .13, moonReady));
    context.globalAlpha = glassOpacity;
    const { x, y } = moon;
    context.clip(crescent.path);
    const glassTint = context.createLinearGradient(x - 103, y - 108, x + 63, y + 120);
    glassTint.addColorStop(0, '#5d4879');
    glassTint.addColorStop(.48, '#352746');
    glassTint.addColorStop(1, '#21182d');
    context.fillStyle = glassTint;
    context.fill(outerGlass);
    context.fill(innerGlass);

    const facetTint = context.createLinearGradient(x - 130, y - 94, x + 20, y + 107);
    facetTint.addColorStop(0, '#876ab7');
    facetTint.addColorStop(.47, '#51396f');
    facetTint.addColorStop(1, '#2c2141');
    context.fillStyle = facetTint;
    context.fill(upperFacet);
    context.fillStyle = '#1d142c88';
    context.fill(lowerFacet);
    context.fillStyle = '#a184cd4a';
    context.fill(facetEdge);

    const edgeLight = context.createLinearGradient(x - 112, y - 86, x + 86, y + 111);
    edgeLight.addColorStop(0, '#c1a5fb');
    edgeLight.addColorStop(.52, '#8269af');
    edgeLight.addColorStop(1, '#594575');
    context.globalAlpha = .86 * smooth(phase(time, moonStart, moonReady - .14));
    context.fillStyle = edgeLight;
    context.fill(outerEdge);
    context.fill(innerEdge);
    context.globalAlpha = glassOpacity;
    context.fillStyle = '#dcc2ff54';
    context.fill(reflection);
    paintSheen(moonGlass, time, .44);
    context.restore();
  }

  function variation(index, factor) {
    const value = Math.sin(index * 37.61 + factor * 91.37) * 43758.5453;
    return value - Math.floor(value);
  }

  const moonMotes = Array.from({ length: 14 }, (_, index) => {
    const along = .17 + .77 * (index + variation(index, 9)) / 14;
    const angle = lerp(crescent.outer.start, crescent.outer.end, along);
    const radius = moon.radius + 3 + variation(index, 12) * 14;
    return {
      x: moon.x + Math.cos(angle) * radius,
      y: moon.y + Math.sin(angle) * radius,
      start: moonStart + .06 + (1 - along) * .52 + variation(index, 14) * .15,
      life: .59 + variation(index, 15) * .40,
      size: .51 + variation(index, 16) * 1.00,
      dx: Math.cos(angle) * (6 + variation(index, 17) * 17),
      rise: 16 + variation(index, 18) * 25,
      brightness: .34 + variation(index, 19) * .33,
    };
  });

  function paintMoonMotes(time) {
    if (time <= moonStart || time >= sheenEnd) return;
    context.save();
    context.fillStyle = '#e3caff';
    for (const mote of moonMotes) {
      const progress = phase(time, mote.start, mote.start + mote.life);
      if (progress <= 0 || progress >= 1) continue;
      const float = 1 - (1 - progress) ** 1.35;
      const radius = mote.size * (1 - progress * .52);
      context.globalAlpha = Math.sin(Math.PI * progress) ** 1.45 * mote.brightness;
      context.beginPath();
      context.ellipse(mote.x + mote.dx * float, mote.y - mote.rise * float, radius * .80, radius, -.31, 0, Math.PI * 2);
      context.fill();
    }
    context.restore();
  }

  const particles = Array.from({ length: 42 }, (_, index) => ({
    x: variation(index, 1),
    offset: variation(index, 2),
    period: 7.4 + variation(index, 3) * 6.1,
    size: .40 + variation(index, 4) ** 2 * 1.22,
    drift: 9 + variation(index, 5) * 14,
    brightness: .18 + variation(index, 6) * .30,
  }));

  function paintParticles({ portrait }, time) {
    const fadeIn = smooth(phase(time, .1, 2.1));
    if (!fadeIn) return;
    const settle = phase(time, duration - .9, duration);
    const clock = time - .45 * settle * settle;
    const count = portrait ? 28 : particles.length;
    context.save();
    context.fillStyle = inkEnd;
    for (let index = 0; index < count; index++) {
      const dot = particles[index];
      const progress = (dot.offset + clock / dot.period) % 1;
      const light = Math.sin(Math.PI * progress) ** 1.5 * fadeIn * dot.brightness;
      const depth = 3 + dot.size * 4.3;
      const x = dot.x * viewWidth + Math.sin(progress * 5 + index) * dot.drift + backdrop.x * depth;
      const y = viewHeight * (1.03 - progress * 1.03) + backdrop.y * depth * .65;
      const radius = dot.size * (1 - progress * .48);
      context.globalAlpha = light;
      context.beginPath();
      context.ellipse(x, y, radius * .86, radius, -.26, 0, Math.PI * 2);
      context.fill();
    }
    context.restore();
  }

  function statusTargets(pixels, width, height) {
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

  function sampleStatusText(mask, sketch, text, font, lineHeight) {
    const density = 2;
    sketch.font = font;
    mask.width = Math.ceil((sketch.measureText(text).width + 8) * density);
    mask.height = Math.ceil((lineHeight + 8) * density);
    sketch.scale(density, density);
    sketch.font = font;
    sketch.textAlign = 'center';
    sketch.textBaseline = 'middle';
    const centerX = mask.width / 2;
    const centerY = mask.height / 2;
    sketch.fillText(text, centerX / density, centerY / density);
    const { data } = sketch.getImageData(0, 0, mask.width, mask.height);
    return statusTargets(data, mask.width, mask.height).map(([x, y]) => ({
      x: (x - centerX) / density,
      y: (y - centerY) / density,
      fraction: x / mask.width,
    }));
  }

  function waveStatus(points) {
    return points.map((point, index) => ({
      ...point,
      start: statusStart + point.fraction * .44 + variation(index, 20) * .38,
      span: .88 + variation(index, 21) * .43,
      drift: (variation(index, 22) - .5) * 64,
      lift: 8 + variation(index, 23) * 25,
      curve: (variation(index, 24) - .5) * 12,
      radius: .36 + variation(index, 25) * .53,
      brightness: .47 + variation(index, 26) * .43,
    }));
  }

  function statusLetters(mask, sketch, label, font, lineHeight) {
    const letters = [];
    sketch.font = font;
    const fullWidth = sketch.measureText(label).width;
    let prefix = '';
    let next = letterStart;
    for (const letter of label) {
      prefix += letter;
      if (letter === ' ') {
        next += .12;
        continue;
      }
      const width = sketch.measureText(letter).width;
      const x = sketch.measureText(prefix).width - (fullWidth + width) / 2;
      const span = .98 + Math.min(.15, width * .011);
      const dots = sampleStatusText(mask, sketch, letter, font, lineHeight);
      letters.push({ letter, x, start: next, end: next + span, dots });
      next += .325 + Math.min(.075, width * .006);
    }

    const count = letters.reduce((total, glyph) => total + glyph.dots.length, 0);
    const spread = Math.min(fullWidth + 62, Math.max(fullWidth, viewWidth - 64));
    let index = 0;
    for (const glyph of letters) {
      glyph.dots = glyph.dots.map(point => {
        const seed = index++;
        const swayX = 6 + variation(seed, 30) * 9;
        const swayY = 3.2 + variation(seed, 31) * 6.5;
        const side = viewWidth / 2 - swayX - 3;
        const across = (seed + .5) / count;
        const cloudHeight = 25 + Math.sin(Math.PI * across) ** .82 * 31;
        const drift = {
          x: clamp((across - .5) * spread + (variation(seed, 32) - .5) * 39, -side, side),
          y: (variation(seed, 33) - .5) * cloudHeight + 7,
          swayX,
          swayY,
          phaseX: variation(seed, 34) * Math.PI * 2,
          phaseY: variation(seed, 35) * Math.PI * 2,
          rateX: .50 + variation(seed, 36) * 1.02,
          rateY: .51 + variation(seed, 37) * .94,
          rise: .27 + variation(seed, 38) * .88,
        };
        const capture = glyph.start + variation(seed, 39) * .16;
        const arrival = glyph.end - (.035 + variation(seed, 40) * .095);
        return {
          x: glyph.x + point.x,
          y: point.y,
          drift,
          capture,
          span: arrival - capture,
          source: statusFlight(drift, capture, true),
          fadeStart: variation(seed, 43) * .09,
          fadeEnd: .88 + variation(seed, 44) * .41,
          bowX: (variation(seed, 45) - .5) * 12,
          bowY: (variation(seed, 46) - .5) * 8,
          radius: .39 + variation(seed, 41) * .50,
          brightness: .42 + variation(seed, 42) * .43,
        };
      });
    }
    return letters;
  }

  function statusFlight(dot, time, withVelocity = false) {
    const horizontal = dot.phaseX + dot.rateX * time;
    const vertical = dot.phaseY + dot.rateY * time;
    const flight = {
      x: dot.x + Math.sin(horizontal) * dot.swayX,
      y: dot.y + Math.sin(vertical) * dot.swayY - dot.rise * time,
    };
    if (withVelocity) {
      flight.vx = Math.cos(horizontal) * dot.swayX * dot.rateX;
      flight.vy = Math.cos(vertical) * dot.swayY * dot.rateY - dot.rise;
    }
    return flight;
  }

  function prepareStatus() {
    const mask = document.createElement('canvas');
    const sketch = mask.getContext('2d', { willReadFrequently: true });
    if (!sketch) return null;
    const label = statusLabel.textContent.trim();
    const bounds = statusLabel.getBoundingClientRect();
    const viewport = canvas.getBoundingClientRect();
    const style = getComputedStyle(statusLabel);
    const font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const color = style.getPropertyValue('--status-ink').trim();
    const layout = { label, font, color, x: bounds.left - viewport.left + bounds.width / 2, y: bounds.top - viewport.top + bounds.height / 2 };
    if (archiveMode) {
      layout.wave = waveStatus(sampleStatusText(mask, sketch, label, font, bounds.height));
    } else {
      layout.letters = statusLetters(mask, sketch, label, font, bounds.height);
    }
    return layout;
  }

  function paintStatusDot(dot, x, progress, alpha) {
    const scatter = 1 - smooth(progress);
    const arc = Math.sin(Math.PI * progress);
    context.globalAlpha = dot.brightness * alpha;
    context.beginPath();
    context.arc(x + dot.x + dot.drift * scatter + dot.curve * arc,
      dot.y + dot.lift * scatter - 2.3 * arc, dot.radius * lerp(.84, 1, progress), 0, Math.PI * 2);
    context.fill();
  }

  function paintStatusWave({ label, color, wave }, time) {
    const solid = smooth(phase(time, waveTextStart, waveReady));
    if (solid < 1) {
      context.fillStyle = '#d8bdff';
      for (const dot of wave) {
        const age = time - dot.start;
        if (age <= 0) continue;
        const progress = clamp(age / dot.span);
        const appear = smooth(clamp(age / .22));
        paintStatusDot(dot, 0, progress, appear * (1 - solid));
      }
    }
    if (solid > 0) {
      context.globalAlpha = solid;
      context.fillStyle = color;
      context.fillText(label, 0, 0);
    }
  }

  function paintStatusLetters({ letters, color }, time) {
    context.fillStyle = '#d8bdff';
    for (const glyph of letters) {
      if (time >= glyph.end) continue;
      const solid = smooth(phase(phase(time, glyph.start, glyph.end), .55, 1));
      for (const dot of glyph.dots) {
        const visible = smooth(phase(time, dot.fadeStart, dot.fadeEnd));
        if (!visible) continue;
        const age = time - dot.capture;
        const t = clamp(age / dot.span);
        const { source } = dot;
        const bow = 16 * (t * (1 - t)) ** 2;
        // The pull begins with the particle's current flight velocity.
        const point = age < 0 ? statusFlight(dot.drift, time) : {
          x: interpolateMotion(source.x, dot.x, source.vx, 0, dot.span, t) + dot.bowX * bow,
          y: interpolateMotion(source.y, dot.y, source.vy, 0, dot.span, t) + dot.bowY * bow,
        };
        context.globalAlpha = dot.brightness * visible * lerp(.79, 1, smooth(t)) * (1 - solid);
        context.beginPath();
        context.arc(point.x, point.y, dot.radius * lerp(.87, 1, t), 0, Math.PI * 2);
        context.fill();
      }
    }
    context.fillStyle = color;
    for (const glyph of letters) {
      if (time <= glyph.start) break;
      const solid = smooth(phase(phase(time, glyph.start, glyph.end), .55, 1));
      if (solid <= 0) continue;
      context.globalAlpha = solid;
      context.fillText(glyph.letter, glyph.x, 0);
    }
  }

  function paintStatus(time) {
    if (!statusLayout || (statusLayout.wave && time <= statusStart)) return;
    context.save();
    context.translate(statusLayout.x, statusLayout.y);
    context.font = statusLayout.font;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    if (statusLayout.wave) paintStatusWave(statusLayout, time);
    else paintStatusLetters(statusLayout, time);
    context.restore();
  }

  function paintArchiveAtmosphere({ width, wordY }) {
    const middleX = width * .50;
    const middleY = wordY - 49;
    pool(middleX, middleY, 347, 190, '#8b5cf611');
    pool(middleX - 156, middleY - 98, 325, 218, '#ceb4f80a');
    const ring = context.createLinearGradient(0, middleY - 178, 0, middleY + 178);
    ring.addColorStop(0, '#b395fa15');
    ring.addColorStop(.52, '#b395fa04');
    ring.addColorStop(1, '#b395fa16');
    context.strokeStyle = ring;
    context.lineWidth = 1;
    context.beginPath();
    context.arc(middleX, middleY, 175, 0, Math.PI * 2);
    context.stroke();
  }

  function paintAtmosphere(stage, pen, time) {
    if (archiveMode) {
      paintArchiveAtmosphere(stage);
      return;
    }

    const middleX = stage.width * .50;
    const middleY = stage.wordY - 49;
    const dx = backdrop.x * 27;
    const dy = backdrop.y * 20;
    const writing = smooth(phase(time, timings.liftStart, timings.writingStart))
      * (1 - smooth(phase(time, lastStroke.end - .45, returnStart)));
    const lunar = smooth(phase(time, moonStart, moonReady));
    const glint = Math.sin(Math.PI * phase(time, sheenStart, sheenEnd)) ** 2;

    pool(middleX - stage.width * .17 + dx * .63, middleY - 105 + dy * .68,
      stage.width * .57, stage.height * .39, '#5039652b', -.33);
    pool(middleX + stage.width * .16 - dx * .38, middleY + 79 + dy * .47,
      stage.width * .53, stage.height * .37, '#38254c2d', -.23);

    const nibY = pen.y - (pen.lift ?? 0);
    const focusX = lerp(middleX - 42, pen.x, .28 * writing) + dx;
    const focusY = lerp(middleY - 13, nibY, .20 * writing) + dy;
    const focus = .052 + .067 * writing;
    pool(focusX, focusY, stage.width * .40, stage.height * .29, `rgba(161, 122, 200, ${focus})`, -.30);
    if (lunar > 0) {
      pool(middleX + dx * .52, middleY - 18 + dy * .52, stage.width * .36, stage.height * .31,
        `rgba(147, 107, 193, ${.053 * lunar + .019 * glint})`, -.28);
    }
  }

  function addBackdropGrain(scene) {
    const tile = document.createElement('canvas');
    tile.width = tile.height = 144;
    const texture = tile.getContext('2d');
    if (!texture) return;
    const pixels = texture.createImageData(tile.width, tile.height);
    let seed = 284131;
    for (let index = 0; index < pixels.data.length; index += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const pale = seed >>> 31;
      pixels.data[index] = pale * 201;
      pixels.data[index + 1] = pale * 182;
      pixels.data[index + 2] = pale * 221;
      pixels.data[index + 3] = (seed >>> 24) & 31;
    }
    texture.putImageData(pixels, 0, 0);
    scene.style.setProperty('--surface-grain', `url("${tile.toDataURL()}")`);
  }

  function paintSurface({ inkX, inkY, propScale, scale }) {
    const base = 67;
    const floor = inkY + base * propScale;
    pool(inkX - 35, floor - 12, 184, 52, '#72529518');
    pool(inkX + 3 * propScale, floor + 1, 34 * propScale, 3.8 * propScale, '#050407b8');

    context.save();
    context.translate(inkX, inkY);
    context.scale(propScale, propScale);
    // Glass higher above the desk casts farther along the same light direction.
    const x = shadowDirection.x * .84;
    const y = shadowDirection.y * .64;
    context.filter = `blur(${3.8 * scale * pixelRatio}px)`;
    context.transform(.97, .025, -x, -y, base * x, base * (1 + y));
    const shade = context.createLinearGradient(0, base, 0, 0);
    shade.addColorStop(0, '#030207a0');
    shade.addColorStop(.51, '#05030b69');
    shade.addColorStop(1, '#0a061410');
    context.fillStyle = shade;
    context.fill(glass);
    context.restore();
  }

  function addDrips(path, time) {
    for (const drip of drips) {
      const age = phase(time, drip.start, drip.start + .90);
      if (!age) continue;
      const flow = Math.sin(age * Math.PI / 2) ** 1.5;
      const length = drip.length * flow;
      const radius = drip.width * (.49 + .51 * flow);
      const bend = drip.bend * flow;
      const drop = new Path2D();
      drop.moveTo(-drip.width, -1.2);
      drop.bezierCurveTo(-.45, length * .27, -.48, length * .60, bend - radius * .85, length * .78);
      drop.bezierCurveTo(bend - radius * 1.42, length * .95, bend - radius * .59, length, bend, length);
      drop.bezierCurveTo(bend + radius * .95, length, bend + radius * 1.2, length * .91, bend + radius * .62, length * .77);
      drop.bezierCurveTo(.48, length * .61, .42, length * .26, drip.width, -1.2);
      drop.closePath();
      path.addPath(drop, { e: drip.x, f: drip.y });
    }
  }

  function paintRaisedInk(path, tint, scale) {
    const deviceScale = scale * pixelRatio;
    context.save();
    context.fillStyle = tint;
    context.shadowColor = '#090512a8';
    context.shadowBlur = 3.25 * deviceScale;
    context.shadowOffsetX = shadowDirection.x * 2.5 * deviceScale;
    context.shadowOffsetY = shadowDirection.y * 2.5 * deviceScale;
    context.fill(path);
    context.restore();

    context.save();
    context.clip(path);
    context.translate(shadowDirection.x * .79, shadowDirection.y * .79);
    context.strokeStyle = '#faf1ff68';
    context.lineWidth = .84;
    context.stroke(path);
    context.restore();
  }

  function paintWord(stage, ink, time) {
    if (!ink.paths.length && !ink.active) return;
    context.save();
    context.translate(stage.wordX, stage.wordY);
    paintMoonMotes(time);
    paintMoon(time);
    const tint = context.createLinearGradient(18, -128, 426, 81);
    tint.addColorStop(0, '#f1eaff');
    tint.addColorStop(.52, '#e5d9fe');
    tint.addColorStop(1, inkEnd);
    const lettering = new Path2D();
    for (const path of ink.paths) lettering.addPath(path);
    addDrips(lettering, time);
    paintRaisedInk(lettering, tint, stage.scale);
    paintSheen(lettering, time, .40);
    paintLetterGlint(stage, time);

    for (const { points, outline, elapsed } of ink.wet) {
      context.save();
      context.clip(outline);
      context.lineCap = 'round';
      for (let index = points.length - 1; index > 0; index--) {
        const to = points[index];
        const age = elapsed - to.elapsed;
        if (age > inkSettleTime) break;
        const from = points[index - 1];
        const wetness = 1 - smooth(clamp(age / inkSettleTime));
        const width = nibWidth(to.pressure);
        context.lineWidth = width * .74;
        context.strokeStyle = `rgba(97, 60, 157, ${.35 * wetness})`;
        context.beginPath();
        context.moveTo(from.x, from.y);
        context.lineTo(to.x, to.y);
        context.stroke();

        context.lineWidth = Math.min(1.05, width * .22);
        context.strokeStyle = `rgba(254, 244, 255, ${.64 * wetness})`;
        context.beginPath();
        const offsetX = shadowDirection.x * width * .14;
        const offsetY = shadowDirection.y * width * .28;
        context.moveTo(from.x - offsetX, from.y - offsetY);
        context.lineTo(to.x - offsetX, to.y - offsetY);
        context.stroke();
      }
      context.restore();
    }
    if (ink.active) {
      const { point, contact } = ink.active;
      const radius = nibWidth(point.pressure) * .37 * contact;
      context.fillStyle = '#c3a5ee';
      context.beginPath();
      context.ellipse(point.x, point.y, radius, radius * .67, -.38, 0, Math.PI * 2);
      context.fill();
    }
    context.restore();
  }

  const glass = new Path2D('M -21 1 H 21 V 13 Q 21 18 27 21 L 43 27 Q 51 31 51 39 V 48 Q 51 53 47 55 L 30 64 Q 25 67 18 67 H -18 Q -25 67 -30 64 L -47 55 Q -51 53 -51 48 V 39 Q -51 31 -43 27 L -27 21 Q -21 18 -21 13 Z');
  const shoulder = new Path2D('M -21 13 C -10 19 10 19 21 13 Q 21 18 27 21 L 43 27 Q 51 31 51 39 L 31 45 Q 27 46 23 46 H -23 Q -27 46 -31 45 L -51 39 Q -51 31 -43 27 L -27 21 Q -21 18 -21 13 Z');
  const face = new Path2D('M -31 45 Q -27 46 -23 46 H 23 Q 27 46 31 45 L 29 62 Q 24 66 18 66 H -18 Q -24 66 -29 62 Z');
  const foot = new Path2D('M -49 50 L -29 59 Q -24 62 -17 62 H 17 Q 24 62 29 59 L 49 50 V 53 L 29 64 Q 24 67 18 67 H -18 Q -24 67 -29 64 L -49 53 Z');
  const bevels = new Path2D('M -50 39 L -31 45 Q -27 46 -23 46 H 23 Q 27 46 31 45 L 50 39 M -31 45 L -29 61 M 31 45 L 29 61');
  const shoulderLight = new Path2D('M -24 21 C -31 25 -40 27 -45 31 M -19 12 C -12 16 -5 17 4 17 M -31 60 Q -25 64 -17 64 H 7');
  const opening = new Path2D();
  opening.ellipse(0, 0, 23, 8, 0, 0, Math.PI * 2);
  const nearLip = new Path2D();
  nearLip.ellipse(0, 0, 23, 8, 0, 0, Math.PI);
  const visibleAboveRim = new Path2D('M -600 -700 H 1300 V 0 H 23 A 23 8 0 0 1 -23 0 H -600 Z');
  const vane = new Path2D('M 12 -54 C 5 -60 1 -71 2 -81 L 9 -76 C 5 -87 8 -99 15 -108 L 18 -103 C 18 -121 31 -139 54 -154 C 48 -142 49 -131 51 -120 C 53 -109 49 -101 45 -96 L 36 -89 L 43 -91 C 40 -84 34 -80 28 -77 L 33 -78 C 28 -67 21 -60 12 -54 Z');
  const vaneLight = new Path2D('M 12 -54 C 18 -83 29 -123 54 -154 C 34 -140 21 -126 18 -103 L 15 -108 C 8 -99 5 -87 9 -76 L 2 -81 C 1 -71 5 -60 12 -54 Z');
  const shaft = new Path2D('M 2 -12 C 6 -38 14 -72 25 -103 Q 35 -132 53 -153 C 33 -126 18 -85 7 -35 L 5 -13 Z');
  const barbs = new Path2D('M 16 -70 Q 20 -75 28 -80 M 20 -86 Q 27 -91 36 -98 M 27 -106 Q 34 -112 44 -120 M 21 -90 Q 16 -95 15 -101 M 32 -120 Q 29 -123 29 -127');
  const nib = new Path2D('M 0 0 Q 0 -5 -2 -10 L 1 -17 Q 3 -20 7 -17 L 8 -14 L 6 -8 Q 2 -4 0 0 Z');
  const nibSlit = new Path2D('M .6 -2.6 L 3.3 -10.3');

  function paintWell(stage, painter = context) {
    painter.save();
    painter.translate(stage.inkX, stage.inkY);
    painter.scale(stage.propScale, stage.propScale);
    const body = painter.createLinearGradient(-48, 26, 46, 64);
    body.addColorStop(0, '#302443');
    body.addColorStop(.43, '#20172e');
    body.addColorStop(1, '#110e1c');
    const edge = painter.createLinearGradient(-48, 3, 51, 53);
    edge.addColorStop(0, '#c1a5fb');
    edge.addColorStop(.52, '#6f579b');
    edge.addColorStop(1, '#3d3056');
    painter.fillStyle = body;
    painter.fill(glass);

    const upper = painter.createLinearGradient(-34, 16, 10, 45);
    upper.addColorStop(0, '#584273');
    upper.addColorStop(.58, '#36264e');
    upper.addColorStop(1, '#21192e');
    painter.fillStyle = upper;
    painter.fill(shoulder);

    const ink = painter.createLinearGradient(0, 46, 0, 66);
    ink.addColorStop(0, '#130f1d');
    ink.addColorStop(.60, '#221736');
    ink.addColorStop(1, '#453167');
    painter.fillStyle = ink;
    painter.fill(face);
    painter.fillStyle = '#8f71bc29';
    painter.fill(foot);

    painter.strokeStyle = edge;
    painter.lineWidth = 1.25;
    painter.stroke(glass);
    painter.lineCap = 'round';
    painter.strokeStyle = '#ad8cf166';
    painter.lineWidth = .9;
    painter.stroke(bevels);
    painter.strokeStyle = '#c9b2f18c';
    painter.lineWidth = 1.1;
    painter.stroke(shoulderLight);
    painter.fillStyle = '#0c0912';
    painter.strokeStyle = edge;
    painter.lineWidth = 1.6;
    painter.fill(opening);
    painter.stroke(opening);
    painter.restore();
  }

  function paintNearLip(stage, painter = context) {
    painter.save();
    painter.translate(stage.inkX, stage.inkY);
    painter.scale(stage.propScale, stage.propScale);
    const rim = painter.createLinearGradient(-23, 0, 23, 0);
    rim.addColorStop(0, '#c4a9f4');
    rim.addColorStop(.45, '#a183cc');
    rim.addColorStop(1, '#695684');
    painter.lineWidth = 1.75;
    painter.strokeStyle = rim;
    painter.stroke(nearLip);
    painter.restore();
  }

  function paintQuill(stage, pen, painter = context) {
    painter.save();
    const y = pen.y - (pen.lift ?? 0);
    // The near lip hides the dipped nib while the rest of the quill stays in front.
    if (y > stage.inkY - 8 && Math.abs(pen.x - stage.inkX) < 32 * stage.propScale) {
      const stageTransform = painter.getTransform();
      painter.translate(stage.inkX, stage.inkY);
      painter.scale(stage.propScale, stage.propScale);
      painter.clip(visibleAboveRim);
      painter.setTransform(stageTransform);
    }
    painter.translate(pen.x, y);
    painter.rotate(pen.angle);
    painter.scale(stage.propScale, stage.propScale);
    painter.transform(1, 0, (pen.pressure ?? 0) * .027, 1, 0, 0);
    const tone = painter.createLinearGradient(12, -145, 41, -58);
    tone.addColorStop(0, '#876ab7');
    tone.addColorStop(.48, '#51396f');
    tone.addColorStop(1, '#2c2141');
    const edge = painter.createLinearGradient(53, -150, 2, -64);
    edge.addColorStop(0, '#e0cbff');
    edge.addColorStop(.54, '#a68bcf');
    edge.addColorStop(1, '#675482');
    painter.fillStyle = tone;
    painter.fill(vane);
    painter.fillStyle = '#c0a1f32a';
    painter.fill(vaneLight);
    painter.strokeStyle = edge;
    painter.lineWidth = 1.15;
    painter.lineCap = 'round';
    painter.lineJoin = 'round';
    painter.stroke(vane);
    painter.strokeStyle = '#decbff55';
    painter.lineWidth = .84;
    painter.stroke(barbs);
    painter.fillStyle = '#b69bdc';
    painter.fill(shaft);
    const metal = painter.createLinearGradient(-2, -16, 8, -8);
    metal.addColorStop(0, '#dac7fc');
    metal.addColorStop(.59, '#bda2e8');
    metal.addColorStop(1, '#856aa9');
    painter.fillStyle = metal;
    painter.fill(nib);
    painter.strokeStyle = '#382748';
    painter.lineWidth = .9;
    painter.stroke(nibSlit);
    painter.restore();
  }

  function paintDip(stage, time) {
    const t = phase(time, timings.nibClears + .03, timings.liftEnd - .12);
    if (t <= 0 || t >= 1) return;
    const x = stage.inkX + (-18 + 4 * t) * stage.propScale;
    const y = stage.inkY + (-17 + 19 * t ** 2) * stage.propScale;
    context.save();
    context.globalAlpha = Math.sin(Math.PI * t) * .82;
    context.fillStyle = '#a78bfa';
    context.beginPath();
    context.ellipse(x, y, 1.7, 3 + 1.6 * t, -.19, 0, Math.PI * 2);
    context.fill();
    context.restore();
  }

  function paintProps(stage, pen, time) {
    paintSurface(stage);
    paintWell(stage);
    paintDip(stage, time);
    paintQuill(stage, pen);
    paintNearLip(stage);
  }

  function samplePropMotes(stage) {
    const mask = document.createElement('canvas');
    mask.width = 164;
    mask.height = 220;
    const sketch = mask.getContext('2d', { willReadFrequently: true });
    if (!sketch) return [];
    const originX = 92;
    const originY = 140;
    const unit = 1 / stage.propScale;
    sketch.setTransform(unit, 0, 0, unit, originX - stage.inkX * unit, originY - stage.inkY * unit);
    paintWell(stage, sketch);
    paintQuill(stage, quillPosition(0, stage), sketch);
    paintNearLip(stage, sketch);

    const { data } = sketch.getImageData(0, 0, mask.width, mask.height);
    return statusTargets(data, mask.width, mask.height).map(([x, y], index) => {
      const pixel = (Math.floor(y) * mask.width + Math.floor(x)) * 4;
      const angle = variation(index, 49) * Math.PI * 2;
      const spread = 14 + 44 * variation(index, 50);
      const light = .62 + .18 * variation(index, 51);
      const tint = [211, 182, 251].map((color, channel) => Math.round(lerp(data[pixel + channel], color, light)));
      return {
        x: x - originX, y: y - originY,
        dx: Math.cos(angle) * spread, dy: Math.sin(angle) * spread,
        curve: (variation(index, 52) - .5) * 27,
        start: .12 * variation(index, 53), end: .67 + .24 * variation(index, 54),
        size: .39 + .65 * variation(index, 55),
        brightness: .34 + .58 * variation(index, 56),
        color: `rgb(${tint.join(',')})`,
      };
    });
  }

  function paintPropAssembly(stage, pen, time) {
    propMotes ??= samplePropMotes(stage);
    const progress = time / propAssemblyTime;
    const solid = smooth(phase(progress, .38, .98));
    context.save();
    context.globalAlpha = solid;
    paintProps(stage, pen, time);
    context.restore();

    context.save();
    context.translate(stage.inkX, stage.inkY);
    context.scale(stage.propScale, stage.propScale);
    for (const mote of propMotes) {
      const flight = phase(progress, mote.start, mote.end);
      const drift = 1 - smooth(flight);
      const visibility = smooth(phase(flight, 0, .27)) * (1 - smooth(phase(progress, .65, 1)));
      const x = mote.x + mote.dx * drift + mote.curve * Math.sin(Math.PI * flight);
      const y = mote.y + mote.dy * drift;
      context.globalAlpha = mote.brightness * visibility;
      context.fillStyle = mote.color;
      context.beginPath();
      context.arc(x, y, mote.size * (.8 + .2 * drift), 0, Math.PI * 2);
      context.fill();
    }
    context.restore();
  }

  let viewWidth = 1;
  let viewHeight = 1;
  let pixelRatio = 1;
  let stage;
  let statusLayout;
  let propMotes;
  let started = null;
  let frameId = 0;
  let backdropFrame = 0;
  let playhead = 0;
  const backdrop = { x: 0, y: 0, toX: 0, toY: 0, timestamp: null };

  function moveBackdrop(event) {
    if (event.pointerType !== 'mouse' || reducedMotion.matches) return;
    backdrop.toX = clamp(event.clientX / viewWidth * 2 - 1, -1, 1);
    backdrop.toY = clamp(event.clientY / viewHeight * 2 - 1, -1, 1);
    queueBackdrop();
  }

  function resetBackdrop() {
    backdrop.toX = 0;
    backdrop.toY = 0;
    queueBackdrop();
  }

  function updateBackdrop(now) {
    if (archiveMode || reducedMotion.matches) return;
    const step = backdrop.timestamp === null ? 0 : clamp((now - backdrop.timestamp) / 1000, 0, .056);
    backdrop.timestamp = now;
    const move = 1 - Math.exp(-5.2 * step * playbackRate);
    const { x, y, toX, toY } = backdrop;
    backdrop.x = Math.abs(x - toX) < .002 ? toX : lerp(x, toX, move);
    backdrop.y = Math.abs(y - toY) < .002 ? toY : lerp(y, toY, move);
  }

  function queueBackdrop() {
    if (frameId || backdropFrame || reducedMotion.matches ||
        backdrop.x === backdrop.toX && backdrop.y === backdrop.toY) return;
    backdropFrame = requestAnimationFrame(now => {
      backdropFrame = 0;
      if (frameId) return;
      paint(playhead, now);
      queueBackdrop();
    });
  }

  function paint(time, now = performance.now()) {
    updateBackdrop(now);
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    context.clearRect(0, 0, viewWidth, viewHeight);
    paintParticles(stage, time);
    context.translate(stage.x, stage.y);
    context.scale(stage.scale, stage.scale);
    const ink = currentInk(time);
    const pen = quillPosition(time, stage, ink.active);
    paintAtmosphere(stage, pen, time);
    if (pen.lift !== undefined) {
      const { x, y, lift } = pen;
      pool(x + 2 + lift * .19, y + 1.5, 5 + lift * .22, 2.5 + lift * .10, `rgba(8, 6, 13, ${.68 - lift / 105})`);
    }
    paintWord(stage, ink, time);
    if (time < propAssemblyTime) paintPropAssembly(stage, pen, time);
    else paintProps(stage, pen, time);
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    paintStatus(time);
  }

  function resize() {
    if (signal.aborted) return;
    viewWidth = canvas.clientWidth;
    viewHeight = canvas.clientHeight;
    pixelRatio = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(viewWidth * pixelRatio));
    canvas.height = Math.max(1, Math.round(viewHeight * pixelRatio));
    stage = stageSize(viewWidth, viewHeight);
    statusLayout = prepareStatus();
    statusLabel.classList.toggle('painted', Boolean(statusLayout));
    paint(playhead);
  }

  function finish(now) {
    if (signal.aborted) return;
    cancelAnimationFrame(frameId);
    frameId = 0;
    playhead = duration;
    paint(playhead, now);
    complete();
    if (reducedMotion.matches || !replay) return;
    replay.hidden = false;
    requestAnimationFrame(() => replay.classList.add('ready'));
    queueBackdrop();
  }

  function advance(now) {
    started ??= now;
    playhead = Math.min((now - started) / 1000 * playbackRate, duration);
    if (playhead >= duration) {
      finish(now);
      return;
    }
    paint(playhead, now);
    frameId = requestAnimationFrame(advance);
  }

  function play() {
    cancelAnimationFrame(frameId);
    cancelAnimationFrame(backdropFrame);
    backdropFrame = 0;
    if (replay) {
      replay.hidden = true;
      replay.classList.remove('ready');
    }
    if (reducedMotion.matches || (startup && document.hidden)) {
      backdrop.x = backdrop.y = backdrop.toX = backdrop.toY = 0;
      backdrop.timestamp = null;
      finish();
      return;
    }
    playhead = 0;
    started = null;
    paint(playhead);
    frameId = requestAnimationFrame(advance);
  }

  function dispose() {
    listeners.abort();
    cancelAnimationFrame(frameId);
    cancelAnimationFrame(backdropFrame);
    complete();
  }

  canvas.hidden = false;
  scene.classList.toggle('ink-atmosphere', !archiveMode);
  if (!archiveMode) {
    scene.style.setProperty('--playback-rate', playbackRate);
    addBackdropGrain(scene);
    addEventListener('pointermove', moveBackdrop, { passive: true, signal });
    addEventListener('blur', resetBackdrop, { signal });
    document.documentElement.addEventListener('pointerleave', resetBackdrop, { signal });
  }
  resize();
  fallback.classList.add('ink-preloader-title-painted');
  addEventListener('resize', resize, { signal });
  reducedMotion.addEventListener('change', startup ? () => {
    if (reducedMotion.matches) finish();
  } : play, { signal });
  if (startup) document.addEventListener('visibilitychange', () => {
    if (document.hidden && frameId) finish();
  }, { signal });
  canvas.addEventListener('contextlost', () => {
    dispose();
    canvas.hidden = true;
    fallback.classList.remove('ink-preloader-title-painted');
    statusLabel.classList.remove('painted');
  }, { signal });
  replay?.addEventListener('click', play, { signal });
  play();
  scene.classList.remove('ink-preloader-pending');
  return { finished, finish, refresh: resize, dispose };
}
