export const width = 1440;
export const height = 810;

export const desks = [
  {
    id: 'window', title: 'Послание у окна',
    origin: [1085, 937], horizon: 130, vanish: [-2380, 2505], extent: [1.09, .82], depth: 85, round: .13,
    wall: ['#0a0711', '#171221', '#0b0a16'],
    top: ['#33283f', '#221a30', '#161020'], edge: ['#2d2339', '#100d16'], rim: '#a384bc',
    board: ['#62506b', '#3b2b47', '#201527'], paper: ['#51415e', '#372b46', '#292034'],
    pose: { scale: .68, x: -130, y: -42 }, ink: [989, 607], bounds: [272, 150, 901, 542], stand: 'easel', sheet: 'fold', city: true,
  },
  {
    id: 'drafting', title: 'Лунный черновик',
    origin: [286, 996], horizon: 99, vanish: [-2010, 2600], extent: [.98, 1.12], depth: 115, round: .22,
    wall: ['#0a0c17', '#191b32', '#0c0d1a'],
    top: ['#363950', '#22263f', '#19172a'], edge: ['#282b47', '#0f1020'], rim: '#9fafd8',
    board: ['#505477', '#30344f', '#231c30'], paper: ['#414960', '#354058', '#283145'],
    pose: { scale: .76, x: 106, y: -14 }, ink: [369, 642], bounds: [475, 174, 1189, 535], stand: 'wedge', sheet: 'stack', city: false,
  },
  {
    id: 'archive', title: 'Открытый том',
    origin: [1130, 980], horizon: 142, vanish: [-2540, 2310], extent: [1.01, .93], depth: 99, round: .19,
    wall: ['#110a17', '#25182c', '#0d0915'],
    top: ['#3c2b40', '#302039', '#211728'], edge: ['#38263e', '#140e1b'], rim: '#c097cd',
    board: ['#674b66', '#432f4e', '#281c33'], paper: ['#53465e', '#40344e', '#302641'],
    pose: { scale: .64, x: 210, y: -4 }, ink: [555, 629], bounds: [654, 208, 1235, 532], stand: 'cradle', sheet: 'book', city: false,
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
  ctx.fillStyle = gradient(ctx, [150, 0], [1180, 667], design.wall);
  ctx.fillRect(0, 0, width, height);
  if (design.city) {
    const opening = new Path2D();
    opening.moveTo(963, 499);
    opening.lineTo(963, 191);
    opening.bezierCurveTo(963, 101, 1045, 58, 1135, 58);
    opening.bezierCurveTo(1222, 58, 1312, 106, 1312, 191);
    opening.lineTo(1312, 499);
    opening.closePath();
    ctx.save();
    ctx.clip(opening);
    fill(ctx, opening, gradient(ctx, [1040, 86], [1234, 481], ['#15152a', '#211b32', '#382846']));
    pool(ctx, 1035, 252, 327, 273, '#69639452', -.18);
    const blocks = [[962, 351, 18], [986, 371, 42], [1036, 335, 37], [1083, 354, 24], [1115, 317, 40],
      [1163, 345, 46], [1218, 325, 32], [1258, 355, 24], [1289, 338, 44]];
    const distant = gradient(ctx, [1000, 320], [1200, 497], ['#211b359c', '#130f24d9']);
    ctx.fillStyle = distant;
    for (const [x, y, w] of blocks) ctx.fillRect(x, y, w, 177);
    fill(ctx, path([[1036, 335], [1055, 321], [1073, 335]]), '#211b35');
    fill(ctx, path([[1115, 317], [1135, 300], [1155, 317]]), '#211b35');
    ctx.fillStyle = '#0b091ad9';
    for (const [x, y, w] of [[964, 403, 82], [1066, 418, 69], [1159, 397, 31], [1200, 423, 61], [1268, 385, 44]]) ctx.fillRect(x, y, w, 171);
    for (const [x, y, size] of [[1006, 198, 2.4], [1056, 131, 1.1], [1146, 214, 1.3], [1231, 153, 2.8], [1264, 222, 1.2], [1191, 265, 1]]) {
      pool(ctx, x, y, 13 * size, 10 * size, '#b99bea34');
      fill(ctx, path([[x, y - size * 1.7], [x + size * .3, y], [x, y + size * 1.4], [x - size * .35, y]]), '#d2baefa7');
    }
    stroke(ctx, [[1136, 58], [1136, 499]], '#131024b6', 8);
    stroke(ctx, [[964, 284], [1311, 284]], '#131024b6', 7);
    stroke(ctx, [[1138, 63], [1138, 485]], '#806a9b36', 1);
    ctx.restore();
    ctx.strokeStyle = gradient(ctx, [961, 103], [1296, 493], ['#baa2dc3c', '#78629728', '#28203b63']);
    ctx.lineWidth = 2.4;
    ctx.stroke(opening);
    pool(ctx, 431, 302, 490, 342, '#6d4c952a', -.25);
  } else if (design.sheet === 'stack') {
    pool(ctx, 353, 243, 536, 405, '#536aab60', -.23);
    const curtain = new Path2D();
    curtain.moveTo(0, 0);
    curtain.lineTo(298, 0);
    curtain.bezierCurveTo(277, 134, 173, 192, 197, 313);
    curtain.bezierCurveTo(206, 378, 243, 460, 157, 552);
    curtain.lineTo(0, 606);
    curtain.closePath();
    fill(ctx, curtain, gradient(ctx, [15, 125], [279, 366], ['#0c0b19', '#141324', '#26233e76']));
    const seam = new Path2D();
    seam.moveTo(295, 0);
    seam.bezierCurveTo(271, 134, 165, 201, 194, 319);
    seam.bezierCurveTo(210, 402, 221, 483, 151, 546);
    ctx.strokeStyle = gradient(ctx, [221, 19], [176, 514], ['#918aaf0b', '#a6a0d449', '#4b446f06']);
    ctx.lineWidth = 1.2;
    ctx.stroke(seam);
    pool(ctx, 1026, 317, 491, 374, '#61457829', .15);
  } else {
    pool(ctx, 861, 325, 571, 406, '#80629959', -.13);
    const alcove = new Path2D();
    alcove.moveTo(198, 538);
    alcove.lineTo(198, 158);
    alcove.bezierCurveTo(204, 65, 292, 14, 404, 12);
    alcove.bezierCurveTo(523, 11, 606, 71, 613, 158);
    alcove.lineTo(613, 539);
    fill(ctx, alcove, gradient(ctx, [236, 68], [568, 487], ['#1e1227', '#1b1124', '#100b17']));
    ctx.strokeStyle = gradient(ctx, [233, 88], [581, 511], ['#7e5c9338', '#5f466b22', '#2014260b']);
    ctx.lineWidth = 2;
    ctx.stroke(alcove);
    for (const [y, a] of [[230, '2a'], [321, '22'], [409, '16']]) {
      stroke(ctx, [[214, y], [589, y]], '#704f82' + a, 1.2);
      stroke(ctx, [[214, y + 5], [589, y + 5]], '#0e081a8a', 3);
    }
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
  if (design.stand === 'cradle') {
    stroke(ctx, front.map(point => drop(point, 43)), `${design.rim}37`, 1.55);
    stroke(ctx, front.map(point => drop(point, 53)), '#0f0917a8', 2);
  }

  const surface = path(corners.flat());
  fill(ctx, surface, gradient(ctx, [320, 477], [1160, 850], design.top));
  ctx.save();
  ctx.clip(surface);
  pool(ctx, 366, 564, 692, 275, `${design.rim}37`, -.16);
  pool(ctx, 1093, 629, 590, 254, '#10091fb5', .10);
  if (design.stand === 'wedge') {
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

function drawWood(ctx, design, outline, from, to) {
  fill(ctx, outline, gradient(ctx, from, to, design.board));
  ctx.strokeStyle = gradient(ctx, from, to, [`${design.rim}9b`, `${design.rim}3c`, '#51406030']);
  ctx.lineWidth = 1.15;
  ctx.stroke(outline);
}

function rest(ctx, design, x, y, w) {
  const ledge = softPath([[x - 3, y + 3], [x + 5, y - 7], [x + w - 1, y - 8], [x + w + 4, y - 2],
    [x + w - 1, y + 11], [x + 3, y + 13]], .22);
  drawWood(ctx, design, ledge, [x, y - 9], [x + w * .65, y + 13]);
  stroke(ctx, [[x + 6, y - 5], [x + w - 5, y - 6]], `${design.rim}75`, .95);
}

function easel(ctx, design) {
  const [left, top, right, bottom] = design.bounds;
  const center = (left + right) / 2;
  const foot = bottom + 71;
  for (const x of [center - 152, center + 134, center + 245]) pool(ctx, x + 13, foot - 6, 84, 18, '#05030ab5', .03);
  pool(ctx, center + 73, foot - 14, 288, 44, '#090511a9', -.015);
  const rear = new Path2D();
  rear.moveTo(center + 4, top + 96);
  rear.quadraticCurveTo(center + 40, top + 193, center + 256, foot - 32);
  rear.quadraticCurveTo(center + 267, foot - 19, center + 247, foot - 17);
  rear.bezierCurveTo(center + 163, foot - 48, center + 83, foot - 95, center - 2, top + 164);
  rear.closePath();
  drawWood(ctx, design, rear, [center, top + 112], [center + 258, foot - 10]);
  const spine = softPath([[center - 14, top - 18], [center + 6, top - 28], [center + 18, top - 23],
    [center + 14, bottom + 26], [center - 12, bottom + 23]], .13);
  drawWood(ctx, design, spine, [center - 22, top - 19], [center + 19, bottom + 10]);
  for (const direction of [-1, 1]) {
    const x = center + direction * 156;
    const leg = new Path2D();
    leg.moveTo(center + direction * 65, bottom - 59);
    leg.bezierCurveTo(center + direction * 86, bottom - 6, x, foot - 7, x + direction * 6, foot);
    leg.quadraticCurveTo(x - direction * 12, foot + 7, x - direction * 25, foot + 1);
    leg.bezierCurveTo(x - direction * 23, foot - 15, center + direction * 56, bottom - 9, center + direction * 40, bottom - 44);
    leg.closePath();
    drawWood(ctx, design, leg, [center - 90, bottom - 70], [x + 26, foot + 3]);
  }
}

function wedge(ctx, design) {
  const [left, , right, bottom] = design.bounds;
  const foot = bottom + 52;
  pool(ctx, (left + right) / 2 + 52, foot + 2, 371, 43, '#090511b1', .025);
  const seat = new Path2D();
  seat.moveTo(left + 50, bottom + 2);
  seat.bezierCurveTo(left + 143, bottom + 25, right - 129, bottom + 27, right - 36, bottom + 2);
  seat.quadraticCurveTo(right - 39, bottom + 35, right - 85, foot - 5);
  seat.bezierCurveTo(right - 227, foot - 3, left + 148, foot + 7, left + 82, foot - 1);
  seat.quadraticCurveTo(left + 53, foot - 5, left + 50, bottom + 2);
  seat.closePath();
  drawWood(ctx, design, seat, [left + 75, bottom + 5], [right - 54, foot + 13]);
  const flute = new Path2D();
  flute.moveTo(left + 92, foot - 13);
  flute.bezierCurveTo(left + 193, foot - 19, right - 166, foot - 18, right - 75, foot - 15);
  ctx.strokeStyle = gradient(ctx, [left + 85, foot - 11], [right - 70, foot - 18], ['#a497c660', '#5e57843b', '#493d5b17']);
  ctx.lineWidth = 1;
  ctx.stroke(flute);
  const kick = softPath([[right - 88, bottom - 107], [right - 68, bottom - 115], [right + 49, foot - 20],
    [right + 38, foot - 7], [right + 4, foot - 11], [right - 86, bottom - 53]], .16);
  drawWood(ctx, design, kick, [right - 93, bottom - 104], [right + 46, foot - 8]);
}

function paperSheet(ctx, design) {
  const [left, top, right, bottom] = design.bounds;
  const w = right - left;
  const stack = design.sheet === 'stack';
  const fold = stack ? 56 : 36;
  const sheet = new Path2D();
  if (stack) {
    sheet.moveTo(left + 33, top + 1);
    sheet.bezierCurveTo(left + 155, top - 3, right - 122, top + 2, right - 26, top + 2);
    sheet.quadraticCurveTo(right - 23, top + 34, right - 5, top + 56);
    sheet.lineTo(right - 4, bottom - fold);
    sheet.bezierCurveTo(right - 24, bottom - 23, right - 48, bottom - 5, right - fold - 16, bottom);
    sheet.bezierCurveTo(right - 225, bottom + 3, left + 169, bottom + 1, left + 3, bottom - 2);
    sheet.quadraticCurveTo(left + 9, top + 107, left + 6, top + 34);
    sheet.quadraticCurveTo(left + 21, top + 29, left + 33, top + 1);
  } else {
    sheet.moveTo(left + 11, top + 5);
    sheet.quadraticCurveTo(left + w * .48, top - 1, right - 18, top + 3);
    sheet.quadraticCurveTo(right - 4, top + 6, right - 6, top + 31);
    sheet.bezierCurveTo(right + 3, top + 104, right - 8, bottom - 85, right - 8, bottom - fold);
    sheet.quadraticCurveTo(right - 14, bottom - 19, right - fold, bottom - 2);
    sheet.quadraticCurveTo(left + w * .49, bottom + 4, left + 10, bottom - 4);
    sheet.quadraticCurveTo(left + 20, bottom - 38, left + 9, bottom - 51);
    sheet.quadraticCurveTo(left - 5, top + 88, left + 11, top + 5);
  }
  sheet.closePath();
  ctx.save();
  ctx.translate(stack ? -22 : 7, stack ? 10 : 6);
  if (stack) fill(ctx, sheet, gradient(ctx, [left, top], [right, bottom], ['#4a4c68', '#292943', '#212239']));
  else fill(ctx, sheet, '#0b0715b5');
  ctx.strokeStyle = stack ? `${design.rim}64` : '#151125';
  ctx.lineWidth = 1.05;
  ctx.stroke(sheet);
  ctx.restore();

  fill(ctx, sheet, gradient(ctx, [left + 48, top - 14], [right, bottom + 62], design.paper));
  ctx.save();
  ctx.clip(sheet);
  pool(ctx, left + w * .29, top + 82, w * .69, 243, `${design.rim}2b`, -.33);
  pool(ctx, right - 35, bottom - 8, w * .37, 96, '#170e275d', -.16);
  ctx.restore();
  ctx.strokeStyle = gradient(ctx, [left, top], [right, bottom], [`${design.rim}b5`, `${design.rim}5d`, '#503c6649']);
  ctx.lineWidth = 1.22;
  ctx.stroke(sheet);
  const paperFold = new Path2D();
  paperFold.moveTo(right - fold - (stack ? 15 : 0), bottom - 1);
  paperFold.quadraticCurveTo(right - fold + 4, bottom - fold + 9, right - 7, bottom - fold);
  paperFold.quadraticCurveTo(right - fold * .29, bottom - 14, right - fold - (stack ? 15 : 0), bottom - 1);
  fill(ctx, paperFold, gradient(ctx, [right - fold, bottom], [right, bottom - fold], [design.paper[1], design.board[0], design.paper[2]]));
  ctx.strokeStyle = `${design.rim}7e`;
  ctx.lineWidth = .93;
  ctx.stroke(paperFold);

  if (!stack) {
    const center = (left + right) / 2;
    const grip = softPath([[center - 32, top - 8], [center - 6, top - 16], [center + 32, top - 8],
      [center + 29, top + 11], [center - 29, top + 11]], .23);
    drawWood(ctx, design, grip, [center - 25, top - 14], [center + 28, top + 12]);
    stroke(ctx, [[center - 21, top - 7], [center + 18, top - 9]], '#c6a3d26b');
  }
  rest(ctx, design, stack ? left + 112 : left + 134, bottom, stack ? 52 : 42);
  rest(ctx, design, stack ? right - 165 : right - 181, bottom, stack ? 54 : 44);
}

function volume(ctx, design) {
  const [spine, top, right, bottom] = design.bounds;
  const left = 326;
  const foot = bottom + 60;
  pool(ctx, 824, foot, 494, 61, '#090512d5', .04);
  for (const x of [467, 1061]) {
    const cheek = new Path2D();
    cheek.moveTo(x + 11, bottom - 68);
    cheek.bezierCurveTo(x + 12, bottom - 19, x - 25, foot - 15, x - 40, foot - 8);
    cheek.quadraticCurveTo(x - 38, foot + 5, x - 10, foot + 5);
    cheek.bezierCurveTo(x + 3, foot - 1, x + 68, foot - 7, x + 59, bottom - 31);
    cheek.quadraticCurveTo(x + 56, bottom - 53, x + 11, bottom - 68);
    drawWood(ctx, design, cheek, [x - 18, bottom - 58], [x + 23, foot + 6]);
    stroke(ctx, [[x - 26, foot - 6], [x - 7, foot - 7], [x + 31, foot - 16]], `${design.rim}4a`);
  }

  const cover = new Path2D();
  cover.moveTo(left - 14, top + 35);
  cover.quadraticCurveTo(spine - 63, top - 35, spine, top + 24);
  cover.quadraticCurveTo(spine + 170, top - 36, right + 14, top + 6);
  cover.lineTo(right + 11, bottom + 7);
  cover.quadraticCurveTo(spine + 153, bottom - 19, spine + 4, bottom + 26);
  cover.quadraticCurveTo(spine - 81, bottom - 7, left - 11, bottom + 11);
  cover.closePath();
  fill(ctx, cover, gradient(ctx, [345, 219], [1148, 569], ['#483555', '#2e1c3a', '#211628']));
  ctx.strokeStyle = `${design.rim}65`;
  ctx.lineWidth = 1.5;
  ctx.stroke(cover);

  const leftPage = new Path2D();
  leftPage.moveTo(left, top + 23);
  leftPage.quadraticCurveTo(spine - 75, top - 18, spine, top + 17);
  leftPage.lineTo(spine, bottom + 12);
  leftPage.quadraticCurveTo(spine - 89, bottom - 18, left + 4, bottom + 1);
  leftPage.bezierCurveTo(left + 13, bottom - 91, left + 12, top + 96, left, top + 23);
  leftPage.closePath();
  fill(ctx, leftPage, gradient(ctx, [left + 26, top], [spine, bottom], ['#554560', '#4b4058', '#332743']));
  ctx.strokeStyle = `${design.rim}6b`;
  ctx.lineWidth = 1.1;
  ctx.stroke(leftPage);

  const rightPage = new Path2D();
  rightPage.moveTo(spine, top + 17);
  rightPage.bezierCurveTo(spine + 85, top - 1, right - 104, top - 12, right - 4, top + 1);
  rightPage.quadraticCurveTo(right - 9, bottom - 51, right, bottom - 10);
  rightPage.bezierCurveTo(right - 135, bottom - 26, spine + 54, bottom - 13, spine, bottom + 12);
  rightPage.closePath();
  fill(ctx, rightPage, gradient(ctx, [spine + 124, top - 22], [right - 48, bottom + 34], design.paper));
  ctx.strokeStyle = gradient(ctx, [spine, top], [right, bottom], [`${design.rim}9e`, `${design.rim}52`, '#6c4b7649']);
  ctx.lineWidth = 1.3;
  ctx.stroke(rightPage);
  ctx.save();
  ctx.clip(rightPage);
  const gutter = gradient(ctx, [spine, top], [spine + 51, top], ['#23152a9e', '#37274640', '#4e3b5900']);
  ctx.fillStyle = gutter;
  ctx.fillRect(spine, top - 3, 57, bottom - top + 26);
  pool(ctx, spine + 266, top + 111, 327, 210, `${design.rim}31`, -.27);
  ctx.restore();

  for (const offset of [6, 10, 14]) {
    const leaves = new Path2D();
    leaves.moveTo(spine + 4, bottom + 10 + offset);
    leaves.bezierCurveTo(spine + 148, bottom - 23 + offset, right - 100, bottom - 16 + offset, right + 3, bottom - 9 + offset);
    ctx.strokeStyle = `${design.rim}49`;
    ctx.lineWidth = .86;
    ctx.stroke(leaves);
  }
  stroke(ctx, [[spine + 1, top + 22], [spine + 1, bottom + 10]], '#2717299b', 1.1);
  rest(ctx, design, left + 109, bottom + 6, 51);
  rest(ctx, design, right - 183, bottom - 4, 56);
}

function stand(ctx, design) {
  if (design.sheet === 'book') {
    volume(ctx, design);
    return;
  }
  if (design.stand === 'easel') easel(ctx, design);
  else wedge(ctx, design);
  paperSheet(ctx, design);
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
