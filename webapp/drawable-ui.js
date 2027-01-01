// drawable-ui.js — the description of the interface of a program, without what
// faustcode does not draw.
//
// graph("label", N, min, max) shows N consecutive values of a signal. The
// displays of faustcode do not know this type of item, and stop on it: it is
// left out, with the groups it leaves empty. The sound and the other items are
// those of the program.

/**
 * @param {Array} ui  the groups given by getUI()
 * @returns {Array} the same ones, without the graphs
 */
export function drawableUI(ui) {
  const keep = (items) => items.flatMap((item) => {
    if (item.type === 'graph') return [];
    if (!item.items) return [item];
    const items = keep(item.items);
    return items.length || !item.items.length ? [{ ...item, items }] : [];
  });
  return ui.map((root) => ({ ...root, items: keep(root.items) }));
}
