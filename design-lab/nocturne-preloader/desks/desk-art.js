export const width = 1440;
export const height = 810;

export const desks = [
  {
    id: 'window', title: 'У окна',
    origin: [1070, 954], horizon: 105, vanish: [-2060, 2535], extent: [1.08, .98], depth: 78, round: .085,
    wall: ['#0d0a16', '#1f172d', '#100c19'],
    top: ['#3a2b47', '#2b2038', '#1d1628'], edge: ['#30253c', '#110d19'], rim: '#ab8dc1',
    board: ['#59415f', '#392a44', '#1c1327'], paper: ['#473650', '#3b2d46', '#2d213b'],
    pose: { scale: .81, x: 8, y: -14 }, bounds: [390, 182, 1073, 518], stand: 'trestle', sheet: 'fold', city: true,
  },
  {
    id: 'drafting', title: 'Ночная конторка',
    origin: [305, 1030], horizon: 116, vanish: [-1930, 2630], extent: [.91, 1.19], depth: 108, round: .24,
    wall: ['#0a0c17', '#171c31', '#101221'],
    top: ['#30364e', '#23263e', '#1a1a2e'], edge: ['#2a2d46', '#111221'], rim: '#9dafe4',
    board: ['#46506c', '#2c3451', '#191a2c'], paper: ['#3e4761', '#333b55', '#2a3047'],
    pose: { scale: .74, x: 94, y: -20 }, bounds: [488, 198, 1153, 504], stand: 'sides', sheet: 'stack', city: false,
  },
  {
    id: 'archive', title: 'Архив',
    origin: [1025, 956], horizon: 155, vanish: [-2210, 2200], extent: [1.01, 1.13], depth: 92, round: .12,
    wall: ['#100a16', '#28192d', '#130e1b'],
    top: ['#442e45', '#342238', '#22172a'], edge: ['#3a283e', '#130d1b'], rim: '#bc91c4',
    board: ['#624663', '#412d4a', '#24192e'], paper: ['#484057', '#3b314a', '#2e243b'],
    pose: { scale: .86, x: -47, y: -2 }, bounds: [311, 180, 1043, 536], stand: 'uprights', sheet: 'clips', city: false,
  },
];

function path(points) {
  const shape = new Path2D();
  shape.moveTo(...points[0]);
  for (const point of points.slice(1)) shape.lineTo(...point);
  shape.closePath();
  return shape;
}

function softPath(points, cut = .2) {
  const shape = new Path2D();
  for (let i = 0; i < points.length; i++) {
    const [x, y] = points[i];
    const previous = points.at(i - 1), next = points[(i + 1) % points.length];
    const before = [x + cut * (previous[0] - x), y + cut * (previous[1] - y)];
    const after = [x + cut * (next[0] - x), y + cut * (next[1] - y)];
    if (i === 0) shape.moveTo(...before);
    else shape.lineTo(...before);
    shape.quadraticCurveTo(x, y, ...after);
  }
  shape.closePath();
  return shape;
}

function rounded(x, y, w, h, radius) {
  const shape = new Path2D();
  shape.roundRect(x, y, w, h, radius);
  return shape;
}

function gradient(ctx, from, to, colors) {
  const paint = ctx.createLinearGradient(...from, ...to);
  colors.forEach((color, i) => paint.addColorStop(i / (colors.length - 1), color));
  return paint;
}

function fill(ctx, shape, color) {
  ctx.fillStyle = color;
  ctx.fill(shape);
}

function stroke(ctx, points, color, weight = 1) {
  ctx.beginPath();
  ctx.moveTo(...points[0]);
  for (const point of points.slice(1)) ctx.lineTo(...point);
  ctx.strokeStyle = color;
  ctx.lineWidth = weight;
  ctx.stroke();
}

function pool(ctx, x, y, rx, ry, color, angle = 0) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(rx, ry);
  const paint = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  paint.addColorStop(0, color);
  const midAlpha = Math.round(parseInt(color.slice(7), 16) * .34).toString(16).padStart(2, '0');
  paint.addColorStop(.44, color.slice(0, 7) + midAlpha);
  paint.addColorStop(1, color.slice(0, 7) + '00');
  ctx.fillStyle = paint;
  ctx.fillRect(-1, -1, 2, 2);
  ctx.restore();
}

