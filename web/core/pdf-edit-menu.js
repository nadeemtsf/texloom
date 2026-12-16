// Moving DOM focus away from the PDF textbox retires its selection, including
// ranges that span several passages. Keep focus there while it controls the
// popup. When there is no caret, the menu itself owns keyboard focus.
export class PDFEditMenu {
  constructor({document, eventWindow, scroller, trigger, menu, input, enabled, refresh, append}) {
    Object.assign(this, {document, eventWindow, scroller, trigger, menu, input, enabled, refresh, append});
    this.owner = this.active = this.origin = null;
    trigger.onpointerdown = event => {
      if (event.button === 0 && (this.owner || input())) event.preventDefault();
    };
    trigger.onclick = () => {
      if (this.owner) return this.hide();
      const box = trigger.getBoundingClientRect();
      this.show(box.left, box.bottom, box);
    };
    menu.addEventListener('click', () => this.hide());
    scroller.addEventListener('pointerdown', event => {
      if (event.button === 2 && enabled() && input()) event.preventDefault();
    }, true);
    scroller.addEventListener('contextmenu', event => {
      if (event.defaultPrevented || !enabled()) return;
      event.preventDefault();
      this.show(event.clientX, event.clientY);
    });
    eventWindow.addEventListener('keydown', event => this.keydown(event), true);
    document.addEventListener('pointerdown', event => {
      if (this.owner && !menu.contains(event.target) && !trigger.contains(event.target)) this.hide(false);
    }, true);
    document.addEventListener('focusin', event => {
      if (this.owner && this.owner !== event.target) this.hide(false);
    });
    eventWindow.addEventListener('blur', () => this.hide(false));
    eventWindow.addEventListener('resize', () => this.hide());
    scroller.addEventListener('scroll', () => this.hide());
  }

  items() {
    return Array.from(this.menu.children).filter(item => !item.disabled && !item.classList.contains('hidden'));
  }

  select(item) {
    if (this.active) delete this.active.dataset.active;
    this.active = item ?? null;
    if (!item) {
      this.owner.removeAttribute('aria-activedescendant');
      return;
    }
    item.dataset.active = 'true';
    this.owner.setAttribute('aria-activedescendant', item.id);
    item.scrollIntoView({block: 'nearest'});
  }

  show(x, y, anchor) {
    if (!this.enabled()) return;
    this.hide();
    this.refresh();
    const {menu, trigger, eventWindow} = this;
    const input = this.input();
    this.origin = input || (this.document.activeElement === trigger ? trigger : this.scroller);
    this.owner = input || menu;
    menu.classList.remove('hidden');
    menu.scrollTop = 0;
    menu.style.maxHeight = '';
    menu.style.left = '0px';
    if (anchor) {
      // The footer button must remain a pointer target while the menu is open.
      const above = Math.max(0, Math.floor(anchor.top) - 4);
      const below = Math.max(0, eventWindow.innerHeight - Math.ceil(anchor.bottom) - 4);
      const openAbove = menu.offsetHeight > below && above > below;
      const space = openAbove ? above : below;
      menu.style.maxHeight = space + 'px';
      y = openAbove ? above - menu.offsetHeight : Math.ceil(anchor.bottom) + 4;
    }
    menu.style.left = Math.max(0, Math.min(x, eventWindow.innerWidth - menu.offsetWidth)) + 'px';
    menu.style.top = Math.max(0, Math.min(y, eventWindow.innerHeight - menu.offsetHeight)) + 'px';
    trigger.setAttribute('aria-expanded', 'true');
    if (!input) menu.focus({preventScroll: true});
    this.select(this.items()[0]);
  }

  hide(restore = true) {
    if (!this.owner) return;
    const {menu, owner, origin} = this;
    this.select(null);
    this.owner = this.origin = null;
    this.trigger.setAttribute('aria-expanded', 'false');
    if (restore && owner === menu && this.document.activeElement === menu) origin.focus({preventScroll: true});
    menu.classList.add('hidden');
  }

  keydown(event) {
    const {key, target, ctrlKey, shiftKey, altKey, metaKey} = event;
    if (!this.owner && key !== 'F10' && key !== 'ContextMenu' && !(key === 'Enter' && ctrlKey && shiftKey)) return;
    if (event.defaultPrevented || event.isComposing || !this.enabled()) return this.hide(false);
    const plain = !altKey && !metaKey && !ctrlKey && !shiftKey;
    const editing = target === this.scroller || (target && target === this.input());
    if (editing && !altKey && !metaKey && !ctrlKey &&
        (key === 'F10' && shiftKey || key === 'ContextMenu' && !shiftKey)) {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      const box = target.getBoundingClientRect();
      this.show(box.left + 8, box.top + 8);
      return;
    }
    if (editing && key === 'Enter' && ctrlKey && shiftKey && !altKey && !metaKey) {
      this.hide();
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) this.append();
      return;
    }
    if (!this.owner) return;
    if (target !== this.owner) return this.hide(false);
    if (key === 'Tab' && !altKey && !metaKey && !ctrlKey) {
      // Tab must leave the menu without inserting whitespace in the draft.
      this.hide();
      if (target !== this.menu) {
        event.preventDefault();
        event.stopPropagation();
        this.scroller.focus({preventScroll: true});
      }
      return;
    }
    if (!plain) {
      if (!['Control', 'Shift', 'Alt', 'Meta'].includes(key)) this.hide();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (key === 'Escape') return this.hide();
    const items = this.items();
    if (key === 'Enter' || key === ' ') {
      if (event.repeat || !items.includes(this.active)) return;
      const action = this.active;
      this.hide();
      // Forward the original trusted gesture to the same guarded command as
      // a pointer click. Synthetic clicks cannot authorize clipboard access.
      return action.onclick(event);
    }
    const index = items.indexOf(this.active);
    if (!items.length) return this.select(null);
    if (key === 'Home') this.select(items[0]);
    else if (key === 'End') this.select(items.at(-1));
    else if (key === 'ArrowDown') this.select(items[(index + 1) % items.length]);
    else if (key === 'ArrowUp') this.select(index <= 0 ? items.at(-1) : items[index - 1]);
    else if (key.length === 1) {
      const ordered = items.slice(index + 1).concat(items.slice(0, index + 1));
      const match = ordered.find(item => item.textContent.toLowerCase().startsWith(key.toLowerCase()));
      if (match) this.select(match);
    }
  }
}
