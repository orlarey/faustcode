import { PlacementConstants } from "./placement.js";
import { UIItem } from "./ui-tree.js";
export interface ModularUIOptions {
    root: HTMLElement;
    ui?: UIItem[];
    title?: string | false;
    constants?: Partial<PlacementConstants>;
    margin?: number;
    listenWindowMessage?: boolean;
    listenWindowResize?: boolean;
}
export declare class ModularUI {
    private readonly fOptions;
    readonly root: HTMLElement;
    private readonly fShadow;
    private readonly fPanel;
    private readonly fTitle;
    private readonly fSettings;
    private readonly fConstants;
    private readonly fMargin;
    private readonly fEvents;
    private readonly fResized;
    private fUI;
    private fItems;
    private fControls;
    private fTabs;
    private fPlacement;
    private fSize;
    private fHost;
    paramChangeByUI: (path: string, value: number) => void;
    constructor(fOptions: ModularUIOptions);
    get ui(): UIItem[];
    set ui(ui: UIItem[]);
    paramChangeByDSP(path: string, value: number): void;
    resize(): void;
    get minWidth(): number;
    get minHeight(): number;
    destroy(): void;
    private clear;
    private receive;
    /******************** THE ELEMENTS ********************/
    private build;
    private tabs;
    private elements;
}
