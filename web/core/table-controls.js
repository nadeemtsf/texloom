/** The native parser supplies every cell and validates each one-step intent.
 * Keep a single pending field so a structural edit cannot lose typed text. */
export function renderTableControls(document, group, control, apply) {
  const cells = control.parameters.filter(parameter => parameter.key.startsWith('cell_'));
  const caption = control.parameters.find(parameter => parameter.key === 'table_caption');
  const columns = cells.filter(parameter => parameter.key.startsWith('cell_0_')).length;
  const rows = cells.length / columns;
  if (!caption || !columns || !Number.isInteger(rows) || rows > 8 || columns > 8) return;
  const element = (name, label) => {
    const node = document.createElement(name);
    if (label) node.textContent = label;
    return node;
  };
  const help = element('p', 'Select a cell to change its row or column. Use Alt and the arrow keys to navigate. Apply one change at a time. Empty rows and columns are inserted after the selection.');
  const status = element('p');
  status.setAttribute('role', 'status');
  const scroll = element('div');
  scroll.className = 'table-editor';
  const table = element('table');
  table.setAttribute('aria-label', control.label);
  const head = element('tr');
  head.append(element('th', 'Row'));
  for (let c = 0; c < columns; c++) {
    const th = element('th', 'Column ' + (c + 1));
    th.scope = 'col';
    head.append(th);
  }
  table.append(head);
  const inputs = [];
  let selected = 0, pending = null;
  const actions = [];
  const bar = element('div');
  bar.className = 'table-actions';
  const button = (label, run) => {
    const node = element('button', label);
    node.type = 'button';
    node.onclick = run;
    bar.append(node);
    return node;
  };
  const save = button('Apply text', () => {
    if (pending !== null) apply(inputs[pending].parameter.key, inputs[pending].node.value);
  });
  const reset = button('Reset text', () => {
    if (pending === null) return;
    const { node, parameter } = inputs[pending];
    node.value = parameter.value;
    pending = null;
    refresh();
    node.focus();
  });
  for (const [key, label, enabled] of [
    ['up', 'Move row up', (r, c) => r > 0],
    ['down', 'Move row down', (r, c) => r + 1 < rows],
    ['addrow', 'Insert row below', () => rows < 8],
    ['delrow', 'Delete row', () => rows > 1],
    ['left', 'Move column left', (r, c) => c > 0],
    ['right', 'Move column right', (r, c) => c + 1 < columns],
    ['addcol', 'Insert column right', () => columns < 8],
    ['delcol', 'Delete column', () => columns > 1]
  ]) {
    const node = button(label, () => {
      if (pending === null && !node.disabled) apply(key + '_' + Math.floor(selected / columns) + '_' + selected % columns, '');
    });
    actions.push({ node, enabled });
  }
  function refresh() {
    const row = Math.floor(selected / columns), column = selected % columns;
    for (const [index, { node }] of inputs.entries()) {
      node.readOnly = pending !== null && pending !== index;
      node.classList.toggle('current-cell', index === selected);
    }
    status.textContent = pending !== null ? inputs[pending].parameter.label + ' has unapplied text.' :
      cells[selected].label + ' selected.';
    save.disabled = reset.disabled = pending === null;
    for (const action of actions) action.node.disabled = pending !== null || !action.enabled(row, column);
  }
  function inputFor(parameter, index) {
    const node = element('input');
    node.value = parameter.value;
    node.maxLength = 1024;
    node.setAttribute('aria-label', parameter.label);
    node.onfocus = () => {
      if (index < cells.length && pending === null) selected = index;
      refresh();
    };
    node.oninput = () => {
      pending = node.value === parameter.value ? null : index;
      refresh();
    };
    node.onkeydown = event => {
      if (event.isComposing || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === 'Enter' && pending === index) {
        event.preventDefault();
        save.click();
        return;
      }
      if (!event.altKey || pending !== null || index >= cells.length) return;
      const offset = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[event.key];
      if (!offset) return;
      event.preventDefault();
      const next = index + offset;
      if (next < 0 || next >= cells.length) return;
      if (event.key === 'ArrowLeft' && index % columns === 0 ||
          event.key === 'ArrowRight' && next % columns === 0) return;
      inputs[next].node.focus();
    };
    inputs.push({ node, parameter });
    return node;
  }
  for (let r = 0; r < rows; r++) {
    const row = element('tr'), header = element('th', String(r + 1));
    header.scope = 'row';
    row.append(header);
    for (let c = 0; c < columns; c++) {
      const index = r * columns + c;
      const td = element('td');
      td.append(inputFor(cells[index], index));
      row.append(td);
    }
    table.append(row);
  }
  scroll.append(table);
  const field = element('label', 'Table caption');
  field.append(inputFor(caption, cells.length));
  group.append(help, scroll, field, element('p', 'Adding a caption to a standalone table makes it a float. LaTeX chooses its final position.'), status, bar);
  refresh();
}
