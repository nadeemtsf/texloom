import { PictureAdjustment, cornerSize, units } from './picture-adjustment.js';

const number = (label, name, min = 0) =>
  '<label>' +
  label +
  '<input data-part="' +
  name +
  '" type="number" min="' +
  min +
  '" step="any" required></label>';
const panelMarkup = [
  '<header><strong>Picture</strong><button type="button" data-part="cancel" title="Cancel (Esc)" aria-label="Cancel picture editing">×</button></header>',
  '<div data-part="name"></div>',
  '<div class="picture-row"><label>Units<select data-part="unit"><option>cm</option><option>mm</option><option>in</option><option>bp</option></select></label>',
  number('Width', 'width', 0.001),
  number('Height', 'height', 0.001),
  '</div>',
  '<label class="picture-check"><input data-part="lock" type="checkbox" checked> Lock proportions</label>',
  '<div class="picture-row">',
  number('Size (%)', 'percent', 0.001),
  '<button data-part="natural" type="button">Original proportions</button></div>',
  '<div class="picture-row"><label>Rotation<select data-part="angle" title="Rotate left (R)"><option value="0">0°</option><option value="90">90° left</option><option value="180">180°</option><option value="270">90° right</option></select></label>',
  '<label>Alignment<select data-part="align"><option value="">From source</option><option value="l">Left</option><option value="c">Center</option><option value="r">Right</option></select></label></div>',
  '<details data-part="crop"><summary>Crop (PDF points)</summary><div class="picture-row">',
  number('Left', 'left'),
  number('Right', 'right'),
  '</div><div class="picture-row">',
  number('Top', 'top'),
  number('Bottom', 'bottom'),
  '</div>',
  '<button data-part="uncrop" type="button">Reset crop</button></details>',
  '<button data-part="replace" type="button" title="Choose a PNG or JPEG (P)">Replace this picture…</button>',
  '<p data-part="hint"></p><p data-part="message" role="status" aria-live="polite"></p>',
  '<footer><button type="button" data-part="discard">Cancel</button><button type="submit" class="primary" data-part="apply">Apply</button></footer>',
].join('');

const corners = ['nw', 'ne', 'se', 'sw'];
const margins = ['left', 'bottom', 'right', 'top'];
const round = n => Number(n.toFixed(3));
const box = ({ page, x, y, width, height }) => ({ page, x, y, width, height });

