import { CanvasTexture, SRGBColorSpace, PlaneGeometry } from 'three';

export const surfaceTiles = { display: [0, 0], keyboard: [1, 0], document: [0, 1], vent: [1, 1] };

export function tileGeometry(column, row) {
  const geometry = new PlaneGeometry(1, 1);
  const coordinates = geometry.attributes.uv;
  for (let index = 0; index < coordinates.count; index += 1) {
    coordinates.setXY(index, (column * 512 + 2 + coordinates.getX(index) * 508) / 1024, 1 - (row * 512 + 510 - coordinates.getY(index) * 508) / 1024);
  }
  return geometry;
}

export function createSurfaceAtlas() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 1024;
  const context = canvas.getContext('2d');
  const rect = (left, top, width, height, color) => { context.fillStyle = color; context.fillRect(left, top, width, height); };
  const text = (label, left, top, color, size = 14) => {
    context.fillStyle = color;
    context.font = `${size}px ui-monospace, monospace`;
    context.fillText(label, left, top);
  };
  const wallpaper = context.createLinearGradient(0, 0, 512, 512);
  wallpaper.addColorStop(0, '#335792'); wallpaper.addColorStop(.5, '#788bd1'); wallpaper.addColorStop(1, '#dbaeb6');
  context.fillStyle = wallpaper; context.fillRect(0, 0, 512, 512);
  rect(0, 0, 512, 26, '#b6c4df');
  text('DEVPORT', 14, 18, '#243248', 11);
  rect(22, 72, 28, 9, '#edc05d'); rect(22, 80, 49, 36, '#ffd77b');
  rect(22, 142, 28, 9, '#edc05d'); rect(22, 150, 49, 36, '#ffd77b');
  rect(104, 70, 377, 360, '#18232d');
  rect(104, 70, 377, 32, '#2d3948');
  text('Codex', 126, 92, '#dce4f8', 14);
  text('* Codex', 128, 147, '#c0d5cf', 28);
  text('Your project workspace', 128, 181, '#98a9b9', 13);
  rect(128, 222, 320, 1, '#36434e');
  text('> Describe a task', 128, 260, '#dbe4ef', 16);
  rect(128, 341, 320, 55, '#26333f');
  text('> _', 142, 373, '#b3d9c9', 17);
  rect(146, 459, 220, 40, '#d3d9ec');
  for (let index = 0; index < 5; index += 1) rect(156 + index * 42, 466, 26, 26, ['#7f99bd', '#edc05d', '#293744', '#bdafcf', '#9eacc2'][index]);

  context.save(); context.translate(512, 0);
  rect(0, 0, 512, 512, '#c5cddd');
  for (let row = 0; row < 5; row += 1) for (let column = 0; column < 14; column += 1) {
    const left = 17 + column * 34;
    const top = 28 + row * 88;
    rect(left, top, 29, 74, '#8b97af');
    rect(left, top, 29, 62, column === 0 && row === 0 ? '#a8b6e2' : '#f2f4fa');
    text(row === 0 ? String((column + 1) % 10) : ['QWERTYUIOP[]', 'ASDFGHJKL;', 'ZXCVBNM,./'][Math.min(2, row - 1)][column % 10], left + 8, top + 25, '#77849c', 12);
  }
  rect(135, 380, 205, 63, '#f5f6fa');
  context.restore();

  context.save(); context.translate(0, 512);
  rect(0, 0, 512, 512, '#faf7f0');
  rect(33, 40, 446, 3, '#b4a6c9');
  text('DEVPORT', 34, 31, '#6b6882', 13);
  text('WORK FILE', 34, 95, '#39445d', 25);
  for (let line = 0; line < 10; line += 1) {
    rect(35, 137 + line * 29, line % 3 === 2 ? 280 : 432, 2, '#d5d3d8');
    if (line % 3 === 0) rect(35, 128 + line * 29, 95, 4, '#9ea8c0');
  }
  context.strokeStyle = '#aa9bc0'; context.lineWidth = 2; context.strokeRect(351, 431, 125, 49);
  text('REVIEW', 368, 461, '#9283ac', 18);
  context.restore();

  context.save(); context.translate(512, 512);
  const panel = context.createLinearGradient(0, 0, 0, 512);
  panel.addColorStop(0, '#8390aa'); panel.addColorStop(.08, '#c8d1e2'); panel.addColorStop(.15, '#6d7f9e'); panel.addColorStop(1, '#8593ad');
  context.fillStyle = panel; context.fillRect(0, 0, 512, 512);
  rect(12, 28, 488, 455, '#29364e');
  for (let row = 0; row < 10; row += 1) for (let column = 0; column < 22; column += 1) {
    rect(23 + column * 21, 40 + row * 43, 10, 29, '#101d33');
    rect(23 + column * 21, 69 + row * 43, 10, 2, '#536681');
  }
  context.restore();
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}
