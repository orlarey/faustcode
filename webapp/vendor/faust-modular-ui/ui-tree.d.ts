export interface UIItem {
    type: string;
    label: string;
    address?: string;
    items?: UIItem[];
    meta?: Array<Record<string, string>>;
    init?: number;
    min?: number;
    max?: number;
    step?: number;
    size?: number;
}
export interface LayoutGroup {
    kind: "group";
    type: string;
    label: string | null;
    title: string;
    tooltip: string | null;
    level: number;
    children: LayoutNode[];
}
export interface LayoutWidget {
    kind: "widget";
    item: UIItem;
    hidden: boolean;
    tooltip: string | null;
}
export type LayoutNode = LayoutGroup | LayoutWidget;
export declare function metaValue(item: {
    meta?: Array<Record<string, string>>;
}, key: string): string | undefined;
export declare function isHidden(item: UIItem): boolean;
export declare function visible(node: LayoutNode): boolean;
export declare function uiTree(ui: UIItem[], programName: string, shows?: (item: UIItem) => boolean): LayoutNode[];
export declare function treeWidgets(nodes: LayoutNode[]): LayoutWidget[];
export declare function nearestSetting<T extends Pick<UIItem, "label" | "address">>(settings: T[], label: string, near: string): T | undefined;
