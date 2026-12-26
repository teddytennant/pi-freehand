import { isDeepStrictEqual } from "node:util";

type Block = Record<string, any>;
type Content = string | Block[];

/** One message the model currently sees, with pi's original blocks (signatures, image data) intact. */
export interface Entry {
  id: string;
  role: string;
  content: Content;
  toolCallId?: string;
  editable: boolean;
}

export interface Edit {
  targetId: string;
  replacement: { content: Content } | null;
  before: Content;
}

export interface Plan {
  edits: Edit[];
  added: Block[][];
  before: number;
  after: number;
  notes: string[];
}

const REMOVED = "[removed]";

export function entriesFrom(projected: readonly { sourceEntry: any; messages: readonly any[] }[]): Entry[] {
  const entries: Entry[] = [];
  for (const { sourceEntry, messages } of projected) {
    for (const message of messages) {
      if (message.role === "system") continue;
      const editable =
        sourceEntry.type === "custom_message" ||
        (sourceEntry.type === "message" && ["user", "assistant", "toolResult"].includes(message.role));
      entries.push({
        id: sourceEntry.id,
        role: message.role,
        content: message.content ?? message.summary ?? `$ ${message.command}\n${message.output}`,
        ...(message.toolCallId && { toolCallId: message.toolCallId }),
        editable,
      });
    }
  }
  return entries;
}

/** What the file shows for a block. Signatures and image bytes stay out of it. */
function view(block: Block): Block {
  switch (block.type) {
    case "text":
      return { type: "text", text: block.text };
    case "thinking":
      return block.redacted ? { type: "thinking", redacted: true } : { type: "thinking", thinking: block.thinking };
    case "toolCall":
      return { type: "toolCall", id: block.id, name: block.name, arguments: block.arguments };
    case "image":
      return { type: "image", mimeType: block.mimeType, base64Length: block.data?.length ?? 0 };
    default:
      return block;
  }
}

const viewContent = (content: Content): Content => (typeof content === "string" ? content : content.map(view));

export function render(entries: readonly Entry[]): string {
  const items = entries.map((entry) => ({
    id: entry.id,
    role: entry.role,
    ...(entry.toolCallId && { toolCallId: entry.toolCallId }),
    ...(!entry.editable && { readOnly: true }),
    content: viewContent(entry.content),
  }));
  return `${JSON.stringify({ items }, null, 1)}\n`;
}

function newBlock(block: Block, where: string): Block {
  if (block?.type === "text" && typeof block.text === "string") return { type: "text", text: block.text };
  // The caller swaps the path for the image itself.
  if (block?.type === "image" && typeof block.path === "string") return { type: "image", path: block.path };
  throw new Error(`${where}: new blocks must be {"type":"text","text":...} or {"type":"image","path":...}`);
}

/** Map edited blocks back onto the originals, so untouched ones keep what the file does not show. */
function restore(entry: Entry, content: unknown): Content {
  const where = `item ${entry.id}`;
  if (typeof content === "string") {
    if (entry.role === "user" || entry.role === "custom") return content;
    content = [{ type: "text", text: content }];
  }
  if (!Array.isArray(content)) throw new Error(`${where}: content must be a string or a list of blocks`);
  const left = typeof entry.content === "string" ? [] : [...entry.content];
  const take = (match: (block: Block) => boolean) => {
    const at = left.findIndex(match);
    return at < 0 ? undefined : left.splice(at, 1)[0];
  };
  let blocks = (content as Block[]).map((block) => {
    const same = take((original) => isDeepStrictEqual(view(original), block));
    if (same) return same;
    if (block?.type === "toolCall") {
      const call = take((original) => original.type === "toolCall" && original.id === block.id);
      if (!call || !block.arguments || typeof block.arguments !== "object") {
        throw new Error(`${where}: tool calls can be shortened or removed, not added`);
      }
      return { ...call, arguments: block.arguments };
    }
    return newBlock(block, where);
  });
  // Providers reject a tool call whose reasoning is missing or changed, so it goes only when the calls go.
  if (entry.role === "assistant" && typeof entry.content !== "string") {
    const calls = blocks.some((block) => block.type === "toolCall");
    const thinking = entry.content.filter((block) => block.type === "thinking");
    if (calls && thinking.length) blocks = [...thinking, ...blocks.filter((block) => block.type !== "thinking")];
  }
  return blocks;
}

const callIds = (content: Content): string[] =>
  typeof content === "string" ? [] : content.filter((block) => block.type === "toolCall").map((block) => block.id);

/**
 * Turn an edited file into pi context edits. `known` holds the ids that were in the file when it was written;
 * entries newer than that are left alone.
 */
export function planEdit(entries: readonly Entry[], known: ReadonlySet<string>, raw: string): Plan {
  const parsed = JSON.parse(raw);
  const items: any[] = Array.isArray(parsed) ? parsed : parsed?.items;
  if (!Array.isArray(items)) throw new Error('expected {"items": [...]}');

  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const kept = new Map<string, any>();
  const added: Block[][] = [];
  const notes: string[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") throw new Error("every item must be an object");
    if (item.id !== undefined && byId.has(item.id)) {
      if (kept.has(item.id)) throw new Error(`item ${item.id} appears twice`);
      kept.set(item.id, item);
      continue;
    }
    if (item.id !== undefined) throw new Error(`item ${item.id} is not in the transcript; leave id out of new items`);
    const content = typeof item.content === "string" ? [{ type: "text", text: item.content }] : item.content;
    if (!Array.isArray(content) || !content.length) throw new Error("a new item needs content");
    added.push(content.map((block: Block) => newBlock(block, "new item")));
  }

  // undefined means omitted
  const next = new Map<string, Content | undefined>(entries.map((entry) => [entry.id, entry.content]));
  let locked = 0;
  for (const entry of entries) {
    if (!known.has(entry.id)) continue;
    const item = kept.get(entry.id);
    if (item && isDeepStrictEqual(viewContent(entry.content), item.content)) continue;
    if (!entry.editable) {
      locked++;
      continue;
    }
    const content = item && restore(entry, item.content);
    next.set(entry.id, content?.length ? content : undefined);
  }
  if (locked) notes.push(`${locked} read-only item(s) kept as they were`);

  const order = [...kept.keys()];
  if (!isDeepStrictEqual(order, entries.map((entry) => entry.id).filter((id) => kept.has(id)))) {
    notes.push("item order was not changed");
  }

  // Calls and results have to stay paired or the next request is invalid.
  const calls = new Set(entries.flatMap((entry) => callIds(next.get(entry.id) ?? [])));
  for (const entry of entries) {
    if (entry.role !== "toolResult") continue;
    if (!calls.has(entry.toolCallId!)) next.set(entry.id, undefined);
    else if (next.get(entry.id) === undefined) next.set(entry.id, [{ type: "text", text: REMOVED }]);
  }

  const first = entries.find((entry) => next.get(entry.id) !== undefined);
  if (first && (first.role === "assistant" || first.role === "toolResult")) {
    throw new Error("the first item left must be a user message");
  }

  const edits: Edit[] = [];
  for (const entry of entries) {
    const content = next.get(entry.id);
    if (content === entry.content) continue;
    edits.push({
      targetId: entry.id,
      replacement: content === undefined ? null : { content },
      before: entry.content,
    });
  }
  return {
    edits,
    added,
    before: entries.length,
    after: entries.length - edits.filter((edit) => edit.replacement === null).length + added.length,
    notes,
  };
}
