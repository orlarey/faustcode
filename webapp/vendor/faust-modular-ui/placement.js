/*  placement.ts
    The place of each control in the interface of a program, by the rules of the Qt applications of Faust:

    - in a row, the names, the axes of the bodies and the values are on three lines, for all the controls,
      in the groups of the row too;
    - in a column, the elements follow each other from the top, their controls on one vertical axis; the height
      left goes to the vertical sliders and meters;
    - grouping controls of a row does not move them sideways.

    A pure function: it reads and writes nothing in the page. It gets the tree of the groups, the sizes
    measured (texts, bodies) and the constants, and gives rectangles, in pixels from the top left corner of the
    settings. Two passes: the preferred sizes, from the controls up to the root, then the places, from the
    root down to the controls.
*/
// Those of the Qt applications. A host that draws something between the controls (the ports of the modulations of
// faustmodular) asks for more space on their sides: { ...CONSTANTS, side: 15 }.
export const CONSTANTS = {
    side: 7, nameLine: 17, valueLine: 18, gap: 2, column: 10, maxHeight: 400, page: 10,
    plateTop: [27, 24], plateBottom: [9, 6], plateInset: 2, plateMaxInset: 6,
    titleTop: [5, 3], titleLine: 17, titleMargin: 40, tabsLeft: 8, asideHeight: 34,
    asideBody: 12, asideName: 32,
};
const NO_SIZE = { width: 0, height: 0 };
// The groups without any control are left out; a column of one element is a row, laid out with the elements
// around it, except when this element is made of tabs.
function build(e) {
    const node = {
        kind: e.kind, id: e.id, children: [], measure: null, bar: NO_SIZE, title: 0, level: 0,
        top: 0, bottom: 0, aside: false, list: false, width: 0, height: 0, cell: 0,
    };
    if (e.kind == "control") {
        node.measure = e.measure;
        return node;
    }
    node.children = (e.kind == "tabs" ? e.pages : e.elements).map(build).filter((c) => c !== null);
    if (node.children.length == 0)
        return null;
    if (e.kind == "tabs")
        node.bar = e.bar;
    else
        node.title = e.title;
    if (node.kind == "column" && node.children.length == 1 && node.children[0].kind != "tabs")
        node.kind = "row";
    return node;
}
// The levels, and the margins that follow from them. The title of a page is on its tab only.
function setLevels(node, level, k) {
    for (const c of node.children) {
        if (c.kind == "control")
            continue;
        c.level = level;
        if (node.kind == "tabs") {
            c.title = 0;
            if (c.kind != "tabs")
                c.top = c.bottom = k.page;
            setLevels(c, c.kind == "tabs" ? level + 1 : level, k);
        }
        else if (c.kind == "tabs") {
            setLevels(c, level + 1, k);
        }
        else if (c.title > 0) {
            const deep = level > 1 ? 1 : 0;
            c.title += k.titleMargin;
            c.top = k.plateTop[deep];
            c.bottom = k.plateBottom[deep];
            setLevels(c, level + 1, k);
        }
        else {
            setLevels(c, level, k);
        }
    }
}
const sum = (values) => values.reduce((a, b) => a + b, 0);
const even = (width) => 2 * Math.ceil(width / 2);
/********************************************************************
*************************** PREFERRED SIZES *************************
********************************************************************/
const hasNameLine = (m) => m.name > 0 || m.valuePlace == "nameLine";
const below = (m, k) => m.valuePlace == "below" ? k.gap + k.valueLine : 0;
function controlWidth(c, k) {
    const m = c.measure;
    if (c.aside)
        return m.aside;
    const content = m.valuePlace == "nameLine"
        ? Math.max(m.body.width, (m.name > 0 ? m.name + 8 : 0) + m.value)
        : Math.max(m.name, m.body.width, m.valuePlace == "below" ? m.value : 0);
    return Math.max(c.cell, even(2 * k.side + content));
}
function ownLines(m, space, k) {
    return {
        S: space, F: space, N: hasNameLine(m) ? k.nameLine + k.gap : 0,
        U: m.centred ? m.axis : 0, D: m.centred ? m.body.height - m.axis : 0,
    };
}
// The blocks of a row: its elements, those of its inner rows in their place.
function blocks(row) {
    return row.children.flatMap((c) => c.kind == "row" ? blocks(c) : [c]);
}
// The largest sum of the margins crossed to reach a control of a row; -1 when it has none.
function space(node, side) {
    if (node.kind == "control")
        return 0;
    if (node.kind != "row")
        return -1;
    const inside = Math.max(...node.children.map((c) => space(c, side)));
    return inside < 0 ? -1 : inside + node[side];
}
function rowLines(row, k) {
    const controls = blocks(row).filter((b) => b.kind == "control").map((b) => ownLines(b.measure, 0, k));
    const most = (f) => Math.max(0, ...controls.map(f));
    return {
        S: Math.max(0, ...row.children.map((c) => space(c, "top"))),
        F: Math.max(0, ...row.children.map((c) => space(c, "bottom"))),
        N: most((l) => l.N), U: most((l) => l.U), D: most((l) => l.D),
    };
}
// The bottom of a control under the top of its row, less the margins of the rows around it.
function controlHeight(m, l, bottom, k) {
    return l.S + l.N + (m.centred ? l.U + l.D : m.body.height) + below(m, k) + bottom;
}
function sizeRow(row, l, k) {
    for (const c of row.children) {
        if (c.kind == "control") {
            c.width = controlWidth(c, k);
            c.height = controlHeight(c.measure, l, c.measure.extensible == "height" ? l.F : 0, k);
        }
        else if (c.kind == "row") {
            sizeRow(c, { ...l, S: l.S - c.top, F: l.F - c.bottom }, k);
        }
        else {
            size(c, k);
        }
    }
    row.width = Math.max(row.title, sum(row.children.map((c) => c.width)));
    row.height = row.top + Math.max(...row.children.map((c) => c.height)) + row.bottom;
}
// The rows of a column that have the same number of controls, all of a fixed width, form a grid.
function setGrid(column, k) {
    const rows = column.children.filter((c) => c.kind == "row").map(blocks)
        .filter((r) => r.length > 1 && r.every((b) => b.kind == "control" && b.measure.extensible != "width"));
    for (const row of rows) {
        const same = rows.filter((r) => r.length == row.length);
        if (same.length < 2)
            continue;
        const widths = row.map((_, i) => Math.max(...same.map((r) => controlWidth(r[i], k))));
        row.forEach((b, i) => { b.cell = widths[i]; });
    }
}
function sizeColumn(column, k) {
    // several check boxes are a list; a single one is on the axis, with its name above it when another control
    // is on the axis too
    const controls = column.children.filter((c) => c.kind == "control");
    const switches = controls.filter((c) => c.measure.aside !== undefined);
    const above = switches.length == 1 && controls.some((c) => c != switches[0] && c.measure.extensible != "width");
    for (const s of switches) {
        s.aside = !above;
        s.list = switches.length > 1;
    }
    setGrid(column, k);
    for (const c of column.children) {
        if (c.kind != "control") {
            size(c, k);
            continue;
        }
        c.width = controlWidth(c, k);
        c.height = c.aside ? k.asideHeight : controlHeight(c.measure, ownLines(c.measure, 0, k), 0, k);
    }
    column.width = Math.max(column.title, ...column.children.map((c) => c.width));
    column.height = column.top + sum(column.children.map((c) => c.height)) + k.column * (column.children.length - 1) + column.bottom;
}
function size(node, k) {
    if (node.kind == "row") {
        sizeRow(node, rowLines(node, k), k);
    }
    else if (node.kind == "column") {
        sizeColumn(node, k);
    }
    else {
        for (const c of node.children) {
            if (c.kind != "control") {
                size(c, k);
                continue;
            }
            // the name of a page is on its tab
            c.measure = { ...c.measure, name: 0 };
            c.width = controlWidth(c, k);
            c.height = controlHeight(c.measure, ownLines(c.measure, k.page, k), k.page, k);
        }
        node.width = Math.max(node.bar.width + 2 * k.tabsLeft, ...node.children.map((c) => c.width));
        node.height = node.bar.height + Math.max(...node.children.map((c) => c.height));
    }
}
/********************************************************************
************************** THE TWO SHARINGS *************************
********************************************************************/
// The solution of f(x) = total, f being continuous and increasing. When there are several, any of them.
function solve(f, total) {
    let low = 0, high = Math.max(total, 0);
    for (let i = 0; i < 60; i++) {
        const x = (low + high) / 2;
        if (f(x) <= total)
            low = x;
        else
            high = x;
    }
    return low;
}
// The number of controls side by side.
function weight(node) {
    const inside = node.children.map(weight);
    return Math.max(1, node.kind == "row" ? sum(inside) : Math.max(0, ...inside));
}
// The width of an element of a row, x being offered to each control.
function widthAt(node, x) {
    if (node.kind != "row")
        return Math.max(node.width, weight(node) * x);
    return Math.max(node.title, sum(node.children.map((c) => widthAt(c, x))));
}
function canGrow(node) {
    return node.kind == "control" ? node.measure.extensible == "height" : node.children.some(canGrow);
}
// Beyond this height an element makes nothing of what it is given.
function usefulHeight(node, k) {
    if (!canGrow(node))
        return node.height;
    if (node.kind == "control")
        return k.maxHeight;
    if (node.kind == "tabs")
        return Infinity;
    const inside = node.children.map((c) => usefulHeight(c, k));
    const content = node.kind == "row" ? Math.max(...inside) : sum(inside) + k.column * (inside.length - 1);
    return node.top + content + node.bottom;
}
// The height of an element of a column, y being offered to each one that can grow.
function heightAt(node, y, k) {
    return canGrow(node) ? Math.max(node.height, Math.min(usefulHeight(node, k), y)) : node.height;
}
/********************************************************************
***************************** THE PLACES ****************************
********************************************************************/
class Placer {
    k;
    controls = new Map();
    groups = new Map();
    tabs = new Map();
    constructor(k) {
        this.k = k;
    }
    place(node, r) {
        if (node.kind == "row")
            this.row(node, r, r.y + node.top, rowLines(node, this.k));
        else if (node.kind == "column")
            this.column(node, r);
        else if (node.kind == "tabs")
            this.pages(node, r);
    }
    // y0 and the lines are those of the outermost row; H is the height of the content of this one
    row(node, r, y0, l) {
        this.group(node, r);
        const x = solve((v) => sum(node.children.map((c) => widthAt(c, v))), r.width);
        const height = r.height - node.top - node.bottom;
        let left = r.x;
        for (const c of node.children) {
            const rect = { x: left, y: r.y + node.top, width: widthAt(c, x), height };
            if (c.kind == "control")
                this.control(c, rect, y0, l, r.y + r.height - node.bottom);
            else if (c.kind == "row")
                this.row(c, rect, y0, { ...l, F: l.F - c.bottom });
            else
                this.place(c, rect);
            left += rect.width;
        }
    }
    column(node, r) {
        this.group(node, r);
        const k = this.k;
        const gaps = k.column * (node.children.length - 1);
        const total = Math.min(r.height, usefulHeight(node, k)) - node.top - node.bottom - gaps;
        const y = solve((v) => sum(node.children.map((c) => heightAt(c, v, k))), total);
        let top = r.y + node.top;
        for (const c of node.children) {
            const rect = { x: r.x, y: top, width: r.width, height: heightAt(c, y, k) };
            if (c.kind == "control")
                this.control(c, rect, rect.y, ownLines(c.measure, 0, k), rect.y + rect.height);
            else
                this.place(c, rect);
            top += rect.height + k.column;
        }
    }
    pages(node, r) {
        const bar = node.bar.height;
        const page = { x: r.x, y: r.y + bar, width: r.width, height: r.height - bar };
        this.tabs.set(node.id, {
            rect: r, level: node.level, plate: this.plate(page, node.level),
            bar: { x: r.x + this.k.tabsLeft, y: r.y, width: node.bar.width, height: bar },
        });
        for (const c of node.children) {
            if (c.kind == "control")
                this.control(c, page, page.y, ownLines(c.measure, this.k.page, this.k), page.y + page.height);
            else
                this.place(c, page);
        }
    }
    plate(r, level) {
        const inset = Math.min(this.k.plateInset * level, this.k.plateMaxInset);
        return { x: r.x + inset, y: r.y, width: r.width - 2 * inset, height: r.height };
    }
    group(node, r) {
        const titled = node.title > 0;
        this.groups.set(node.id, {
            rect: r, level: node.level,
            plate: titled ? this.plate(r, node.level) : null,
            title: titled ? { x: r.x, y: r.y + this.k.titleTop[node.level > 1 ? 1 : 0], width: r.width, height: this.k.titleLine } : null,
        });
    }
    // bottom: that of what the control can use, the space F included
    control(c, r, y0, l, bottom) {
        const k = this.k, m = c.measure;
        const middle = r.x + r.width / 2;
        const centred = (width, y, height) => ({ x: middle - width / 2, y, width, height });
        if (c.aside) {
            const y = r.y + (r.height - m.body.height) / 2;
            const x = k.side + (c.list ? r.x : middle - m.aside / 2);
            const body = { x: x + k.asideBody - m.body.width / 2, y, width: m.body.width, height: m.body.height };
            const name = { x: x + k.asideName, y: r.y, width: m.name, height: r.height };
            this.controls.set(c.id, { rect: r, name, body, value: null, port: { x: r.x, y: r.y + r.height / 2 } });
            return;
        }
        const names = y0 + l.S;
        const top = names + l.N + (m.centred ? l.U - m.axis : 0);
        const height = m.extensible == "height"
            ? Math.min(bottom - names - l.F, k.maxHeight) - l.N - below(m, k)
            : m.body.height;
        const wide = m.extensible == "width";
        const left = r.x + k.side, right = r.x + r.width - k.side;
        const body = wide ? { x: left, y: top, width: right - left, height } : centred(m.body.width, top, height);
        const name = m.name == 0 ? null
            : wide ? { x: left, y: names, width: m.name, height: k.nameLine }
                : centred(m.name, names, k.nameLine);
        const value = m.valuePlace == "none" ? null
            : m.valuePlace == "nameLine" ? { x: right - m.value, y: names, width: m.value, height: k.nameLine }
                : centred(m.value, (m.centred ? names + l.N + l.U + l.D : top + height) + k.gap, k.valueLine);
        const axis = m.centred ? m.axis : height / 2;
        this.controls.set(c.id, { rect: r, name, body, value, port: { x: r.x, y: top + axis } });
    }
}
// The places of the elements of a module. The room is the size given to the settings, at least their preferred
// size, which is the one they have without it.
export function placement(root, k = CONSTANTS, room = NO_SIZE) {
    const placer = new Placer(k);
    const preferred = new Map();
    const tree = build(root);
    if (!tree)
        return { size: NO_SIZE, controls: placer.controls, groups: placer.groups, tabs: placer.tabs, preferred };
    // the title of the root is in the title bar; tabs or a control alone are the content of a group
    const alone = tree.kind == "tabs" || tree.kind == "control";
    const top = alone
        ? { ...tree, kind: tree.kind == "tabs" ? "column" : "row", id: "", children: [tree], measure: null, bar: NO_SIZE }
        : { ...tree, title: 0 };
    setLevels(top, 1, k);
    size(top, k);
    const note = (node) => {
        if (node != top || !alone)
            preferred.set(node.id, { width: node.width, height: node.height });
        node.children.forEach(note);
    };
    note(top);
    placer.place(top, { x: 0, y: 0, width: Math.max(top.width, room.width), height: Math.max(top.height, room.height) });
    if (alone)
        placer.groups.delete("");
    return { size: { width: top.width, height: top.height }, controls: placer.controls, groups: placer.groups, tabs: placer.tabs, preferred };
}