function wall(ctx, design) {
  ctx.fillStyle = gradient(ctx, [75, 0], [1200, 550], design.wall);
  ctx.fillRect(0, 0, width, height);
  pool(ctx, 251, 132, 540, 311, `${design.rim}25`, -.18);
  if (design.city) {
    const skyline = [
      [0, 265, 51], [62, 282, 55], [123, 253, 66], [204, 279, 55], [273, 238, 54], [331, 265, 61],
      [398, 292, 62], [475, 251, 58], [542, 267, 149], [710, 258, 42], [767, 303, 93], [891, 273, 58],
      [958, 234, 70], [1041, 264, 112], [1168, 223, 56], [1245, 272, 74], [1333, 246, 107],
    ];
    ctx.fillStyle = '#0b0913';
    ctx.globalAlpha = .41;
    for (const [x, y, w] of skyline) ctx.fillRect(x, y, w, 250);
    fill(ctx, path([[959, 234], [994, 214], [1032, 234]]), '#0b0913');
    fill(ctx, path([[1168, 223], [1197, 204], [1225, 223]]), '#0b0913');
    ctx.globalAlpha = 1;
    for (const [x, y, radius] of [[123, 123, 3.1], [181, 87, 1.4], [1270, 115, 2.7], [1334, 159, 1.2]]) {
      pool(ctx, x, y, radius * 3, radius * 3, `${design.rim}6e`);
      fill(ctx, path([[x, y - radius * 1.6], [x + radius * .27, y], [x, y + radius * 1.6], [x - radius * .27, y]]), `${design.rim}9e`);
    }
  } else if (design.stand === 'sides') {
    stroke(ctx, [[83, 0], [83, 384]], '#7683b31d', 2);
    stroke(ctx, [[92, 0], [92, 386]], '#9b9bdf13');
    ctx.fillStyle = gradient(ctx, [97, 0], [340, 300], ['#8a90d511', '#7b84c000']);
    ctx.fillRect(96, 0, 250, 430);
  } else {
    for (const x of [120, 182, 1262, 1324]) {
      stroke(ctx, [[x, 0], [x, 462]], '#ac82b21a');
      ctx.fillStyle = '#08060d20';
      ctx.fillRect(x, 0, 34, 462);
    }
    stroke(ctx, [[0, 322], [1440, 322]], '#aa83b224');
  }
}

function deskProjection({ origin, horizon, vanish }) {
  // Both desk axes converge on the same horizon. Homogeneous interpolation keeps its inlays and edges on the desk plane.
  return (u, v) => [
    (origin[0] + u * vanish[0] + v * vanish[1]) / (1 + u + v),
    (origin[1] + (u + v) * horizon) / (1 + u + v),
  ];
}

function desk(ctx, design) {
  const project = deskProjection(design);
  const [u, v] = design.extent;
  const r = design.round;
  const corners = [[r, r], [u - r, r], [u - r, v - r], [r, v - r]].map(([x, y], corner) =>
    Array.from({ length: 11 }, (_, step) => {
      const angle = (Math.PI / 2) * (corner + 2 + step / 10);
      return project(x + Math.cos(angle) * r, y + Math.sin(angle) * r);
    }));
  const front = [...corners[3].slice(4), ...corners[0], ...corners[1].slice(0, 7)];
  const drop = ([x, y], depth) => [x, y + depth * (y - design.horizon) / (design.origin[1] - design.horizon)];
  const apron = path([...front, ...front.map(point => drop(point, design.depth)).reverse()]);
  fill(ctx, apron, gradient(ctx, [255, 591], [1195, 1008], [...design.edge, '#120d18']));
  const bevel = path([...front, ...front.map(point => drop(point, 22)).reverse()]);
  fill(ctx, bevel, gradient(ctx, [114, 561], [1099, 998], [`${design.rim}3d`, '#76609128', '#17102078']));
  const shine = gradient(ctx, [35, 578], [1330, 792], [`${design.rim}6b`, `${design.rim}38`, '#4936520e']);
  stroke(ctx, front.map(point => drop(point, 9)), shine, 1.12);
  stroke(ctx, front.map(point => drop(point, 22)), '#0c07148f', 1.5);
  if (design.stand === 'uprights') {
    stroke(ctx, front.map(point => drop(point, 43)), `${design.rim}37`, 1.55);
    stroke(ctx, front.map(point => drop(point, 53)), '#0f0917a8', 2);
  }

  const surface = path(corners.flat());
  fill(ctx, surface, gradient(ctx, [320, 477], [1160, 850], design.top));
  ctx.save();
  ctx.clip(surface);
  pool(ctx, 366, 564, 692, 275, `${design.rim}37`, -.16);
  pool(ctx, 1093, 629, 590, 254, '#10091fb5', .10);
  if (design.stand === 'sides') {
    const inset = softPath([project(.10, .11), project(u - .095, .11), project(u - .095, v - .155), project(.10, v - .155)], .13);
    fill(ctx, inset, gradient(ctx, [430, 465], [1180, 851], ['#30364f', '#24263b', '#1c1d30']));
    ctx.strokeStyle = gradient(ctx, [88, 468], [1240, 770], ['#bbc4f25c', '#9d96cc32', '#46507311']);
    ctx.lineWidth = 1.15;
    ctx.stroke(inset);
  } else {
    const seams = design.city ? [.26, .59, .88] : [.12, .49, .84];
    for (const t of seams) {
      const row = t * v;
      stroke(ctx, [project(0, row), project(u, row)], '#140c1a70', 1.1);
      stroke(ctx, [project(0, row + .006), project(u, row + .006)], `${design.rim}28`, .85);
    }
    for (const [start, end, row] of [[.11, .34, .3], [.38, .78, .44], [.08, .41, .68], [.34, .63, .77]]) {
      const grain = Array.from({ length: 13 }, (_, i) => {
        const t = i / 12;
        return project(u * (start + (end - start) * t), v * (row + .015 * Math.sin(Math.PI * t)));
      });
      const glint = gradient(ctx, grain[0], grain.at(-1), [`${design.rim}00`, `${design.rim}26`, `${design.rim}00`]);
      stroke(ctx, grain, glint, .9);
    }
  }
  ctx.restore();
  ctx.strokeStyle = gradient(ctx, [75, 438], [1290, 838], [`${design.rim}9b`, `${design.rim}3e`, '#49303e35']);
  ctx.lineWidth = 1.12;
  ctx.stroke(surface);
}

