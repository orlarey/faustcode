/*  ui-tree.ts
    The interface of a program, from its JSON description: its groups (vgroup, hgroup, tgroup) and their controls, in
    the order of the program.

    A group is shown with its title, except:
    - the first one: its label is the name of the program, written at the top of the panel;
    - a group named as the program (case, spaces, hyphens and underscores ignored);
    - a group without label, or with the one Faust makes for it ("0x00");
    - a group whose controls are all hidden ([hidden:1]).

    [tooltip:...] gives the tooltip of a control or of a group.
*/
// The value of a metadata key of an item ([key:value] in its label), undefined if absent.
export function metaValue(item, key) {
    for (const m of item.meta ?? []) {
        if (key in m)
            return m[key];
    }
    return undefined;
}
export function isHidden(item) {
    const v = metaValue(item, "hidden")?.trim().toLowerCase();
    return v !== undefined && v != "0" && v != "false";
}
const GENERATED_GROUP = /^0x[0-9a-f]+$/i;
function visible(node) {
    return node.kind == "widget" ? !node.hidden : node.children.some(visible);
}
// A name without what differs between a file and a label: StereoWidth, "Stereo Width".
function bareName(name) {
    return name.toLowerCase().replace(/[\s_-]+/g, "");
}
export function uiTree(ui, programName) {
    const name = bareName(programName);
    const build = (item, depth, level) => {
        if (!item.items) {
            return { kind: "widget", item, hidden: isHidden(item), tooltip: metaValue(item, "tooltip") ?? null };
        }
        const label = item.label.trim();
        const named = depth > 0 && label != "" && !GENERATED_GROUP.test(label) && bareName(label) != name;
        const group = {
            kind: "group", type: item.type, label: named ? label : null, title: label, tooltip: metaValue(item, "tooltip") ?? null,
            level: named ? level : level - 1, children: [],
        };
        group.children = item.items.map((child) => build(child, depth + 1, named ? level + 1 : level));
        if (!group.children.some(visible))
            group.label = null;
        return group;
    };
    return ui.map((item) => build(item, 0, 1));
}
// The widgets of a layout, in order.
export function treeWidgets(nodes) {
    return nodes.flatMap((n) => n.kind == "widget" ? [n] : treeWidgets(n.children));
}
