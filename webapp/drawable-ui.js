// drawable-ui.js — the description of the interface of a program, without its
// graphs.
//
// graph("label", N, min, max) shows N consecutive values of a signal. The panel
// draws it; the Orbit, which shows the settings, and the MCP tools, which give
// the parameters, do not know this type of item: it is left out for them, with
// the groups it leaves empty.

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
