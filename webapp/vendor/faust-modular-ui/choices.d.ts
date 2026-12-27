export declare function choicesOf(meta: Array<{
    style?: string;
}> | undefined): {
    kind: "menu" | "radio";
    items: Array<{
        label: string;
        value: number;
    }>;
} | null;
export declare function hasStyle(meta: Array<{
    style?: string;
}> | undefined, style: string): boolean;
