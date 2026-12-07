(() => {
  'use strict';

  const canvas = document.querySelector('canvas');
  const fallback = document.querySelector('.fallback');
  const replay = document.querySelector('button');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const context = canvas.getContext('2d', { alpha: true });
  if (!context) return;

  // Each cubic ends with nib pressure. Positions share the word's baseline.
  const lettering = [
    { start: [-21, -18, .10], curves: [
      [-10, 3, 7, 5, 20, -7, .53],
      [39, -24, 48, -66, 57, -95, .75],
      [62, -111, 67, -127, 74, -123, .25],
      [81, -119, 78, -88, 82, -66, .83],
      [87, -41, 96, -9, 105, -2, .69],
      [115, 7, 127, -49, 139, -79, .30],
      [149, -105, 157, -121, 169, -124, .57],
      [184, -128, 187, -114, 177, -109, .11],
    ] },
    { start: [140, -5, .10], curves: [
      [148, -11, 151, -40, 168, -56, .35],
      [182, -70, 197, -66, 194, -44, .34],
      [191, -25, 174, 3, 156, 0, .85],
      [141, -3, 146, -29, 159, -47, .54],
      [168, -62, 182, -68, 184, -59, .22],
      [183, -46, 194, -42, 211, -47, .15],
      [227, -52, 236, -65, 240, -59, .26],
      [247, -49, 231, -68, 217, -57, .40],
      [201, -45, 191, -10, 204, -2, .90],
      [224, 12, 248, -18, 263, -44, .20],
      [274, -65, 279, -89, 284, -92, .15],
      [289, -97, 279, -76, 275, -69, .36],
      [261, -44, 239, -9, 247, -2, .96],
      [254, 5, 270, -2, 283, -19, .12],
    ] },
    { start: [238, -53, .12], curves: [
      [257, -58, 279, -58, 299, -63, .40],
      [306, -65, 310, -67, 309, -64, .18],
      [301, -49, 276, -13, 283, -3, .85],
      [291, 10, 311, -9, 320, -26, .30],
      [329, -40, 335, -58, 340, -64, .26],
      [345, -68, 311, -9, 320, -2, .86],
      [332, 8, 357, -18, 369, -52, .20],
      [372, -66, 379, -68, 379, -60, .43],
      [373, -40, 390, -50, 400, -55, .48],
      [396, -44, 367, -8, 380, 0, .85],
      [393, 8, 422, -25, 435, -55, .21],
      [442, -69, 439, -67, 432, -53, .38],
      [427, -44, 425, -42, 424, -40, .75],
      [415, -23, 407, -7, 402, 0, .9],
      [422, -25, 441, -56, 456, -61, .22],
      [475, -66, 465, -45, 452, -25, .76],
      [434, 7, 452, 8, 476, -19, .20],
      [490, -32, 509, -42, 509, -54, .38],
      [508, -67, 489, -62, 475, -47, .59],
      [457, -26, 462, -7, 478, -1, .93],
      [495, 8, 525, -6, 548, -26, .43],
      [559, -37, 572, -47, 584, -40, .09],
    ] },
  ];

  const clamp = (value, low = 0, high = 1) => Math.max(low, Math.min(high, value));
  const lerp = (from, to, t) => from + (to - from) * t;
  const smooth = t => t * t * (3 - 2 * t);
  const glide = t => t ** 3 * (10 - 15 * t + 6 * t * t);
  const phase = (time, from, to) => clamp((time - from) / (to - from));
  const inkSettleTime = .62;

  function coast(progress) {
    const ramp = .22;
    if (progress > 1 - ramp) return 1 - coast(1 - progress);
    if (progress >= ramp) return (progress - ramp / 2) / (1 - ramp);
    const t = progress / ramp;
    return ramp * t ** 3 * (1 - t / 2) / (1 - ramp);
  }

  function cubic(from, first, second, to, t) {
    const inverse = 1 - t;
    return inverse ** 3 * from + 3 * inverse ** 2 * t * first + 3 * inverse * t ** 2 * second + t ** 3 * to;
  }

  function sampleStroke({ start, curves }) {
    let [startX, startY, startPressure] = start;
    let distance = 0;
    const points = [{ x: startX, y: startY, pressure: startPressure, distance }];
    for (const [x1, y1, x2, y2, x, y, pressure] of curves) {
      const length = Math.hypot(x1 - startX, y1 - startY) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(x - x2, y - y2);
      const steps = Math.max(6, Math.ceil(length / 2));
      for (let step = 1; step <= steps; step++) {
        const t = step / steps;
        const nextX = cubic(startX, x1, x2, x, t);
        const nextY = cubic(startY, y1, y2, y, t);
        const previous = points.at(-1);
        distance += Math.hypot(nextX - previous.x, nextY - previous.y);
        points.push({ x: nextX, y: nextY, pressure: lerp(startPressure, pressure, smooth(t)), distance });
      }
      [startX, startY, startPressure] = [x, y, pressure];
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
      const edgeDistance = Math.min(point.distance, distance - previous.distance);
      const release = lerp(.20, 1, Math.sqrt(clamp(edgeDistance / 19)));
      const pressure = (previous.pressure + point.pressure) / 2;
      const speed = 256 * release * (1 - .38 * pressure) / (1 + turn * .84);
      elapsed += (point.distance - previous.distance) / speed;
      point.elapsed = elapsed;
    }
    return { points, duration: elapsed };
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

  const timings = { liftStart: .35, nibClears: .99, liftEnd: 1.59, abovePage: 2.85, writingStart: 3.24 };
  let nextStart = timings.writingStart;
  const strokes = lettering.map((stroke, index) => {
    const { points, duration } = sampleStroke(stroke);
    const start = nextStart;
    const moveStart = start + .11;
    const end = moveStart + duration;
    const next = lettering[index + 1];
    if (next) {
      const last = points.at(-1);
      nextStart = end + .48 + Math.hypot(next.start[0] - last.x, next.start[1] - last.y) / 210;
    }
    return { points, start, moveStart, end, outline: inkOutline(points) };
  });
  const lastStroke = strokes.at(-1);
  const returnStart = lastStroke.end + .51;
  const returnEnd = returnStart + 2.63;
  const duration = returnEnd + .68;

  function depositedPoints(stroke, elapsed) {
    if (elapsed <= 0) return stroke.points.slice(0, 1);
    const index = stroke.points.findIndex(point => point.elapsed >= elapsed);
    if (index === -1) return stroke.points;
    const previous = stroke.points[index - 1];
    const end = stroke.points[index];
    const fraction = (elapsed - previous.elapsed) / (end.elapsed - previous.elapsed);
    const point = {
      x: lerp(previous.x, end.x, fraction),
      y: lerp(previous.y, end.y, fraction),
      pressure: lerp(previous.pressure, end.pressure, fraction),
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

      const elapsed = time - stroke.moveStart;
      const points = depositedPoints(stroke, elapsed);
      const point = points.at(-1);
      if (points.length > 1) {
        const outline = inkOutline(points, elapsed);
        paths.push(outline);
        wet.push({ points, outline, elapsed });
      }
      if (time < stroke.end) active = { point, contact: smooth(phase(time, stroke.start, stroke.moveStart)) };
    }
    return { paths, wet, active };
  }

  function stageSize(width, height) {
    const portrait = width / height < .88;
    const scene = portrait
      ? { width: 685, height: 625, top: 0, inkX: 183, inkY: 445, wordX: 61, wordY: 210, propScale: 1.26 }
      : { width: 876, height: 570, top: -81, inkX: 153, inkY: 366, wordX: 156, wordY: 226, propScale: 1.12 };
    const scale = Math.min(width * (portrait ? .95 : .92) / scene.width, height * .88 / scene.height, 1.38);
    return { ...scene, portrait, scale, x: (width - scene.width * scale) / 2, y: (height - scene.height * scale) / 2 - scene.top * scale };
  }

  function quillPosition(time, stage, active) {
    const { inkX, inkY, wordX, wordY, propScale } = stage;
    const first = strokes[0].points[0];
    const last = lastStroke.points.at(-1);
    const seatedX = inkX - 2 * propScale;
    const seatedY = inkY + 35 * propScale;
    const exitX = inkX - 25 * propScale;
    const exitY = inkY - 9 * propScale;
    const hoverX = inkX - 26 * propScale;
    const hoverY = inkY - 77 * propScale;
    const idle = -.62;
    const writing = stage.portrait ? -.27 : .16;
    const returnAngle = writing - .10;
    if (time <= timings.nibClears) {
      const lift = glide(phase(time, timings.liftStart, timings.nibClears));
      return { x: lerp(seatedX, exitX, lift), y: lerp(seatedY, exitY, lift), angle: idle };
    }
    if (time <= timings.liftEnd) {
      const lift = glide(phase(time, timings.nibClears, timings.liftEnd));
      return { x: lerp(exitX, hoverX, lift), y: lerp(exitY, hoverY, lift), angle: lerp(idle, -.17, lift) };
    }
    if (time < timings.abovePage) {
      const t = coast(phase(time, timings.liftEnd, timings.abovePage));
      const targetY = wordY + first.y - 16;
      const approach = hoverY - targetY;
      return {
        x: cubic(hoverX, hoverX - 26, wordX + first.x - 23, wordX + first.x - 3, t),
        y: cubic(hoverY, hoverY - approach * .43, targetY - approach * .13, targetY, t),
        angle: lerp(-.17, writing - .07, t),
      };
    }
    if (time < timings.writingStart) {
      const t = glide(phase(time, timings.abovePage, timings.writingStart));
      return { x: wordX + first.x - 3 * (1 - t), y: wordY + first.y, lift: 16 * (1 - t), angle: lerp(writing - .07, writing, t) };
    }
    if (active) {
      const { point, contact } = active;
      const pressure = point.pressure * contact;
      return { x: wordX + point.x, y: wordY + point.y, lift: 0, pressure, angle: writing + pressure * .058 };
    }
    if (time < lastStroke.end) {
      const nextIndex = strokes.findIndex(stroke => stroke.start > time);
      const previousStroke = strokes[nextIndex - 1];
      const nextStroke = strokes[nextIndex];
      const from = previousStroke.points.at(-1);
      const to = nextStroke.points[0];
      const t = phase(time, previousStroke.end, nextStroke.start);
      const travel = coast(phase(t, .07, .94));
      const lift = smooth(phase(t, 0, .31)) * (1 - glide(phase(t, .58, 1)));
      const height = Math.min(43, 17 + Math.hypot(to.x - from.x, to.y - from.y) * .09);
      return {
        x: wordX + lerp(from.x, to.x, travel),
        y: wordY + lerp(from.y, to.y, travel),
        lift: height * lift,
        angle: writing - lift * .12,
      };
    }
    if (time < returnStart) {
      const t = glide(phase(time, lastStroke.end, returnStart));
      return { x: wordX + last.x + 11 * t, y: wordY + last.y, lift: 29 * t, angle: lerp(writing, returnAngle, t) };
    }
    if (time < returnEnd) {
      const t = coast(phase(time, returnStart, returnEnd));
      return {
        x: lerp(wordX + last.x + 11, exitX, t),
        y: cubic(wordY + last.y - 29, wordY + last.y - 88, inkY - 98, exitY, t),
        angle: lerp(returnAngle, idle, smooth(t)),
      };
    }
    const t = glide(phase(time, returnEnd, duration));
    return { x: lerp(exitX, seatedX, t), y: lerp(exitY, seatedY, t), angle: idle };
  }

  function pool(x, y, width, height, color) {
    context.save();
    context.translate(x, y);
    context.scale(width, height);
    const gradient = context.createRadialGradient(0, 0, 0, 0, 0, 1);
    gradient.addColorStop(0, color);
    gradient.addColorStop(.42, color);
    gradient.addColorStop(1, 'transparent');
    context.fillStyle = gradient;
    context.fillRect(-1, -1, 2, 2);
    context.restore();
  }

  function paintAtmosphere({ width, wordY }) {
    const middleX = width * .50;
    const middleY = wordY - 49;
    pool(middleX, middleY, 347, 190, '#8b5cf611');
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

  function paintSurface({ width, inkX, inkY, propScale }) {
    const base = inkY + 66 * propScale;
    pool(inkX + 75, base - 12, width * .41, 76, '#62438b17');
    pool(inkX + 8, base + 8, 96 * propScale, 14 * propScale, '#09070edc');
    pool(inkX, base + 1, 56 * propScale, 5 * propScale, '#050507');
  }

  function paintWord(stage, ink) {
    if (!ink.paths.length && !ink.active) return;
    context.save();
    context.translate(stage.wordX, stage.wordY);
    const tint = context.createLinearGradient(18, -128, 426, 81);
    tint.addColorStop(0, '#f1eaff');
    tint.addColorStop(.52, '#e5d9fe');
    tint.addColorStop(1, '#c5b0f6');
    context.fillStyle = tint;
    context.shadowColor = '#8b5cf62e';
    context.shadowBlur = 3;
    for (const path of ink.paths) context.fill(path);
    context.shadowBlur = 0;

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
        context.moveTo(from.x, from.y - width * .22);
        context.lineTo(to.x, to.y - width * .22);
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

  function paintWell(stage) {
    context.save();
    context.translate(stage.inkX, stage.inkY);
    context.scale(stage.propScale, stage.propScale);
    const body = context.createLinearGradient(-48, 26, 46, 64);
    body.addColorStop(0, '#302443');
    body.addColorStop(.43, '#20172e');
    body.addColorStop(1, '#110e1c');
    const edge = context.createLinearGradient(-48, 3, 51, 53);
    edge.addColorStop(0, '#c1a5fb');
    edge.addColorStop(.52, '#6f579b');
    edge.addColorStop(1, '#3d3056');
    context.fillStyle = body;
    context.fill(glass);

    const upper = context.createLinearGradient(-34, 16, 10, 45);
    upper.addColorStop(0, '#584273');
    upper.addColorStop(.58, '#36264e');
    upper.addColorStop(1, '#21192e');
    context.fillStyle = upper;
    context.fill(shoulder);

    const ink = context.createLinearGradient(0, 46, 0, 66);
    ink.addColorStop(0, '#130f1d');
    ink.addColorStop(.60, '#221736');
    ink.addColorStop(1, '#453167');
    context.fillStyle = ink;
    context.fill(face);
    context.fillStyle = '#8f71bc29';
    context.fill(foot);

    context.strokeStyle = edge;
    context.lineWidth = 1.25;
    context.stroke(glass);
    context.lineCap = 'round';
    context.strokeStyle = '#ad8cf166';
    context.lineWidth = .9;
    context.stroke(bevels);
    context.strokeStyle = '#c9b2f18c';
    context.lineWidth = 1.1;
    context.stroke(shoulderLight);
    context.fillStyle = '#0c0912';
    context.strokeStyle = edge;
    context.lineWidth = 1.6;
    context.fill(opening);
    context.stroke(opening);
    context.restore();
  }

  function paintNearLip(stage) {
    context.save();
    context.translate(stage.inkX, stage.inkY);
    context.scale(stage.propScale, stage.propScale);
    const rim = context.createLinearGradient(-23, 0, 23, 0);
    rim.addColorStop(0, '#c4a9f4');
    rim.addColorStop(.45, '#a183cc');
    rim.addColorStop(1, '#695684');
    context.lineWidth = 1.75;
    context.strokeStyle = rim;
    context.stroke(nearLip);
    context.restore();
  }

  function paintQuill(stage, pen) {
    context.save();
    const y = pen.y - (pen.lift ?? 0);
    // The near lip hides the dipped nib while the rest of the quill stays in front.
    if (y > stage.inkY - 8 && Math.abs(pen.x - stage.inkX) < 32 * stage.propScale) {
      const stageTransform = context.getTransform();
      context.translate(stage.inkX, stage.inkY);
      context.scale(stage.propScale, stage.propScale);
      context.clip(visibleAboveRim);
      context.setTransform(stageTransform);
    }
    context.translate(pen.x, y);
    context.rotate(pen.angle);
    context.scale(stage.propScale, stage.propScale);
    context.transform(1, 0, (pen.pressure ?? 0) * .027, 1, 0, 0);
    const tone = context.createLinearGradient(12, -145, 41, -58);
    tone.addColorStop(0, '#876ab7');
    tone.addColorStop(.48, '#51396f');
    tone.addColorStop(1, '#2c2141');
    const edge = context.createLinearGradient(53, -150, 2, -64);
    edge.addColorStop(0, '#e0cbff');
    edge.addColorStop(.54, '#a68bcf');
    edge.addColorStop(1, '#675482');
    context.fillStyle = tone;
    context.fill(vane);
    context.fillStyle = '#c0a1f32a';
    context.fill(vaneLight);
    context.strokeStyle = edge;
    context.lineWidth = 1.15;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.stroke(vane);
    context.strokeStyle = '#decbff55';
    context.lineWidth = .84;
    context.stroke(barbs);
    context.fillStyle = '#b69bdc';
    context.fill(shaft);
    const metal = context.createLinearGradient(-2, -16, 8, -8);
    metal.addColorStop(0, '#dac7fc');
    metal.addColorStop(.59, '#bda2e8');
    metal.addColorStop(1, '#856aa9');
    context.fillStyle = metal;
    context.fill(nib);
    context.strokeStyle = '#382748';
    context.lineWidth = .9;
    context.stroke(nibSlit);
    context.restore();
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

  let viewWidth = 1;
  let viewHeight = 1;
  let pixelRatio = 1;
  let stage;
  let started = null;
  let frameId = 0;
  let playhead = 0;

  function paint(time) {
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    context.clearRect(0, 0, viewWidth, viewHeight);
    context.translate(stage.x, stage.y);
    context.scale(stage.scale, stage.scale);
    const ink = currentInk(time);
    const pen = quillPosition(time, stage, ink.active);
    paintAtmosphere(stage);
    if (pen.lift !== undefined) {
      const { x, y, lift } = pen;
      pool(x + 2 + lift * .19, y + 1.5, 5 + lift * .22, 2.5 + lift * .10, `rgba(8, 6, 13, ${.68 - lift / 105})`);
    }
    paintWord(stage, ink);
    paintSurface(stage);
    paintWell(stage);
    paintDip(stage, time);
    paintQuill(stage, pen);
    paintNearLip(stage);
  }

  function resize() {
    viewWidth = canvas.clientWidth;
    viewHeight = canvas.clientHeight;
    pixelRatio = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(viewWidth * pixelRatio));
    canvas.height = Math.max(1, Math.round(viewHeight * pixelRatio));
    stage = stageSize(viewWidth, viewHeight);
    paint(playhead);
  }

  function finish() {
    frameId = 0;
    playhead = duration;
    paint(playhead);
    if (reducedMotion.matches) return;
    replay.hidden = false;
    requestAnimationFrame(() => replay.classList.add('ready'));
  }

  function advance(now) {
    started ??= now;
    playhead = Math.min((now - started) / 1000, duration);
    if (playhead >= duration) {
      finish();
      return;
    }
    paint(playhead);
    frameId = requestAnimationFrame(advance);
  }

  function play() {
    cancelAnimationFrame(frameId);
    replay.hidden = true;
    replay.classList.remove('ready');
    if (reducedMotion.matches) {
      finish();
      return;
    }
    playhead = 0;
    started = null;
    paint(playhead);
    frameId = requestAnimationFrame(advance);
  }

  canvas.hidden = false;
  resize();
  fallback.classList.add('sr-only');
  addEventListener('resize', resize);
  reducedMotion.addEventListener('change', play);
  replay.addEventListener('click', play);
  play();
})();
