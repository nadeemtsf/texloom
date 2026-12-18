// Geometry is in PDF points. Use displayed axes in the panel and the image's
// unrotated axes in graphicx, where the angle follows width and height.
export const units = { bp: 1, mm: 72 / 25.4, cm: 72 / 2.54, in: 72 };
export const quantize = n => Math.round(n * 1000);
const positive = n => Number.isFinite(n) && n >= 1 && n <= 14400;
const turned = angle => angle % 180 !== 0;
const clamp = (x, low, high) => Math.max(low, Math.min(high, x));

export function cornerSize({ width, height }, corner, dx, dy, locked = true) {
  const x = corner.includes('w') ? -dx : dx;
  const y = corner.includes('n') ? -dy : dy;
  if (!locked) return { width: clamp(width + x, 1, 14400), height: clamp(height + y, 1, 14400) };
  const k = clamp(
    1 + (x * width + y * height) / (width * width + height * height),
    1 / Math.min(width, height),
    14400 / Math.max(width, height)
  );
  return { width: width * k, height: height * k };
}

export class PictureAdjustment {
  constructor(target) {
    this.target = target;
    this.width = target.width;
    this.height = target.height;
    this.rotation = target.rotation;
    this.trim = target.trim.map(n => n / 1000);
    this.alignment = target.alignment;
    this.locked = true;
    this.natural = false;
    this.manualSize = false;
    this.replacement = null;
    this.sourceWidth = target.natural_width;
    this.sourceHeight = target.natural_height;
    this.resetAnchor();
  }
  resetAnchor() {
    this.left = this.target.x;
    this.top = this.target.y;
  }
  setSize(width, height, corner = 'se', start = this.target) {
    if (!positive(width) || !positive(height)) throw Error('Choose a size from 1 to 14,400 PDF points.');
    this.left = (start.left ?? start.x) + (corner.includes('w') ? start.width - width : 0);
    this.top = (start.top ?? start.y) + (corner.includes('n') ? start.height - height : 0);
    this.width = width;
    this.height = height;
    this.manualSize = true;
  }
  resize(axis, value) {
    const k = value / this[axis];
    const width = axis === 'width' ? value : this.locked ? this.width * k : this.width;
    const height = axis === 'height' ? value : this.locked ? this.height * k : this.height;
    this.setSize(width, height);
    if (!this.locked) this.natural = false;
  }
  scale(percent) {
    if (!Number.isFinite(percent) || percent <= 0) throw Error('Choose a positive percentage.');
    const { width, height } = this.target,
      k = percent / 100;
    const swap = turned(this.rotation - this.target.rotation);
    this.setSize((swap ? height : width) * k, (swap ? width : height) * k);
    this.natural = false;
  }
  turn(degrees) {
    if (![0, 90, 180, 270].includes(degrees)) throw Error('Choose a quarter turn.');
    if (turned(degrees - this.rotation)) [this.width, this.height] = [this.height, this.width];
    this.rotation = degrees;
    this.resetAnchor();
  }
  proportions() {
    const { sourceWidth: w, sourceHeight: h } = this;
    const [left, bottom, right, top] = this.trim;
    if (w && h && w > left + right && h > top + bottom) {
      const ratio = (w - left - right) / (h - top - bottom);
      this.setSize(this.width, turned(this.rotation) ? this.width * ratio : this.width / ratio);
    }
    // Removing the second constraint lets the engine recover the original
    // proportions even when file metadata did not give a usable estimate.
    this.locked = true;
    this.natural = true;
  }
  crop(values) {
    const [l, b, r, t] = values;
    if (
      values.length !== 4 ||
      values.some(n => !Number.isFinite(n) || n < 0 || n > 14400) ||
      (this.sourceWidth && l + r >= this.sourceWidth) ||
      (this.sourceHeight && b + t >= this.sourceHeight)
    ) {
      throw Error('Leave some of the original picture visible.');
    }
    const draft = Object.assign(Object.create(PictureAdjustment.prototype), this, { trim: values.slice() });
    draft.fitSource();
    Object.assign(this, draft);
  }
  replace(asset, width, height) {
    const [l, b, r, t] = this.trim;
    if (!(width > l + r && height > t + b)) throw Error('Reset crop before choosing this picture.');
    const draft = Object.assign(Object.create(PictureAdjustment.prototype), this, {
      sourceWidth: width,
      sourceHeight: height,
      replacement: asset,
    });
    draft.fitSource();
    Object.assign(this, draft);
  }
  fitSource() {
    if (this.natural) return this.proportions();
    if (this.manualSize) return;
    const t = this.target,
      [l, b, r, top] = this.trim;
    const cw = this.sourceWidth - l - r,
      ch = this.sourceHeight - b - top;
    if (!(cw > 0 && ch > 0)) return;
    let [w, h] = turned(t.rotation) ? [t.height, t.width] : [t.width, t.height];
    switch (t.sizing) {
      case 'fixed':
        break;
      case 'height':
        w = (h * cw) / ch;
        break;
      case 'width':
        h = (w * ch) / cw;
        break;
      case 'contain': {
        const scale = Math.min(w / cw, h / ch);
        w = scale * cw;
        h = scale * ch;
        break;
      }
      case 'scale': {
        const original = t.natural_width - (t.trim[0] + t.trim[2]) / 1000;
        if (original > 0) {
          const scale = w / original;
          w = scale * cw;
          h = scale * ch;
        }
        break;
      }
    }
    if (!positive(w) || !positive(h)) throw Error('Choose an exact size for this image first.');
    [this.width, this.height] = turned(this.rotation) ? [h, w] : [w, h];
  }
  // The paper offers an approximate horizontal preview. TeX determines
  // the actual paragraph width and float location on Apply.
  previewLeft(pageWidth) {
    if (!this.alignment || this.alignment === this.target.alignment) return this.left;
    const mid = pageWidth / 2;
    const margin = Math.min(pageWidth * 0.22, this.target.x, pageWidth - this.target.x - this.target.width);
    return this.alignment === 'c'
      ? mid - this.width / 2
      : this.alignment === 'l'
        ? margin
        : pageWidth - margin - this.width;
  }
  // Map the source-space crop into the unrotated CSS box. The outer layer
  // clips after rotation, so reset restores pixels outside the PDF's clip.
  previewRaster() {
    const [l, b, r, t] = this.trim,
      w = this.sourceWidth,
      h = this.sourceHeight;
    const cropW = w - l - r,
      cropH = h - b - t;
    if (!(cropW > 0 && cropH > 0)) throw Error('The picture dimensions are unavailable.');
    const x = (r - l) / (2 * cropW),
      y = (b - t) / (2 * cropH);
    const [dx, dy] = [
      [x, y],
      [y, -x],
      [-x, -y],
      [-y, x],
    ][this.rotation / 90];
    return {
      left: 50 + dx * 100,
      top: 50 + dy * 100,
      width: ((100 * w) / cropW) * (turned(this.rotation) ? this.height / this.width : 1),
      height: ((100 * h) / cropH) * (turned(this.rotation) ? this.width / this.height : 1),
      rotation: this.rotation,
    };
  }
  payload() {
    const { x, y, width, height, page, rotation, trim, alignment } = this.target;
    const edit = { target: { page, x, y, width, height } };
    const swap = turned(this.rotation - rotation);
    const [w, h] = turned(this.rotation) ? [this.height, this.width] : [this.width, this.height];
    if (!positive(w) || !positive(h)) throw Error('Invalid picture size.');
    const cropped = this.trim.some((value, i) => quantize(value) !== trim[i]);
    const needsFrame = this.target.sizing !== 'fixed' && (cropped || this.replacement);
    if (
      this.natural ||
      (this.manualSize &&
        (needsFrame ||
          quantize(this.width) !== quantize(swap ? height : width) ||
          quantize(this.height) !== quantize(swap ? width : height)))
    ) {
      edit.width = quantize(w);
      if (!this.natural) edit.height = quantize(h);
    }
    if (this.rotation !== rotation) edit.rotation = this.rotation;
    if (cropped) edit.trim = this.trim.map(quantize);
    if (this.alignment !== alignment) edit.alignment = this.alignment;
    if (this.replacement) edit.replacement = this.replacement;
    return edit;
  }
  get changed() {
    return Object.keys(this.payload()).length > 1;
  }
}
