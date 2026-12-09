const artworkWidth = 1440;
const artworkHeight = 810;

export function inkStageLayout(width, height) {
  const portrait = width / height < .88;
  const scene = portrait
    ? { width: 685, height: 625, top: 0, inkX: 183, inkY: 445, wordX: 61, wordY: 210, propScale: 1.26 }
    : { width: 876, height: 570, top: -81, inkX: 153, inkY: 366, wordX: 156, wordY: 226, propScale: 1.12 };
  const scale = Math.min(width * (portrait ? .95 : .92) / scene.width, height * .88 / scene.height, 1.38);
  return { ...scene, portrait, scale, x: (width - scene.width * scale) / 2, y: (height - scene.height * scale) / 2 - scene.top * scale };
}

const wordAnchor = ({ x, y, wordX, wordY, scale }) => [x + wordX * scale, y + wordY * scale];
const reference = inkStageLayout(artworkWidth, artworkHeight);
const [artworkWordX, artworkWordY] = wordAnchor(reference);

export function inkDeskPlacement(width, height) {
  const stage = inkStageLayout(width, height);
  // The portrait composition sets the inkwell farther below the lettering. A closer crop keeps its base over the desk.
  const scale = stage.scale / reference.scale * (stage.portrait ? 1.42 : 1);
  const [wordX, wordY] = wordAnchor(stage);
  return {
    left: wordX - artworkWordX * scale,
    top: wordY - artworkWordY * scale,
    width: artworkWidth * scale,
    height: artworkHeight * scale,
  };
}
