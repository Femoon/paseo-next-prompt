import assert from "node:assert/strict";
import { test } from "node:test";
import { encode } from "gpt-tokenizer/encoding/o200k_base";
import { readContext, shake } from "../server/turn";

type Timeline = Parameters<typeof readContext>[0];

function conversation(count = 500) {
  const entries = Array.from({ length: count }, (_, i) => {
    const turnId = String(i + 1);
    return [
      { turnId, seqEnd: i * 2 + 1, item: { type: "user_message",
        text: i === 0 ? "最初的目标" : i === count - 1 ? "只检查，不要提交" : "中间问题" + i } },
      { turnId, seqEnd: i * 2 + 2, item: { type: "assistant_message",
        text: i === count - 1 ? "最终回答" + "举个例子".repeat(500) + "仍有测试未通过" : "好的".repeat(600) } },
    ];
  }).flat();
  const directions: string[] = [];
  let epoch = "a";
  const timeline = {
    async refetch({ direction, cursor, limit }: { direction: string; cursor?: { seq: number }; limit: number }) {
      directions.push(direction);
      const end = direction === "after" ? Math.min(entries.length, limit) : (cursor?.seq ?? entries.length + 1) - 1;
      const start = Math.max(0, end - limit);
      return {
        entries: entries.slice(start, end), epoch: direction === "after" ? epoch : "a",
        hasOlder: start > 0, startCursor: { seq: start + 1, epoch: "a" }, window: { maxSeq: entries.length },
      };
    },
  } as unknown as Timeline;
  return { timeline, directions, entries, changeEpoch: () => { epoch = "b"; } };
}

test("direct prediction uses at most two timeline reads and retains goal, latest instruction and final answer", async () => {
  const { timeline, directions } = conversation();
  const signal = new AbortController().signal;
  const result = await readContext(timeline, "500", signal, "direct");
  assert.deepEqual(directions, ["tail", "after"]);
  assert.ok(result && encode(result.prompt).length <= 1024);
  assert.equal(result.request, "只检查，不要提交");
  assert.match(result.prompt, /最初的目标.*只检查，不要提交.*最终回答.*仍有测试未通过/);
  directions.length = 0;
  const original = await readContext(timeline, "500", signal);
  assert.equal(directions.length, 6);
  assert.ok(original && encode(original.prompt).length > 1024);
});

test("medium-length conversations still need only the tail page", async () => {
  const { timeline, directions } = conversation(50);
  const result = await readContext(timeline, "50", new AbortController().signal, "direct");
  assert.ok(result);
  assert.deepEqual(directions, ["tail"]);
});

test("overlapping first and last pages retain the first real goal once and exclude internal turns", async () => {
  const { timeline, entries } = conversation(63);
  entries[0].item.text = "[paseo-internal] automated";
  entries[1].item.text = "internal answer";
  entries[2].item.text = "用户最初需求";
  // Keep the overlapping entries within the recent-user budget.
  for (const entry of entries.slice(8, -2)) if (entry.item.type === "user_message") entry.item.text = "[genui] ignored";
  const result = await readContext(timeline, "63", new AbortController().signal, "direct");
  assert.ok(result);
  assert.doesNotMatch(result.prompt, /internal/);
  assert.equal(result.prompt.split("用户最初需求").length, 2);
  assert.equal(result.prompt.split("中间问题3\"").length, 2);
});

test("cancellation, stale pages, superseded turns and automated prompts cannot trigger prediction", async () => {
  const { timeline, changeEpoch, directions, entries } = conversation();
  const controller = new AbortController();
  const read = (turnId: string) => readContext(timeline, turnId, controller.signal, "direct");
  changeEpoch();
  assert.equal(await read("500"), null);
  assert.equal(await read("499"), null);
  entries.at(-2)!.item.text = "[genui] automated";
  assert.equal(await read("500"), null);
  directions.length = 0;
  controller.abort();
  assert.equal(await read("500"), null);
  assert.equal(directions.length, 0);
});

test("single-turn requests use spare user tokens without exceeding the JSON budget", () => {
  const text = "检查".repeat(500) + "暂不改动";
  const prompt = shake([
    { role: "user", text },
    { role: "tool", text: "shell failed ".repeat(100) },
    { role: "assistant", text: "问题在这里".repeat(500) },
  ], "direct");
  assert.ok(prompt && encode(prompt).length <= 1024);
  assert.match(prompt, /暂不改动/);
  assert.ok(encode(JSON.parse(prompt)[0].text).length > 320);
});
