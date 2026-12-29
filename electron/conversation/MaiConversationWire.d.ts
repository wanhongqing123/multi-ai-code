// Public display snapshots only. No transport, credentials or live actions.
// Protocol constraints and native conformance fixtures are in WIRE.md.
export type ToolState = "pending" | "running" | "completed" | "error" | "canceled" | "declined" | "unknown";
// Only native fileChange steps carry this summary. Ordinary file parts keep
// their attachment identity and never imply an edit, even for source files.
export type FileChangeSummary = Readonly<{
    path: string;
    oldPath?: string;
    action: "add" | "update" | "delete" | "rename";
    additions: number;
    deletions: number;
}>;
export type ConversationPart = Readonly<{ id: string; created: number } & (
    | { kind: "text"; text: string }
    | { kind: "tool"; tool: string; state: ToolState; durationMs?: number; exitCode?: number;
        file?: FileChangeSummary }
    | { kind: "audio" | "video" | "image" | "file"; remotePartId: string; durationMs?: number }
)>;
export interface ConversationSnapshot {
    readonly messageVersion: 1;
    readonly sessionId: string;
    readonly turnId: string;
    readonly id: string;
    readonly role: "user" | "assistant" | "system";
    readonly created: number;
    readonly completed: number;
    readonly active: boolean;
    readonly seq?: number;
    readonly parts: readonly [ConversationPart, ...ConversationPart[]];
    readonly quote?: Readonly<{ messageId: string; preview: string }>;
}

// The atomic workstation progress profile. End-of-turn results, delivery
// receipts and fragmentation are properties of the surrounding channel.
export type StudioStep = Omit<ConversationSnapshot, "quote" | "parts"> & {
    readonly role: "assistant";
    readonly active: false;
    readonly seq: number;
    readonly fragment?: Readonly<{index:number; count:number}>;
    readonly parts: readonly [
        Extract<ConversationPart, {kind:"text"}> |
        (Extract<ConversationPart, {kind:"tool"}> &
            {readonly state:"completed"|"error"|"canceled"|"declined"|"unknown"})
    ];
};