function stand(ctx, design) {
  const [left, top, right, bottom] = design.bounds;
  const wood = gradient(ctx, [left + 35, bottom - 110], [right, bottom + 55], design.board);
  const edge = gradient(ctx, [right, bottom - 135], [right + 65, bottom + 59], [design.board[1], '#17101f']);
  const rim = gradient(ctx, [left, bottom - 66], [right + 66, bottom + 39], [`${design.rim}bc`, `${design.rim}75`, '#56436538']);
  const width = right - left;
  const foot = bottom + (design.stand === 'sides' ? 54 : 45);
  const seats = [left + width * .22, right - width * .19];
  pool(ctx, left + width * .53, foot + 5, width * .66, 31, '#080511d9', .014);
  for (const x of seats) pool(ctx, x + 24, foot + 1, 106, 19, '#080613b6', .045);

  if (design.stand === 'trestle') {
    const x = left + width * .51;
    const brace = softPath([[x + 18, top + 124], [x + 34, top + 115], [right + 56, foot - 19], [right + 42, foot - 9], [right + 26, foot - 9], [x + 2, top + 163]], .13);
    fill(ctx, brace, edge);
    ctx.strokeStyle = rim;
    ctx.lineWidth = 1.1;
    ctx.stroke(brace);
  } else if (design.stand === 'sides') {
    for (const x of [left + 14, right - 63]) {
      const cheek = softPath([[x, bottom - 103], [x + 21, bottom - 112], [x + 107, foot - 15],
        [x + 103, foot - 3], [x - 3, foot + 1]], .16);
      fill(ctx, cheek, edge);
      ctx.strokeStyle = rim;
      ctx.lineWidth = 1;
      ctx.stroke(cheek);
      stroke(ctx, [[x + 24, bottom - 59], [x + 89, foot - 18]], `${design.rim}26`, 1);
    }
  } else {
    for (const x of [left + width * .26, right - width * .23]) {
      const upright = path([[x - 12, top + 7], [x + 7, top - 6], [x + 23, top - 6],
        [x + 22, bottom + 22], [x - 1, bottom + 31], [x - 12, bottom + 17]]);
      fill(ctx, upright, wood);
      stroke(ctx, [[x - 12, top + 7], [x + 7, top - 6], [x + 23, top - 6]], `${design.rim}88`, 1.2);
    }
    fill(ctx, path([[right - 21, bottom - 83], [right - 5, bottom - 79], [right + 49, foot - 6],
      [right + 16, foot - 9], [right - 37, bottom - 47]]), edge);
    stroke(ctx, [[right - 5, bottom - 79], [right + 49, foot - 6]], `${design.rim}59`, 1.1);
  }

  for (const x of seats) {
    const face = softPath([[x - 10, bottom - 9], [x + 19, bottom - 9], [x + 26, foot],
      [x + 9, foot + 6], [x - 33, foot + 6]], .19);
    fill(ctx, face, wood);
    fill(ctx, path([[x + 19, bottom - 9], [x + 27, bottom - 15], [x + 35, foot - 7],
      [x + 26, foot], [x + 9, foot + 6], [x + 9, foot + 12], [x - 33, foot + 12], [x - 33, foot + 6], [x + 9, foot + 6]]), edge);
    ctx.strokeStyle = rim;
    ctx.lineWidth = 1.13;
    ctx.stroke(face);
    stroke(ctx, [[x - 5, bottom + 10], [x - 17, foot - 3], [x - 11, foot + 2]], `${design.rim}29`, 1.2);
  }

  if (design.sheet === 'stack' || design.sheet === 'clips') {
    const second = new Path2D();
    second.moveTo(left + 11, top + 9);
    second.lineTo(right + 11, top + 9);
    second.quadraticCurveTo(right + 8, bottom - 57, right + 16, bottom + 9);
    second.lineTo(left + 14, bottom + 9);
    second.quadraticCurveTo(left + 21, bottom - 56, left + 11, top + 9);
    fill(ctx, second, design.sheet === 'stack' ? '#535b74' : '#4f3d59');
    stroke(ctx, [[left + 14, bottom + 9], [right + 16, bottom + 9], [right + 12, bottom - 35]], `${design.rim}69`, 1);
  }

  const fold = design.sheet === 'fold' ? 38 : design.sheet === 'stack' ? 23 : 31;
  const sheet = new Path2D();
  sheet.moveTo(left + 4, top + 1);
  sheet.quadraticCurveTo(left + width * .48, top - 3, right - 4, top + 1);
  sheet.quadraticCurveTo(right - 6, top + 36, right - 1, bottom - fold - 2);
  sheet.quadraticCurveTo(right - 14, bottom - fold * .29, right - fold, bottom);
  sheet.quadraticCurveTo(left + width * .41, bottom + 3, left + 2, bottom);
  sheet.quadraticCurveTo(left + 6, top + 75, left + 4, top + 1);
  sheet.closePath();
  ctx.save();
  ctx.translate(4, 8);
  fill(ctx, sheet, '#0c0717b0');
  ctx.restore();
  fill(ctx, sheet, gradient(ctx, [left + 58, top - 11], [right - 18, bottom + 29], design.paper));
  ctx.save();
  ctx.clip(sheet);
  pool(ctx, left + width * .24, top + 51, width * .64, 184, `${design.rim}28`, -.25);
  const lifted = gradient(ctx, [right - 48, bottom - 49], [right, bottom - 5], ['#1b112300', '#160d2d65']);
  fill(ctx, path([[right - 105, bottom], [right, bottom - 100], [right, bottom]]), lifted);
  ctx.restore();
  ctx.strokeStyle = gradient(ctx, [left, top + 29], [right, bottom], [`${design.rim}b5`, `${design.rim}4c`, '#8b6b9b3f']);
  ctx.lineWidth = 1.28;
  ctx.stroke(sheet);
  stroke(ctx, [[left + 4, top + 2], [left + width * .27, top], [left + width * .44, top - 1]], `${design.rim}9e`);
  const turnover = new Path2D();
  turnover.moveTo(right - fold, bottom);
  turnover.quadraticCurveTo(right - fold * .81, bottom - fold * .59, right - fold * .43, bottom - fold * .65);
  turnover.quadraticCurveTo(right - 8, bottom - fold * .70, right - 1, bottom - fold - 2);
  turnover.quadraticCurveTo(right - 14, bottom - fold * .29, right - fold, bottom);
  fill(ctx, turnover, gradient(ctx, [right - fold, bottom], [right, bottom - fold], [design.paper[1], design.board[0], design.paper[2]]));
  ctx.strokeStyle = `${design.rim}77`;
  ctx.lineWidth = .95;
  ctx.stroke(turnover);

  if (design.sheet === 'clips') {
    for (const x of [left + width * .26 - 12, right - width * .23 - 12]) {
      fill(ctx, rounded(x + 2, top - 2, 26, 19, 4), '#190f22a6');
      fill(ctx, rounded(x, top - 5, 26, 17, 4), gradient(ctx, [x, top - 9], [x + 12, top + 7], ['#887093', '#4c3a5b', '#33263d']));
      stroke(ctx, [[x + 4, top - 4], [x + 21, top - 4]], '#d5b7e27b');
    }
  }

  for (const x of seats) {
    const leftLip = x - (design.stand === 'sides' ? 19 : 10);
    const rightLip = x + (design.stand === 'sides' ? 30 : 24);
    const catchLip = softPath([[leftLip - 4, bottom], [leftLip + 6, bottom - 7], [rightLip, bottom - 7],
      [rightLip + 7, bottom], [rightLip + 5, bottom + 12], [leftLip, bottom + 12]], .18);
    fill(ctx, catchLip, gradient(ctx, [leftLip, bottom - 7], [rightLip, bottom + 12], [design.board[0], design.board[1], '#24192f']));
    ctx.strokeStyle = rim;
    ctx.lineWidth = 1.05;
    ctx.stroke(catchLip);
  }
}

export function paintDesk(canvas, design) {
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  wall(ctx, design);
  desk(ctx, design);
  stand(ctx, design);
  const vignette = ctx.createRadialGradient(680, 395, 310, 735, 405, 900);
  vignette.addColorStop(0, '#09051000');
  vignette.addColorStop(1, '#06040b88');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, width, height);
}
