import assert from "node:assert/strict";
import test from "node:test";
import { type Entry, planEdit, render } from "../src/transcript.ts";

const thinking = { type: "thinking", thinking: "hm", thinkingSignature: "sig" };
const call = (id: string) => ({ type: "toolCall", id, name: "bash", arguments: { command: "ls" }, thoughtSignature: "t" });
const entries: Entry[] = [
  { id: "u1", role: "user", content: "do it", editable: true },
  { id: "a1", role: "assistant", content: [thinking, { type: "text", text: "ok" }, call("c1"), call("c2")], editable: true },
  { id: "r1", role: "toolResult", toolCallId: "c1", content: [{ type: "text", text: "long" }], editable: true },
  { id: "r2", role: "toolResult", toolCallId: "c2", content: [{ type: "image", data: "AAAA", mimeType: "image/png" }], editable: true },
  { id: "b1", role: "bashExecution", content: "$ ls\nx", editable: false },
];
const known = new Set(entries.map((entry) => entry.id));

function edit(change: (items: any[]) => any[] | void, ids: ReadonlySet<string> = known) {
  const file = JSON.parse(render(entries));
  file.items = change(file.items) ?? file.items;
  return planEdit(entries, ids, JSON.stringify(file));
}
const target = (plan: ReturnType<typeof edit>, id: string) => plan.edits.find((e) => e.targetId === id);

test("an untouched file changes nothing, and hides signatures and image bytes", () => {
  assert.deepEqual(edit(() => {}).edits, []);
  assert.doesNotMatch(render(entries), /sig|AAAA/);
});

test("a shortened result is replaced", () => {
  const plan = edit((items) => void (items[2].content = "short"));
  assert.deepEqual(plan.edits.map((e) => [e.targetId, e.replacement]), [["r1", { content: [{ type: "text", text: "short" }] }]]);
});

test("dropping a call's message drops its results", () => {
  const plan = edit((items) => items.filter((item) => item.id !== "a1"));
  assert.deepEqual(plan.edits.map((e) => [e.targetId, e.replacement]), [["a1", null], ["r1", null], ["r2", null]]);
  assert.equal(plan.after, 2);
});

test("dropping only a result leaves a stub", () => {
  const plan = edit((items) => items.filter((item) => item.id !== "r1"));
  assert.deepEqual(target(plan, "r1")!.replacement, { content: [{ type: "text", text: "[removed]" }] });
});

test("removing one call keeps reasoning and signatures and drops that result", () => {
  const plan = edit((items) => void (items[1].content = [items[1].content[2]]));
  assert.deepEqual(target(plan, "a1")!.replacement, { content: [thinking, call("c1")] });
  assert.equal(target(plan, "r2")!.replacement, null);
  assert.equal(target(plan, "r1"), undefined);
});

test("shortened call arguments keep the rest of the call", () => {
  const plan = edit((items) => void (items[1].content[2].arguments = { command: "…" }));
  const content = target(plan, "a1")!.replacement!.content as any[];
  assert.deepEqual(content[2], { ...call("c1"), arguments: { command: "…" } });
});

test("entries newer than the file are left alone", () => {
  const plan = edit((items) => items.slice(0, 1), new Set(["u1"]));
  assert.deepEqual(plan.edits, []);
});

test("new items are appended", () => {
  const plan = edit((items) => [{ role: "user", content: "note" }, ...items]);
  assert.deepEqual(plan.added, [[{ type: "text", text: "note" }]]);
  assert.deepEqual(plan.edits, []);
});

test("read-only items and reordering are reported, not applied", () => {
  const plan = edit((items) => items.filter((item) => item.id !== "b1").reverse());
  assert.deepEqual(plan.edits, []);
  assert.equal(plan.notes.length, 2);
});

test("bad files are refused", () => {
  assert.throws(() => planEdit(entries, known, "{"), SyntaxError);
  assert.throws(() => edit((items) => items.slice(1)), /first item/);
  assert.throws(() => edit((items) => [...items, items[0]]), /twice/);
  assert.throws(() => edit((items) => [...items, { id: "zz", content: "x" }]), /not in the transcript/);
  assert.throws(() => edit((items) => void items[1].content.push(call("c9"))), /not added/);
});
