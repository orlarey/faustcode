import { GraphSource } from "./graph-plot.js";
import { ControlMeasure, ControlPlace, PlacementConstants, Rect } from "./placement.js";
import { UIItem } from "./ui-tree.js";
export type Change = (value: number) => void;
export declare function putAt(e: HTMLElement, r: Rect): void;
export declare function make<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K];
export declare abstract class Control {
    readonly item: UIItem;
    readonly element: HTMLElement;
    readonly name: HTMLElement | null;
    readonly vertical: boolean;
    protected value: HTMLElement | null;
    protected body: HTMLElement;
    protected longest: string;
    private fWritten;
    constructor(item: UIItem, kind: string);
    abstract show(value: number): void;
    protected bodySize(): {
        width: number;
        height: number;
        axis?: number;
    };
    prepare(): void;
    restore(): void;
    measure(_: PlacementConstants): ControlMeasure;
    place(place: ControlPlace): Rect;
    dispose(): void;
}
export interface GraphHost {
    source: GraphSource;
    setting(label: string, near: string): number | undefined;
    linear: Set<string>;
}
export declare function makeControl(item: UIItem, change: Change, graphs?: GraphHost | null): Control | null;
