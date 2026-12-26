import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  detectSupportedImageMimeTypeFromFile,
  type ExtensionAPI,
  type ExtensionContext,
  getAgentDir,
  resizeImage,
} from "@earendil-works/pi-coding-agent";
import { freehandPrompt, toolSection } from "./prompt.ts";
import { type Edit, entriesFrom, planEdit, render } from "./transcript.ts";

/** The file tools bash replaces. Everything a plugin registers stays. */
const FILE_TOOLS = ["read", "edit", "write", "grep", "find", "ls", "powershell"];

interface Config {
  enabled: boolean;
  /** Providers that run their own tools and never call pi's. */
  skipProviders: string[];
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (error: any) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

async function loadImages(blocks: Record<string, any>[]): Promise<any[]> {
  return Promise.all(
    blocks.map(async (block) => {
      if (block.type !== "image" || !block.path) return block;
      const mimeType = await detectSupportedImageMimeTypeFromFile(block.path);
      if (!mimeType) throw new Error(`${block.path} is not a supported image`);
      const image = await resizeImage(await readFile(block.path), mimeType);
      if (!image) throw new Error(`${block.path} could not be made small enough to send`);
      return { type: "image", data: image.data, mimeType: image.mimeType };
    }),
  );
}

export default function (pi: ExtensionAPI): void {
  const root = join(getAgentDir(), "freehand");
  const configPath = join(root, "config.json");
  const config: Config = { enabled: true, skipProviders: ["cursor"], ...JSON.parse(readText(configPath) ?? "{}") };

  let hidden: string[] = [];
  let written: string | undefined;
  let known = new Set<string>();
  let unproven: Edit[] = []; // edits no request has succeeded with yet
  let startedAt = Date.now();

  const transcriptPath = (ctx: ExtensionContext) =>
    join(root, "sessions", ctx.sessionManager.getSessionId(), "transcript.json");

  // Without bash there is nothing to work with, e.g. `pi --tools read`.
  const isActive = (ctx: ExtensionContext) =>
    config.enabled &&
    !config.skipProviders.includes(ctx.model?.provider ?? "") &&
    pi.getActiveTools().includes("bash");

  function apply(ctx: ExtensionContext): boolean {
    const active = isActive(ctx);
    const tools = pi.getActiveTools();
    if (active) {
      const builtin = new Set(
        pi.getAllTools().filter((tool) => tool.sourceInfo.source === "builtin").map((tool) => tool.name),
      );
      const drop = tools.filter((name) => FILE_TOOLS.includes(name) && builtin.has(name));
      if (drop.length) {
        hidden = [...new Set([...hidden, ...drop])];
        pi.setActiveTools(tools.filter((name) => !drop.includes(name)));
      }
    } else if (hidden.length) {
      pi.setActiveTools([...new Set([...hidden, ...tools])]);
      hidden = [];
    }
    if (ctx.hasUI) ctx.ui.setStatus("freehand", active ? "freehand" : undefined);
    return active;
  }

  function statusLine(ctx: ExtensionContext): string {
    const n = (value: number) => value.toLocaleString("en-US");
    const total = { turns: 0, input: 0, cached: 0, output: 0, cost: 0 };
    let context = 0;
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== "message" || entry.message.role !== "assistant") continue;
      const { input, output, cacheRead, cacheWrite, cost } = entry.message.usage;
      context = input + cacheRead + cacheWrite + output;
      total.turns++;
      total.input += input + cacheRead + cacheWrite;
      total.cached += cacheRead;
      total.output += output;
      total.cost += cost.total;
    }
    const window = ctx.model?.contextWindow ? ` / ${n(ctx.model.contextWindow)}` : "";
    const cost = total.cost > 0 ? ` | $${total.cost.toFixed(2)}` : "";
    const minutes = ((Date.now() - startedAt) / 60_000).toFixed(1);
    return (
      `[harness] turn ${total.turns} | context ${n(context)}${window} tokens | ` +
      `total in ${n(total.input)} (cached ${n(total.cached)}) out ${n(total.output)}${cost} | ${minutes} min elapsed`
    );
  }

  pi.on("session_start", (_event, ctx) => {
    apply(ctx);
  });
  pi.on("model_select", (_event, ctx) => {
    apply(ctx);
  });
  pi.on("session_shutdown", (_event, ctx) => {
    // Rebuilt from the session on the next call, so nothing is lost.
    rmSync(dirname(transcriptPath(ctx)), { recursive: true, force: true });
  });

  pi.on("before_agent_start", (event, ctx) => {
    startedAt = Date.now();
    // A plugin that ran earlier may have returned a finished prompt built on pi's default one.
    const options = event.systemPromptOptions;
    const forced = options.forceSystemPrompt;
    options.forceSystemPrompt = undefined;
    const base = event.systemPrompt;
    options.forceSystemPrompt = forced;
    if (!apply(ctx)) return;
    const tools = pi.getActiveTools().filter((name) => name !== "bash");
    const input = { transcriptPath: transcriptPath(ctx), tools, interactive: ctx.hasUI };
    options.customPrompt = freehandPrompt({ ...input, userPrompt: options.customPrompt });
    if (tools.length) options.sections.tools = toolSection(tools, options.toolSnippets, options.toolGuidelines);
    if (forced === undefined) return;
    options.forceSystemPrompt = undefined;
    const ours = event.systemPrompt;
    options.forceSystemPrompt = forced.includes(base)
      ? forced.replace(base, () => ours) // keep what the plugin added around it
      : `${forced}\n\n${freehandPrompt(input)}`;
  });

  // Runs right before each request, so the file is what the model is about to be sent.
  pi.on("context", (_event, ctx) => {
    if (!isActive(ctx)) return;
    const path = transcriptPath(ctx);
    const current = readText(path);
    if (current !== undefined && written !== undefined && current !== written) return; // edited while idle
    const entries = entriesFrom(ctx.sessionManager.buildSessionProjection().entries);
    written = render(entries);
    known = new Set(entries.map((entry) => entry.id));
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, written, { mode: 0o600 });
  });

  pi.on("turn_end", async (event, ctx) => {
    if (!isActive(ctx)) return;
    const drafts = [...event.entries];

    if (event.outcome !== "completed") {
      const message = event.message.role === "assistant" ? (event.message.errorMessage ?? "") : "";
      if (!unproven.length || !/\b(400|422)\b|invalid_request/i.test(message)) return;
      for (const edit of unproven) {
        drafts.push({ type: "context_edit", targetId: edit.targetId, replacement: { content: edit.before as any } });
      }
      unproven = [];
      const text = "[harness] the API rejected your edited transcript.json, so the edit was undone.";
      drafts.push({ type: "custom_message", customType: "freehand", content: text, display: true });
      return { entries: drafts };
    }
    unproven = [];

    const notes: string[] = [];
    const raw = readText(transcriptPath(ctx));
    if (raw !== undefined && written !== undefined && raw !== written) {
      written = raw;
      try {
        const plan = planEdit(entriesFrom(event.context.contextEntries), known, raw);
        const edits = await Promise.all(
          plan.edits.map(async (edit) => ({
            ...edit,
            replacement:
              edit.replacement && typeof edit.replacement.content !== "string"
                ? { content: await loadImages(edit.replacement.content) }
                : edit.replacement,
          })),
        );
        const added = await Promise.all(plan.added.map(loadImages));
        for (const { targetId, replacement } of edits) {
          drafts.push({ type: "context_edit", targetId, replacement: replacement as any });
        }
        for (const content of added) {
          drafts.push({ type: "custom_message", customType: "freehand-item", content, display: false });
        }
        unproven = edits;
        const extra = plan.notes.length ? `; ${plan.notes.join("; ")}` : "";
        notes.push(`[harness] loaded your edited transcript.json (${plan.before} -> ${plan.after} items${extra}).`);
      } catch (error: any) {
        notes.push(
          `[harness] transcript.json was edited but could not be loaded (${error.message}); the previous one is used.`,
        );
      }
    }
    if (event.toolResults.length) notes.push(statusLine(ctx));
    if (notes.length) {
      drafts.push({ type: "custom_message", customType: "freehand", content: notes.join("\n"), display: false });
    }
    return { entries: drafts };
  });

  // The model manages its own context. /compact and recovery from a full window still work.
  pi.on("session_before_compact", (event, ctx) => {
    if (event.reason === "threshold" && isActive(ctx)) return { cancel: true };
  });

  pi.registerCommand("freehand", {
    description: "Turn Freehand mode on or off, or show its state",
    getArgumentCompletions: (prefix) =>
      ["on", "off", "status"].filter((value) => value.startsWith(prefix)).map((value) => ({ value, label: value })),
    handler: async (args, ctx) => {
      const arg = args.trim() || "status";
      if (!["on", "off", "status"].includes(arg)) {
        ctx.ui.notify("Usage: /freehand on|off|status", "error");
        return;
      }
      if (arg !== "status") {
        config.enabled = arg === "on";
        mkdirSync(root, { recursive: true, mode: 0o700 });
        writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
      }
      const provider = ctx.model?.provider ?? "";
      if (apply(ctx)) ctx.ui.notify(`Freehand is on. Transcript: ${transcriptPath(ctx)}`, "info");
      else if (!config.enabled) ctx.ui.notify("Freehand is off", "info");
      else if (config.skipProviders.includes(provider)) {
        ctx.ui.notify(`Freehand is idle: ${provider} runs its own tools, not pi's. Pick another provider with /model`, "warning");
      } else ctx.ui.notify("Freehand is idle: the bash tool is not active", "warning");
    },
  });
}
