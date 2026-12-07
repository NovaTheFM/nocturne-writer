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
    { duration: .59, start: [-21, -18, .22], curves: [
      [-10, 2, 6, 5, 19, -6, .58],
      [35, -20, 43, -49, 54, -80, 1],
      [61, -98, 71, -119, 63, -124, .53],
      [54, -130, 38, -116, 35, -103, .38],
      [32, -92, 41, -88, 48, -92, .12],
    ] },
    { duration: .45, start: [63, -124, .28], curves: [
      [75, -119, 73, -93, 80, -68, .85],
      [86, -43, 95, -13, 106, 0, .71],
      [110, 2, 118, -8, 126, -19, .18],
    ] },
    { duration: .47, start: [107, 0, .2], curves: [
      [119, -24, 128, -61, 140, -88, .7],
      [149, -109, 157, -121, 169, -123, .94],
      [185, -128, 186, -111, 177, -109, .15],
    ] },
    { duration: .50, start: [191, -58, .32], curves: [
      [185, -72, 165, -65, 152, -44, .75],
      [139, -24, 140, -3, 155, 0, .94],
      [171, 5, 190, -15, 194, -37, .65],
      [197, -54, 188, -66, 179, -60, .2],
      [168, -53, 182, -39, 208, -50, .16],
    ] },
    { duration: .43, start: [242, -51, .14], curves: [
      [249, -69, 225, -71, 210, -49, .52],
      [197, -34, 191, -6, 205, 0, .92],
      [220, 8, 239, -7, 255, -27, .17],
    ] },
    { duration: .36, start: [282, -96, .28], curves: [
      [267, -68, 251, -42, 244, -18, .96],
      [234, 12, 258, 5, 283, -19, .22],
    ] },
    { duration: .19, start: [239, -53, .19], curves: [
      [257, -60, 280, -59, 298, -63, .41],
      [300, -63, 302, -64, 304, -65, .13],
    ] },
    { duration: .50, start: [308, -64, .28], curves: [
      [301, -49, 277, -14, 282, -3, .85],
      [287, 10, 308, -8, 319, -26, .28],
      [328, -40, 333, -57, 339, -64, .76],
      [337, -54, 308, -8, 320, -1, .84],
      [329, 6, 346, -6, 359, -22, .16],
    ] },
    { duration: .49, start: [344, -5, .15], curves: [
      [352, -15, 367, -42, 371, -58, .37],
      [372, -66, 379, -68, 379, -60, .43],
      [373, -40, 390, -50, 400, -55, .48],
      [396, -44, 367, -8, 380, 0, .85],
      [393, 8, 414, -18, 421, -28, .15],
    ] },
    { duration: .49, start: [403, -4, .14], curves: [
      [410, -14, 431, -42, 435, -59, .65],
      [437, -74, 426, -46, 424, -40, .79],
      [415, -23, 407, -7, 402, 0, .9],
      [422, -25, 441, -56, 456, -61, .22],
      [475, -66, 465, -45, 452, -25, .76],
      [434, 7, 454, 9, 479, -14, .18],
    ] },
    { duration: .57, start: [469, -26, .18], curves: [
      [489, -27, 509, -44, 507, -56, .46],
      [504, -69, 487, -61, 475, -47, .6],
      [458, -28, 463, -6, 478, -1, .97],
      [495, 8, 527, -7, 548, -26, .45],
      [559, -37, 573, -49, 584, -40, .13],
    ] },
  ];

  const clamp = (value, low = 0, high = 1) => Math.max(low, Math.min(high, value));
  const lerp = (from, to, t) => from + (to - from) * t;
  const smooth = t => t * t * (3 - 2 * t);
  const ease = t => (1 - Math.cos(Math.PI * t)) / 2;
  const phase = (time, from, to) => clamp((time - from) / (to - from));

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
    return { points, distance };
  }

  function inkOutline(points) {
    const left = [];
    const right = [];
    for (let index = 0; index < points.length; index++) {
      const point = points[index];
      const from = points[Math.max(index - 1, 0)];
      const to = points[Math.min(index + 1, points.length - 1)];
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const length = Math.hypot(dx, dy) || 1;
      const width = .69 + point.pressure ** 1.7 * 9.2;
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

  const playbackRate = 1.18;
  const timings = { liftStart: .22, nibClears: .66, liftEnd: 1.13, writingStart: 1.79 };
  let nextStart = timings.writingStart;
  const strokes = lettering.map(stroke => {
    const { points, distance } = sampleStroke(stroke);
    const start = nextStart;
    const end = start + stroke.duration;
    nextStart = end + .108;
    return { points, distance, start, end, outline: inkOutline(points) };
  });
  const lastStroke = strokes.at(-1);
  const returnStart = lastStroke.end + .18;
  const returnEnd = returnStart + 1.26;
  const duration = returnEnd + .43;

  function trace(stroke, time) {
    const progress = phase(time, stroke.start, stroke.end);
    const target = stroke.distance * lerp(progress, smooth(progress), .68);
    const index = stroke.points.findIndex(point => point.distance >= target);
    if (index <= 0) {
      const point = stroke.points.at(index);
      return { point, outline: index < 0 ? stroke.outline : null };
    }
    const previous = stroke.points[index - 1];
    const end = stroke.points[index];
    const fraction = (target - previous.distance) / (end.distance - previous.distance);
    const point = {
      x: lerp(previous.x, end.x, fraction),
      y: lerp(previous.y, end.y, fraction),
      pressure: lerp(previous.pressure, end.pressure, fraction),
    };
    return { point, outline: inkOutline([...stroke.points.slice(0, index), point]) };
  }

  function currentInk(time) {
    const finished = [];
    for (const stroke of strokes) {
      if (time < stroke.start) break;
      if (time < stroke.end) return { finished, active: trace(stroke, time) };
      finished.push(stroke.outline);
    }
    return { finished, active: null };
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
    const writing = stage.portrait ? .24 : .32;
    const returnAngle = stage.portrait ? -.45 : .4;
    const penAngle = (x, t) => lerp(writing, returnAngle, stage.portrait ? smooth(phase(x, 380, 518)) : 0)
      + Math.sin((t - timings.writingStart) * 3.8) * .045;
    if (time <= timings.nibClears) {
      const lift = ease(phase(time, timings.liftStart, timings.nibClears));
      return { x: lerp(seatedX, exitX, lift), y: lerp(seatedY, exitY, lift), angle: idle };
    }
    if (time <= timings.liftEnd) {
      const lift = smooth(phase(time, timings.nibClears, timings.liftEnd));
      return { x: lerp(exitX, hoverX, lift), y: lerp(exitY, hoverY, lift), angle: lerp(idle, -.17, lift) };
    }
    if (time < timings.writingStart) {
      const t = ease(phase(time, timings.liftEnd, timings.writingStart));
      return {
        x: cubic(hoverX, hoverX - 8, wordX + first.x - 41, wordX + first.x, t),
        y: cubic(hoverY, hoverY - 81, wordY + first.y - 67, wordY + first.y, t),
        angle: lerp(-.17, writing, t),
      };
    }
    if (active) {
      return { x: wordX + active.point.x, y: wordY + active.point.y, angle: penAngle(active.point.x, time) };
    }
    if (time < lastStroke.end) {
      const nextIndex = strokes.findIndex(stroke => stroke.start > time);
      const previousStroke = strokes[nextIndex - 1];
      const nextStroke = strokes[nextIndex];
      const from = previousStroke.points.at(-1);
      const to = nextStroke.points[0];
      const t = phase(time, previousStroke.end, nextStroke.start);
      const x = lerp(from.x, to.x, smooth(t));
      return { x: wordX + x, y: wordY + lerp(from.y, to.y, smooth(t)) - 11 * Math.sin(Math.PI * t), angle: penAngle(x, time) };
    }
    if (time < returnStart) {
      const t = smooth(phase(time, lastStroke.end, returnStart));
      const angle = penAngle(last.x, lastStroke.end);
      return { x: wordX + last.x + 9 * t, y: wordY + last.y - 14 * t, angle: lerp(angle, returnAngle, t) };
    }
    if (time < returnEnd) {
      const t = ease(phase(time, returnStart, returnEnd));
      return {
        x: cubic(wordX + last.x + 9, wordX + last.x - 32, inkX - 67, exitX, t),
        y: cubic(wordY + last.y - 14, wordY - 124, inkY - 137, exitY, t),
        angle: lerp(returnAngle, idle, smooth(t)),
      };
    }
    const t = smooth(phase(time, returnEnd, duration));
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
    if (!ink.finished.length && !ink.active?.outline) return;
    context.save();
    context.translate(stage.wordX, stage.wordY);
    const tint = context.createLinearGradient(18, -128, 426, 81);
    tint.addColorStop(0, '#f1eaff');
    tint.addColorStop(.52, '#e5d9fe');
    tint.addColorStop(1, '#c5b0f6');
    const paths = [...ink.finished];
    if (ink.active?.outline) paths.push(ink.active.outline);

    context.fillStyle = tint;
    context.shadowColor = '#8b5cf640';
    context.shadowBlur = 6;
    for (const path of paths) context.fill(path);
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
    // The near lip hides the dipped nib while the rest of the quill stays in front.
    if (pen.y > stage.inkY - 8 && Math.abs(pen.x - stage.inkX) < 32 * stage.propScale) {
      const stageTransform = context.getTransform();
      context.translate(stage.inkX, stage.inkY);
      context.scale(stage.propScale, stage.propScale);
      context.clip(visibleAboveRim);
      context.setTransform(stageTransform);
    }
    context.translate(pen.x, pen.y);
    context.rotate(pen.angle);
    context.scale(stage.propScale, stage.propScale);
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
    const t = phase(time, .69, 1.01);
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
    paintWord(stage, ink);
    paintSurface(stage);
    paintWell(stage);
    paintDip(stage, time);
    if (ink.active) pool(pen.x, pen.y, 6, 4, '#d8bdff60');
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
    playhead = Math.min((now - started) / 1000 * playbackRate, duration);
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
