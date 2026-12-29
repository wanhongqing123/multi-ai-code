// Public display snapshots only. No transport, credentials or live actions.
// Protocol constraints and native conformance fixtures are in WIRE.md.
export type ToolState = "pending" | "running" | "completed" | "error" | "canceled" | "declined" | "unknown";
// FC1 is a display-only, project-relative summary. Only fileChange may
// carry it. One terminal part per step, id = 64 lowercase hexadecimal digits.
export type StudioFileChange = Readonly<{
    path: string;
    action: "add" | "update" | "delete" | "rename";
    additions: number;
    deletions: number;
    oldPath?: string;
}>;
export type StudioDetailKey = Readonly<{
    device: string; grant: string; session: string; turn: string; item: string;
}>;
export type StudioFileDetail = Readonly<{
    content: string; truncated: boolean; command?: never; output?: never;
}>;
export type StudioDetailReply = StudioDetailKey & { readonly ok: true } & (
    StudioFileDetail | Readonly<{ command: string; output: string; truncated: boolean; content?: never }>
);
export type ConversationPart = Readonly<{ id: string; created: number } & (
    | { kind: "text"; text: string }
    | { kind: "tool"; tool: string; state: ToolState; durationMs?: number; exitCode?: number; file?: never }
    | { kind: "tool"; tool: "fileChange"; state: Exclude<ToolState, "pending" | "running">;
        file: StudioFileChange; durationMs?: number; exitCode?: number }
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
