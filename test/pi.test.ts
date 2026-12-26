// Runs the real pi against a scripted OpenAI-compatible server.
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const noPi = spawnSync("pi", ["--version"]).status !== 0 && "pi is not installed";
const extension = join(import.meta.dirname, "..", "src", "index.ts");
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** A script step: a bash command, a final reply, or an API rejection. */
type Step = { bash: string } | { say: string } | { reject: true };

async function run(steps: Step[], prompts = ["go"], extra: string[] = [], provider = "mock", plugin?: string) {
  const dir = mkdtempSync(join(tmpdir(), "pi-freehand-"));
  const requests: any[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const request = JSON.parse(body);
      const step = steps[requests.length] ?? { say: "out of steps" };
      requests.push(request);
      if ("reject" in step) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "bad input", type: "invalid_request_error" } }));
        return;
      }
      const path = /stored in (\S+transcript\.json)/.exec(JSON.stringify(request.messages[0]))?.[1] ?? "";
      const delta =
        "bash" in step
          ? {
              tool_calls: [
                {
                  index: 0,
                  id: `call_${requests.length}`,
                  type: "function",
                  function: { name: "bash", arguments: JSON.stringify({ command: step.bash.replaceAll("$T", path) }) },
                },
              ],
            }
          : { content: step.say };
      const send = (value: object) => res.write(`data: ${JSON.stringify(value)}\n\n`);
      res.writeHead(200, { "content-type": "text/event-stream" });
      send({ id: "x", choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] });
      send({ id: "x", choices: [{ index: 0, delta: {}, finish_reason: "bash" in step ? "tool_calls" : "stop" }] });
      send({ id: "x", choices: [], usage: { prompt_tokens: 1000, completion_tokens: 10, total_tokens: 1010 } });
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  writeFileSync(
    join(dir, "models.json"),
    JSON.stringify({
      providers: {
        [provider]: {
          baseUrl: `http://127.0.0.1:${port}/v1`,
          api: "openai-completions",
          apiKey: "x",
          models: [{ id: "m", input: ["text", "image"], contextWindow: 100000 }],
        },
      },
    }),
  );
  writeFileSync(join(dir, "AGENTS.md"), "house rule: be kind\n");
  writeFileSync(join(dir, "p.png"), Buffer.from(PNG, "base64"));
  if (plugin) writeFileSync(join(dir, "plugin.ts"), plugin);
  const plugins = plugin ? ["-e", join(dir, "plugin.ts")] : [];
  let output = "";
  try {
    for (const [index, prompt] of prompts.entries()) {
      output += await new Promise<string>((resolve) => {
        const args = ["-p", "--model", `${provider}/m`, ...plugins, "-e", extension, ...extra, ...(index ? ["-c"] : []), prompt];
        const env = { ...process.env, PI_CODING_AGENT_DIR: dir };
        const child = execFile("pi", args, { cwd: dir, env, timeout: 40_000 }, (_error, out, err) => resolve(out + err));
        child.stdin?.end();
      });
    }
    const sessions = join(dir, "freehand", "sessions");
    return { requests, output, leftover: existsSync(sessions) ? readdirSync(sessions) : [] };
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const js = (code: string) =>
  `node -e 'const fs=require("fs"),p="$T",t=JSON.parse(fs.readFileSync(p));${code};fs.writeFileSync(p,JSON.stringify(t))'`;
const text = (request: any) => JSON.stringify(request.messages);
const toolNames = (request: any) => (request.tools ?? []).map((tool: any) => tool.function.name);
const options = { skip: noPi, concurrency: true };

test("pi", options, async (t) => {
  await Promise.all([
    t.test("the model edits its own context", async () => {
      const { requests, output, leftover } = await run([
        { bash: "echo BIG-$((40+2))" },
        {
          bash: js(
            `t.items.find(i=>i.role==="toolResult").content="tiny";t.items.push({role:"user",content:[{type:"text",text:"remember 7"},{type:"image",path:process.cwd()+"/p.png"}]})`,
          ),
        },
        { bash: "echo oops > $T" },
        { bash: js(`t.items=t.items.filter(i=>!JSON.stringify(i).includes("BIG"))`) },
        { say: "all done" },
      ]);
      assert.equal(requests.length, 5, output);
      assert.match(output, /all done/);
      assert.deepEqual(toolNames(requests[0]), ["bash"]);
      const system = JSON.stringify(requests[0].messages[0]);
      assert.match(system, /minimal framework/);
      assert.match(system, /house rule: be kind/);
      assert.doesNotMatch(system, /interactive session/);

      assert.match(text(requests[1]), /BIG-42/);
      assert.match(text(requests[1]), /\[harness\] turn 1 \| context 1,010 \/ 100,000 tokens/);
      assert.doesNotMatch(text(requests[2]), /BIG-42/);
      assert.match(text(requests[2]), /tiny/);
      assert.match(text(requests[2]), /remember 7/);
      assert.match(text(requests[2]), /data:image\/png;base64/);
      assert.match(text(requests[2]), /loaded your edited transcript\.json/);
      assert.match(text(requests[3]), /could not be loaded/);
      assert.match(text(requests[3]), /remember 7/);
      assert.doesNotMatch(text(requests[4]), /call_1"/);
      assert.match(text(requests[4]), /call_3"/);
      assert.deepEqual(leftover, []);
    }),

    t.test("edits survive resume", async () => {
      const { requests, output } = await run(
        [
          { bash: "echo BIG-$((40+2))" },
          { bash: js(`t.items.find(i=>i.role==="toolResult").content="tiny"`) },
          { say: "one" },
          { say: "two" },
        ],
        ["go", "again"],
      );
      assert.equal(requests.length, 4, output);
      assert.match(text(requests[3]), /again/);
      assert.match(text(requests[3]), /tiny/);
      assert.doesNotMatch(text(requests[3]), /BIG-42/);
      assert.equal(text(requests[3]).match(/minimal framework/g)?.length, 1);
    }),

    t.test("an edit the API rejects is undone", async () => {
      const { requests, output } = await run(
        [
          { bash: "echo BIG-$((40+2))" },
          { bash: js(`t.items.find(i=>i.role==="toolResult").content="tiny"`) },
          { reject: true },
          { say: "recovered" },
        ],
        ["go", "again"],
      );
      assert.equal(requests.length, 4, output);
      assert.match(text(requests[2]), /tiny/);
      assert.match(text(requests[3]), /BIG-42/);
      assert.match(text(requests[3]), /the edit was undone/);
    }),

    t.test("keeps what an earlier plugin added to the prompt", async () => {
      const plugin = `export default (pi) => pi.on("before_agent_start", (event) => ({ systemPrompt: event.systemPrompt + "\\n\\nplugin says $& hi" }));`;
      const { requests, output } = await run([{ say: "hi" }], ["go"], [], "mock", plugin);
      assert.equal(requests.length, 1, output);
      const system = JSON.stringify(requests[0].messages[0]);
      assert.match(system, /minimal framework.*house rule: be kind.*plugin says \$& hi/);
      assert.doesNotMatch(system, /running inside pi/);
    }),

    t.test("adds to a prompt an earlier plugin replaced", async () => {
      const plugin = `export default (pi) => pi.on("before_agent_start", () => ({ systemPrompt: "you are a pirate" }));`;
      const { requests, output } = await run([{ say: "hi" }], ["go"], [], "mock", plugin);
      assert.equal(requests.length, 1, output);
      assert.match(JSON.stringify(requests[0].messages[0]), /you are a pirate.*minimal framework/);
    }),

    t.test("stays out of the way without bash", async () => {
      const { requests, output } = await run([{ say: "hi" }], ["go"], ["--tools", "read"]);
      assert.equal(requests.length, 1, output);
      assert.deepEqual(toolNames(requests[0]), ["read"]);
      assert.doesNotMatch(text(requests[0]), /minimal framework/);
    }),

    t.test("stays out of the way for a skipped provider", async () => {
      const { requests, output } = await run([{ say: "hi" }], ["go"], [], "cursor");
      assert.equal(requests.length, 1, output);
      assert.ok(toolNames(requests[0]).includes("edit"));
      assert.doesNotMatch(text(requests[0]), /minimal framework/);
    }),
  ]);
});
