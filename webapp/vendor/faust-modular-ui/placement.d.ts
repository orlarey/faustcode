export interface Size {
    width: number;
    height: number;
}
export interface Point {
    x: number;
    y: number;
}
export interface Rect {
    x: number;
    y: number;
    width: number;
    height: number;
}
export interface ControlMeasure {
    name: number;
    body: Size;
    axis: number;
    centred: boolean;
    value: number;
    valuePlace: "none" | "below" | "nameLine";
    extensible: "no" | "width" | "height";
    aside?: number;
}
export type PlacementElement = {
    kind: "control";
    id: string;
    measure: ControlMeasure;
} | {
    kind: "row" | "column";
    id: string;
    title: number;
    elements: PlacementElement[];
} | {
    kind: "tabs";
    id: string;
    bar: Size;
    pages: PlacementElement[];
};
export interface PlacementConstants {
    side: number;
    nameLine: number;
    valueLine: number;
    gap: number;
    column: number;
    maxHeight: number;
    page: number;
    plateTop: [number, number];
    plateBottom: [number, number];
    plateInset: number;
    plateMaxInset: number;
    titleTop: [number, number];
    titleLine: number;
    titleMargin: number;
    tabsLeft: number;
    asideHeight: number;
    asideBody: number;
    asideName: number;
}
export declare const CONSTANTS: PlacementConstants;
export interface ControlPlace {
    rect: Rect;
    name: Rect | null;
    body: Rect;
    value: Rect | null;
    port: Point;
}
export interface GroupPlace {
    rect: Rect;
    level: number;
    plate: Rect | null;
    title: Rect | null;
}
export interface TabsPlace {
    rect: Rect;
    level: number;
    bar: Rect;
    plate: Rect;
}
export interface Placement {
    size: Size;
    controls: Map<string, ControlPlace>;
    groups: Map<string, GroupPlace>;
    tabs: Map<string, TabsPlace>;
    preferred: Map<string, Size>;
}
export declare function placement(root: PlacementElement, k?: PlacementConstants, room?: Size): Placement;
