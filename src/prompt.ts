// Adapted from Microsoft Freehand's prompt.md (MIT, see THIRD_PARTY_NOTICES.md).
const IMAGE = '{"role": "user", "content": [{"type": "image", "path": "/absolute/path.png"}]}';
const OPENING = "You are a coding agent. You run inside a minimal framework:";

export interface PromptInput {
  transcriptPath: string;
  tools: string[];
  interactive: boolean;
  userPrompt?: string;
}

export function freehandPrompt({ transcriptPath, tools, interactive, userPrompt }: PromptInput): string {
  const parts = [
    `${OPENING} one loop that sends this conversation to you, executes the tools you call, and appends their results. Nothing else is decided for you. How you approach the task, how you use your context, and so on are all yours to manage. We do not restrict how you complete the task; your goal is to complete it as efficiently and accurately as possible, giving it your best effort.`,
    tools.length ? "Tools: bash, and the ones listed under <tools>." : "Tool: bash.",
    `Your editable context is stored in ${transcriptPath}. The framework writes it before every call. You can edit it to remove or shorten anything; if the file changes, your version is what gets sent next. Keep the id of every item you keep. Items without an id are new and go at the end; the order of the others is fixed. Good context management should reduce overhead and remove irrelevant information from the context so you can stay more focused and do better work. To view an image, add the item ${IMAGE}; you will see it on the next turn.`,
    "After each turn the framework appends one line with the turn number, the current context size, tokens and cost so far, and elapsed time. When the task is done, reply without calling a tool: that reply ends the task, so say what was produced and where.",
  ];
  if (interactive) {
    parts.push(
      "This is an interactive session with a person. A reply without a tool call ends your turn and is shown to them; their next message continues the session.",
    );
  }
  if (userPrompt && !userPrompt.startsWith(OPENING)) parts.push(userPrompt);
  return parts.join("\n\n");
}

/** pi leaves tool snippets and rules out of a custom prompt, so plugin tools get their own section. */
export function toolSection(
  tools: string[],
  snippets: Record<string, string>,
  guidelines: Record<string, string[]>,
): string {
  const list = tools.map((name) => (snippets[name] ? `- ${name}: ${snippets[name]}` : `- ${name}`));
  const rules = [...new Set(tools.flatMap((name) => guidelines[name] ?? []))].map((rule) => `- ${rule}`);
  return [list.join("\n"), ...(rules.length ? [rules.join("\n")] : [])].join("\n\n");
}
