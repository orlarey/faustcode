/*  modular-ui.ts
    The interface of a Faust program, as the front panel of a hardware module.

        const panel = new ModularUI({ root, ui: node.getUI() });
        panel.paramChangeByUI = (path, value) => node.setParamValue(path, value);
        node.setOutputParamHandler((path, value) => panel.paramChangeByDSP(path, value));

    It takes the place of the FaustUI of @shren/faust-ui: the same options, the same methods.

    The panel is in a shadow root of the element given: the styles of the page do not change it, and its own do not leave
    it. It has the size of its content: a host that has less room, or more, scales it.
*/
import { make, makeControl, putAt } from "./controls.js";
import { CONSTANTS, placement } from "./placement.js";
import { STYLES } from "./styles.js";
import { nearestSetting, uiTree, visible } from "./ui-tree.js";
const MARGIN = 18; // the axis of the screws
const TITLE = 44, NO_TITLE = 20; // above the settings
const BOTTOM = 18; // under them
export class ModularUI {
    fOptions;
    root;
    fShadow;
    fPanel = make("div", "panel");
    fTitle = make("div", "title");
    fSettings = make("div", "settings");
    fConstants;
    fMargin;
    fEvents = new AbortController();
    fResized;
    fUI = [];
    fItems = [];
    fControls = new Map();
    fTabs = new Map(); // the page shown, by the path of the tabs: kept with a new interface
    fValues = new Map(); // of the settings, by their path
    fGraphs;
    fPlacement = null;
    fSize = { width: 0, height: 0 };
    fHost = null;
    // Called when the user changes a value: to be replaced by the host.
    paramChangeByUI = (path, value) => {
        this.fHost?.postMessage({ type: "param", path, value }, "*");
    };
    constructor(fOptions) {
        this.fOptions = fOptions;
        this.root = fOptions.root;
        this.fConstants = { ...CONSTANTS, ...fOptions.constants };
        this.fMargin = fOptions.margin ?? MARGIN;
        this.fGraphs = fOptions.graphs ? {
            source: fOptions.graphs,
            setting: (label, near) => {
                const item = nearestSetting([...this.fValues.values()].map((s) => s.item), label, near);
                return item && this.fValues.get(item.address).value;
            },
            linear: new Set(),
        } : null;
        this.fShadow = this.root.shadowRoot ?? this.root.attachShadow({ mode: "open" });
        const style = make("style");
        style.textContent = STYLES;
        this.fPanel.append(this.fTitle, this.fSettings);
        this.fShadow.replaceChildren(style, this.fPanel);
        const { signal } = this.fEvents;
        if (fOptions.listenWindowMessage)
            window.addEventListener("message", (e) => this.receive(e), { signal });
        // the texts are measured: again when their font is loaded, or when the panel, hidden until then, is shown
        document.fonts?.addEventListener("loadingdone", () => this.resize(), { signal });
        this.fResized = new ResizeObserver(() => {
            // at the next image: the size of what is observed must not change here
            if (!this.fPlacement)
                requestAnimationFrame(() => { if (!this.fPlacement)
                    this.resize(); });
        });
        this.fResized.observe(this.fPanel);
        this.ui = fOptions.ui ?? [];
    }
    get ui() { return this.fUI; }
    set ui(ui) {
        this.clear();
        this.fUI = ui;
        this.keep(ui);
        const only = ui.length == 1 && ui[0].items ? ui[0].label.trim() : "";
        const name = /^0x[0-9a-f]+$/i.test(only) ? "" : only;
        const { title } = this.fOptions;
        this.fTitle.textContent = title === false ? "" : title ?? name;
        this.fTitle.hidden = this.fTitle.textContent == "";
        this.fItems = this.build(uiTree(ui, typeof title == "string" ? title : name, (item) => item.type != "graph" || this.fGraphs !== null), this.fSettings, "");
        this.resize();
    }
    // The program changed a value, or reports the one of a bargraph.
    paramChangeByDSP(path, value) {
        this.setting(path, value);
        this.fControls.get(path)?.forEach((control) => control.show(value));
    }
    // The values of the settings, hidden ones included: the graphs follow some of them.
    keep(items) {
        for (const item of items) {
            if (item.items)
                this.keep(item.items);
            else if (item.address && item.init !== undefined)
                this.fValues.set(item.address, { item, value: Number(item.init) });
        }
    }
    setting(path, value) {
        const setting = this.fValues.get(path);
        if (setting)
            setting.value = value;
    }
    // Places everything again: called by the class itself, whenever it is needed.
    resize() {
        if (!this.root.isConnected)
            return;
        const controls = [...this.fControls.values()].flat();
        // everything at its own size, the values at their widest, every page shown
        controls.forEach((c) => c.prepare());
        this.fPanel.classList.add("measuring");
        const least = this.fTitle.hidden ? 0 : this.fTitle.offsetWidth;
        const shown = this.fPanel.offsetWidth > 0;
        const ids = new Map();
        const tree = { kind: "column", id: "", title: 0, elements: this.elements(this.fItems, "", ids) };
        this.fPanel.classList.remove("measuring");
        controls.forEach((c) => c.restore());
        if (!shown)
            return; // placed when it is
        const k = this.fConstants, sides = 2 * this.fMargin;
        const width = Math.max(least, placement(tree, k).size.width + sides);
        const places = this.fPlacement = placement(tree, k, { width: width - sides, height: 0 });
        for (const [id, item] of ids) {
            if (item.kind == "control") {
                item.control.place(places.controls.get(id));
                continue;
            }
            const place = item.kind == "tabs" ? places.tabs.get(id) : places.groups.get(id);
            if (!place)
                continue;
            if (item.kind == "tabs" && "bar" in place)
                putAt(item.bar, place.bar);
            if (item.kind != "tabs" && item.title && "title" in place && place.title)
                putAt(item.title, place.title);
            if (item.plate && place.plate) {
                putAt(item.plate, place.plate);
                item.plate.dataset.level = String(Math.min(place.level, 4));
            }
        }
        const top = this.fTitle.hidden ? NO_TITLE : TITLE;
        this.fSize = { width, height: top + places.size.height + BOTTOM };
        putAt(this.fSettings, { x: this.fMargin, y: top, width: width - sides, height: places.size.height });
        this.fPanel.style.width = `${this.fSize.width}px`;
        this.fPanel.style.height = `${this.fSize.height}px`;
    }
    // The size of the panel, in pixels.
    get minWidth() { return this.fSize.width; }
    get minHeight() { return this.fSize.height; }
    destroy() {
        this.clear();
        this.fEvents.abort();
        this.fResized.disconnect();
        this.fShadow.replaceChildren();
    }
    clear() {
        this.fControls.forEach((controls) => controls.forEach((c) => c.dispose()));
        this.fControls.clear();
        this.fValues.clear();
        this.fSettings.replaceChildren();
        this.fPlacement = null;
    }
    receive(e) {
        const { data } = e;
        if (data?.type != "ui" && data?.type != "param")
            return;
        this.fHost = e.source;
        if (data.type == "ui")
            this.ui = data.ui;
        else
            this.paramChangeByDSP(data.path, data.value);
    }
    /******************** THE ELEMENTS ********************/
    // The elements of the groups are nested only for what is shown together, the pages of the tabs: the plates, the titles
    // and the controls are all placed from the corner of the settings, each one over those that come before it.
    build(nodes, parent, path) {
        return nodes.flatMap((node) => {
            if (node.kind == "widget") {
                if (node.hidden)
                    return [];
                const address = node.item.address ?? "";
                const control = makeControl(node.item, (value) => {
                    // the same parameter can be shown twice
                    this.fControls.get(address)?.forEach((c) => { if (c != control)
                        c.show(value); });
                    this.setting(address, value);
                    this.paramChangeByUI(address, value);
                }, this.fGraphs);
                if (!control)
                    return [];
                this.fControls.set(address, [...this.fControls.get(address) ?? [], control]);
                parent.append(control.element);
                return [{ kind: "control", control }];
            }
            const key = `${path}/${node.title}`;
            if (node.type == "tgroup")
                return [this.tabs(node.children, parent, key)];
            let title = null, plate = null;
            if (node.label) {
                plate = make("div", "plate");
                title = make("div", "group-title", node.label);
                if (node.tooltip)
                    title.title = node.tooltip;
                parent.append(plate, title);
            }
            return [{ kind: node.type == "hgroup" ? "row" : "column", title, plate, items: this.build(node.children, parent, key) }];
        });
    }
    // A tgroup: a bar of titles, one page shown.
    tabs(children, parent, key) {
        const plate = make("div", "plate"), bar = make("div", "tabs");
        bar.setAttribute("role", "tablist");
        parent.append(plate, bar);
        const shown = children.filter(visible);
        const tabs = [], pages = [];
        const select = (i) => {
            tabs.forEach((t, j) => t.setAttribute("aria-selected", String(j == i)));
            pages.forEach((p, j) => p.classList.toggle("selected", j == i));
            this.fTabs.set(key, i);
        };
        const items = shown.flatMap((child, i) => {
            const tab = make("button", "tab", (child.kind == "group" ? child.title : child.item.label).trim() || String(i + 1));
            tab.type = "button";
            tab.setAttribute("role", "tab");
            tab.addEventListener("click", () => select(i));
            const page = make("div", "page");
            bar.append(tab);
            parent.append(page);
            tabs.push(tab);
            pages.push(page);
            // the title of a page is on its tab
            return this.build([child.kind == "group" ? { ...child, label: null } : child], page, key);
        });
        select(Math.min(this.fTabs.get(key) ?? 0, Math.max(0, shown.length - 1)));
        return { kind: "tabs", bar, plate, pages: items };
    }
    // The same tree, as the placement wants it: with the sizes of the texts and of the controls.
    elements(items, path, ids) {
        return items.map((item, i) => {
            const id = `${path}/${i}`;
            ids.set(id, item);
            if (item.kind == "control")
                return { kind: "control", id, measure: item.control.measure(this.fConstants) };
            if (item.kind == "tabs") {
                const bar = { width: item.bar.offsetWidth, height: item.bar.offsetHeight };
                return { kind: "tabs", id, bar, pages: this.elements(item.pages, id, ids) };
            }
            return { kind: item.kind, id, title: item.title?.offsetWidth ?? 0, elements: this.elements(item.items, id, ids) };
        });
    }
}