// The panel and every hit target belong to a specific verified view. While
// adjusting it only changes CSS and an isolated copy of the selected raster.
export class PictureEditor {
  constructor({
    document,
    eventWindow,
    getSession,
    ready,
    identity,
    invoke,
    open,
    commit,
    clearSelection,
    notify,
    cancelCompile,
  }) {
    Object.assign(this, {
      document,
      eventWindow,
      getSession,
      ready,
      identity,
      invoke,
      open,
      commit,
      clearSelection,
      notify,
      cancelCompile,
    });
    this.hits = [];
    // The immutable PDF view survives Save, zoom and focus transitions. Share
    // discovery across those transitions, never the live DOM or authority.
    this.discovery = new WeakMap();
    this.context = null;
    this.selection = null;
    this.pending = false;
    this.outside = event => {
      if (
        !this.selection ||
        this.pending ||
        this.panel.contains(event.target) ||
        this.selection.node.contains(event.target) ||
        event.target.closest?.('.picture-handle')
      )
        return;
      this.dismiss(false);
    };
    this.escape = event => {
      if (!this.selection || event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (this.pending) {
        const context = this.selection.hit.context;
        this.selection.cancelled = true;
        if (this.committing && this.owns(context)) this.cancelCompile();
        return;
      }
      this.dismiss(true);
    };
  }
  owns(context) {
    const s = this.getSession();
    return (
      !!context &&
      context === this.context &&
      s.client === context.client &&
      s.view === context.view &&
      s.result?.build_id === context.buildId &&
      this.identity() === context.identity
    );
  }
  sync() {
    if (this.pending) return;
    const s = this.getSession(),
      main = s.project?.main;
    const source = s.sources?.[main];
    if (this.reveal && (this.reveal.client !== s.client || this.reveal.source !== source)) this.reveal = null;
    if (!main || !s.view || !source?.includes('\\includegraphics') || !this.ready()) {
      if (this.context) this.clear();
      return;
    }
    if (this.owns(this.context)) return;
    this.clear();
    const context = {
      client: s.client,
      view: s.view,
      buildId: s.result.build_id,
      main,
      identity: this.identity(),
      source,
      sources: { ...s.sources },
    };
    this.context = context;
    this.attach(context);
  }
  targets(context) {
    const { view, client, buildId, main, identity, sources } = context;
    const prior = this.discovery.get(view);
    if (prior && prior.client === client && prior.buildId === buildId && prior.identity === identity) {
      return prior.reply;
    }
    const reply = this.invoke('picture_targets', { buildId, project: { main, sources } });
    this.discovery.set(view, { client, buildId, identity, reply });
    return reply;
  }
  async attach(context) {
    try {
      const reply = await this.targets(context);
      if (!this.owns(context) || !this.ready() || reply.build_id !== context.buildId) return;
      for (const target of reply.pictures) this.hit(context, target);
      if (reply.pictures.length && !this.hits.length) {
        this.notify('Picture editing unavailable for this page layout. Use the source editor.');
      }
      const prior = this.reveal;
      this.reveal = null;
      if (prior && prior.client === context.client && prior.source === context.source) {
        const hit = this.hits.find(h => h.target.control === prior.control);
        if (hit) {
          await context.view.ensurePage?.(hit.target.page);
          if (!this.owns(context) || !this.ready()) return;
          hit.node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          this.select(hit);
        }
      }
    } catch (error) {
      if (this.owns(context)) {
        this.discovery.delete(context.view);
        this.notify('Picture editing unavailable. ' + (error?.message || String(error)));
      }
    }
  }
  hit(context, target) {
    const page = context.view.pages[target.page - 1],
      shell = page?.shell;
    // Long documents have a separate restriction on legacy object movement.
    // The page's PDF transform, not that tool, determines picture coordinates.
    if (!shell || !page.pictureCoordinates) return;
    const w = Number(shell.dataset.pdfWidth),
      h = Number(shell.dataset.pdfHeight);
    if (
      !(
        w > 0 &&
        h > 0 &&
        target.x >= -0.02 &&
        target.y >= -0.02 &&
        target.x + target.width <= w + 0.02 &&
        target.y + target.height <= h + 0.02
      )
    )
      return;
    const node = this.document.createElement('button');
    node.type = 'button';
    node.className = 'picture-hit';
    node.dataset.control = target.control;
    node.setAttribute(
      'aria-label',
      'Edit picture ' + target.asset + ', page ' + target.page + ', source line ' + target.line
    );
    node.setAttribute('aria-expanded', 'false');
    node.setAttribute('aria-keyshortcuts', 'Enter Shift+F10 R C P Plus -');
    node.title = 'Edit picture (Enter or Shift+F10)';
    Object.assign(node.style, {
      left: (target.x / w) * 100 + '%',
      top: (target.y / h) * 100 + '%',
      width: (target.width / w) * 100 + '%',
      height: (target.height / h) * 100 + '%',
    });
    const hit = { target, node, shell, context, w, h };
    node.onpointerdown = event => event.stopPropagation();
    node.onclick = event => {
      event.stopPropagation();
      this.select(hit);
    };
    node.oncontextmenu = event => {
      event.preventDefault();
      event.stopPropagation();
      this.select(hit, true);
    };
    node.onkeydown = event => this.keydown(hit, event);
    shell.append(node);
    this.hits.push(hit);
  }
  keydown(hit, event) {
    if (
      event.isComposing ||
      event.defaultPrevented ||
      this.pending ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey
    )
      return;
    const key = event.key.toLowerCase();
    if (
      !['enter', ' ', 'contextmenu', 'r', 'p', 'c', '+', '=', '-'].includes(key) &&
      !(event.shiftKey && key === 'f10')
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat && !['+', '=', '-'].includes(key)) return;
    this.select(hit);
    if (this.selection?.hit !== hit) return;
    if (key === 'r') this.change(m => m.turn((m.rotation + 90) % 360));
    else if (key === 'p') this.replace();
    else if (key === 'c') {
      this.parts.crop.open = true;
      if (this.parts.left.disabled) this.selection.focusCrop = true;
      else this.parts.left.focus();
    } else if (['+', '=', '-'].includes(key))
      this.change(m => m.resize('width', m.width * (key === '-' ? 0.95 : 1.05)));
    else this.parts.width.focus();
  }
  select(hit, focus = false) {
    if (this.pending || !this.owns(hit.context) || !this.ready()) return;
    if (this.selection?.hit !== hit) {
      this.dismiss(false);
      this.clearSelection();
      const { node, target, shell } = hit;
      const model = new PictureAdjustment(target);
      this.selection = { hit, node, model };
      node.setAttribute('aria-expanded', 'true');
      node.setAttribute('aria-controls', 'picture-controls');
      this.createPanel();
      this.createPreview(shell);
      this.loadOriginal(this.selection);
      this.document.addEventListener('pointerdown', this.outside, true);
      this.eventWindow.addEventListener('keydown', this.escape, true);
      this.refresh();
    }
    (focus ? this.parts.width : hit.node).focus({ preventScroll: true });
  }
  createPanel() {
    const panel = this.document.createElement('form');
    panel.id = 'picture-controls';
    panel.className = 'picture-panel';
    panel.setAttribute('aria-label', 'Edit selected picture');
    panel.innerHTML = panelMarkup;
    const p = (this.parts = Object.fromEntries(
      Array.from(panel.querySelectorAll('[data-part]'), e => [e.dataset.part, e])
    ));
    const { model, node } = this.selection;
    const target = model.target;
    p.name.textContent = target.asset + ' · line ' + target.line;
    p.align.disabled = !target.can_align;
    p.hint.textContent =
      (target.figure
        ? 'LaTeX chooses the figure’s final position. '
        : !target.can_align
          ? 'Alignment needs a separate paragraph. '
          : '') +
      'Alignment is approximate until Apply. On the picture, use + or − to resize, R to rotate, C to crop, P to replace or Esc to cancel.';
    for (const axis of ['width', 'height'])
      p[axis].oninput = () =>
        this.change(m => m.resize(axis, p[axis].valueAsNumber * units[p.unit.value]), axis);
    p.unit.onchange = () => this.refresh();
    p.percent.oninput = () => this.change(m => m.scale(p.percent.valueAsNumber), 'percent');
    p.lock.onchange = () =>
      this.change(m => {
        m.locked = p.lock.checked;
        if (!m.locked) m.natural = false;
      });
    p.natural.onclick = () => this.change(m => m.proportions());
    p.angle.onchange = () => this.change(m => m.turn(Number(p.angle.value)));
    p.align.onchange = () =>
      this.change(m => {
        m.alignment = p.align.value;
      });
    for (const side of margins)
      p[side].oninput = () => this.change(m => m.crop(margins.map(k => p[k].valueAsNumber)), side);
    p.uncrop.onclick = () => this.change(m => m.crop([0, 0, 0, 0]));
    p.replace.onclick = () => this.replace();
    p.discard.onclick = p.cancel.onclick = () => this.dismiss(true);
    panel.onsubmit = event => {
      event.preventDefault();
      this.apply();
    };
    panel.onkeydown = event => event.stopPropagation();
    this.panel = panel;
    this.document.body.append(panel);
    const rect = node.getBoundingClientRect();
    const edge = rect.left > this.eventWindow.innerWidth - rect.right ? 'left' : 'right';
    panel.style[edge] = '12px';
  }
  createPreview(shell) {
    const layer = this.document.createElement('div');
    layer.className = 'picture-preview';
    const ghost = this.document.createElement('canvas');
    ghost.setAttribute('aria-hidden', 'true');
    const { node, hit } = this.selection;
    const pdf = shell.querySelector('canvas');
    if (pdf?.width && pdf?.height) {
      const r = pdf.getBoundingClientRect(),
        b = node.getBoundingClientRect();
      const sx = pdf.width / r.width,
        sy = pdf.height / r.height;
      ghost.width = Math.max(1, Math.min(2048, Math.round(b.width * sx)));
      ghost.height = Math.max(1, Math.min(2048, Math.round(b.height * sy)));
      ghost
        .getContext('2d')
        ?.drawImage(
          pdf,
          (b.left - r.left) * sx,
          (b.top - r.top) * sy,
          b.width * sx,
          b.height * sy,
          0,
          0,
          ghost.width,
          ghost.height
        );
    }
    this.ghost = ghost;
    const clip = this.document.createElement('div');
    clip.className = 'picture-clip';
    clip.append(ghost);
    layer.append(clip);
    for (const corner of corners) {
      const handle = this.document.createElement('span');
      handle.className = 'picture-handle';
      handle.dataset.corner = corner;
      handle.setAttribute('aria-hidden', 'true');
      handle.onpointerdown = e => this.drag(e, handle, corner, hit);
      layer.append(handle);
    }
    this.layer = layer;
    shell.append(layer);
  }
  async raster(context, asset) {
    const result = await this.invoke('picture_raster', { buildId: context.buildId, asset });
    if (result.asset !== asset || result.build_id !== context.buildId) throw Error('The picture changed.');
    const image = this.document.createElement('img');
    image.src = 'data:image/' + (result.data.startsWith('iVBOR') ? 'png' : 'jpeg') + ';base64,' + result.data;
    await image.decode();
    return { image, width: result.width, height: result.height };
  }
  drawRaster(selection, { image }) {
    const scale = Math.min(1, 2048 / Math.max(image.naturalWidth, image.naturalHeight));
    this.ghost.width = Math.max(1, Math.round(image.naturalWidth * scale));
    this.ghost.height = Math.max(1, Math.round(image.naturalHeight * scale));
    this.ghost.getContext('2d').drawImage(image, 0, 0, this.ghost.width, this.ghost.height);
    selection.fullImage = true;
  }
  async loadOriginal(selection) {
    const { context, target } = selection.hit;
    try {
      const raster = await this.raster(context, target.asset);
      if (this.selection !== selection || !this.owns(context) || selection.model.replacement) return;
      this.drawRaster(selection, raster);
      if (!this.pending) {
        this.refresh();
        if (selection.focusCrop && this.document.activeElement === selection.node && this.parts.crop.open) {
          this.parts.left.focus();
        }
      }
    } catch {
      if (this.selection === selection && !selection.model.replacement) {
        selection.previewError = 'Original pixels unavailable. Choose another picture to change the crop.';
        if (!this.pending) this.refresh();
      }
    }
  }
  drag(event, handle, corner, hit) {
    if (event.button !== 0 || this.pending || !this.owns(hit.context)) return;
    event.preventDefault();
    event.stopPropagation();
    const { clientX, clientY, pointerId } = event;
    const start = { ...this.selection.model };
    const scale = hit.shell.getBoundingClientRect().width / hit.w;
    if (!(scale > 0)) return;
    handle.setPointerCapture(pointerId);
    handle.onpointermove = e => {
      if (e.pointerId !== pointerId || !this.owns(hit.context)) return;
      const { width, height } = cornerSize(
        start,
        corner,
        (e.clientX - clientX) / scale,
        (e.clientY - clientY) / scale,
        start.locked
      );
      this.change(m => m.setSize(width, height, corner, start));
    };
    const finish = e => {
      if (e.pointerId !== pointerId) return;
      handle.onpointermove = handle.onpointerup = handle.onpointercancel = handle.onlostpointercapture = null;
      if (e.type !== 'pointerup') this.change(m => Object.assign(m, start));
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
    };
    handle.onpointerup = handle.onpointercancel = handle.onlostpointercapture = finish;
  }
  change(update, editing) {
    if (this.pending || !this.selection) return;
    try {
      update(this.selection.model);
      this.selection.invalid = null;
      this.refresh(editing);
    } catch (error) {
      this.selection.invalid = error.message;
      this.parts.message.textContent = error.message;
      this.parts.apply.disabled = true;
    }
  }
  refresh(editing) {
    const { model: m, hit } = this.selection,
      p = this.parts,
      factor = units[p.unit.value];
    const values = {
      width: round(m.width / factor),
      height: round(m.height / factor),
      percent: round(
        (100 * m.width) / ((m.rotation - m.target.rotation) % 180 ? m.target.height : m.target.width)
      ),
    };
    margins.forEach((key, i) => {
      values[key] = m.trim[i];
    });
    if (!this.selection.invalid) {
      for (const [key, value] of Object.entries(values)) if (key !== editing) p[key].value = String(value);
    }
    p.lock.checked = m.locked;
    p.angle.value = String(m.rotation);
    p.align.value = m.alignment;
    const waiting = !this.selection.fullImage;
    for (const key of [...margins, 'uncrop']) p[key].disabled = waiting;
    p.message.textContent =
      this.selection.invalid ||
      (m.replacement
        ? 'Replacement staged. Apply to verify it.'
        : this.selection.previewError || (m.changed ? 'Preview only. Apply to verify.' : ''));
    p.apply.disabled = !!this.selection.invalid || !m.changed || this.pending;
    const style = this.layer.style;
    style.width = (m.width / hit.w) * 100 + '%';
    style.height = (m.height / hit.h) * 100 + '%';
    style.top = (m.top / hit.h) * 100 + '%';
    style.left = (m.previewLeft(hit.w) / hit.w) * 100 + '%';
    const delta = m.rotation - m.target.rotation;
    this.ghost.hidden = !m.changed;
    const raster = waiting
      ? {
          left: 50,
          top: 50,
          rotation: delta,
          width: delta % 180 ? (m.height / m.width) * 100 : 100,
          height: delta % 180 ? (m.width / m.height) * 100 : 100,
        }
      : m.previewRaster();
    Object.assign(this.ghost.style, {
      transform: 'translate(-50%,-50%) rotate(' + -raster.rotation + 'deg)',
      left: raster.left + '%',
      top: raster.top + '%',
      width: raster.width + '%',
      height: raster.height + '%',
    });
    hit.node.classList.toggle('picture-adjusting', m.changed);
    this.layer.dataset.align = m.alignment;
  }
  busy(value) {
    this.pending = value;
    for (const el of this.panel.elements) el.disabled = value;
    this.panel.setAttribute('aria-busy', String(value));
    if (!value) {
      this.parts.align.disabled = !this.selection.model.target.can_align;
      this.refresh();
    }
  }
  async replace() {
    if (this.pending || !this.selection) return;
    const selected = this.selection,
      { context } = selected.hit;
    this.busy(true);
    let failure;
    try {
      const path = await this.open({
        multiple: false,
        title: 'Replace this picture',
        filters: [{ name: 'Raster image', extensions: ['png', 'jpg', 'jpeg'] }],
      });
      if (typeof path !== 'string' || selected.cancelled || !this.owns(context) || !this.ready()) return;
      const s = this.getSession();
      const image = await this.invoke('import_image', {
        projectId: s.project.id,
        revision: s.revision,
        path,
      });
      if (selected.cancelled || !this.owns(context) || !this.ready()) return;
      const raster = await this.raster(context, image.asset);
      if (!selected.cancelled && this.owns(context) && this.ready() && this.selection === selected) {
        selected.model.replace(image.asset, raster.width, raster.height);
        selected.invalid = null;
        this.drawRaster(selected, raster);
        this.parts.name.textContent = path.split(/[\\/]/).pop() + ' · selected use only';
      }
    } catch (e) {
      failure = e?.message || String(e);
    } finally {
      this.busy(false);
      if (!this.owns(context) || selected.cancelled) this.clear();
      else if (failure) this.parts.message.textContent = failure;
      this.sync();
    }
  }
  async apply() {
    if (
      this.pending ||
      !this.selection ||
      this.selection.invalid ||
      this.parts.apply.disabled ||
      !this.panel.checkValidity()
    )
      return;
    const selected = this.selection,
      {
        model,
        hit: { context, target },
      } = selected;
    if (!this.owns(context) || !this.ready()) return this.clear();
    const edit = model.payload();
    edit.target = box(target);
    const key = 'picture',
      control = target.control,
      value = JSON.stringify(edit);
    const request = {
      sources: context.sources,
      main: context.main,
      file: context.main,
      expected_source: context.source,
      selection: null,
      control,
      key,
      value,
    };
    this.busy(true);
    this.parts.message.textContent = 'Verifying the picture and page layout…';
    let error,
      accepted = false;
    try {
      const plan = await this.invoke('plan_adapter', { request });
      const ownsTarget = () => !selected.cancelled && this.selection === selected && this.owns(context);
      if (!ownsTarget() || !this.ready()) return;
      this.committing = true;
      accepted = await this.commit(plan.sources, {
        file: context.main,
        operation: {
          kind: 'edit_adapter',
          file: context.main,
          expected_source: context.source,
          intent: { kind: 'parameter', control, key, value },
        },
        expectedIdentity: context.identity,
        baselineBuildId: context.buildId,
        ownsTarget,
      });
      if (accepted && this.getSession().client === context.client) {
        this.reveal = { client: context.client, source: plan.sources[context.main], control };
      } else error = 'Picture change could not be verified. Check Compiler output.';
    } catch (e) {
      error = e?.message || String(e);
    } finally {
      this.committing = false;
      this.busy(false);
      if (accepted || selected.cancelled || !this.owns(context)) this.clear();
      else if (error) this.parts.message.textContent = error;
      this.sync();
    }
  }
  dismiss(restore) {
    if (!this.selection) return;
    const { node } = this.selection;
    this.document.removeEventListener('pointerdown', this.outside, true);
    this.eventWindow.removeEventListener('keydown', this.escape, true);
    node.setAttribute('aria-expanded', 'false');
    node.removeAttribute('aria-controls');
    node.classList.remove('picture-adjusting');
    this.panel.remove();
    this.layer.remove();
    this.selection = this.panel = this.layer = this.parts = this.ghost = null;
    if (restore && node.isConnected) node.focus({ preventScroll: true });
  }
  clear() {
    this.dismiss(false);
    this.context = null;
    for (const { node } of this.hits) node.remove();
    this.hits = [];
  }
}
