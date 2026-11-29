import assert from "node:assert/strict";
import { test } from "node:test";
import { NativeBridge } from "../src/native-bridge.js";
import { createWindowsBridge, WindowsBridge } from "../src/windows-bridge.js";

// A real child exercises pipe framing and process cleanup without native filesystem access.
const childSource = String.raw`
  import { createInterface } from "node:readline";
  const input = createInterface({ input: process.stdin });
  input.on("line", line => {
    const request = JSON.parse(line);
    const reply = result => process.stdout.write(JSON.stringify({ id: request.id, ok: true, result }) + "\n");
    switch (request.op) {
      case "echo": reply(request.value); break;
      case "error": process.stdout.write(JSON.stringify({ id: request.id, ok: false, error: "operation refused" }) + "\n"); break;
      case "delay": setTimeout(() => reply("finished"), 50); break;
      case "malformed": process.stdout.write("{broken}\n"); break;
      case "mismatch": process.stdout.write(JSON.stringify({ id: request.id + 1, ok: true, result: null }) + "\n"); break;
      case "extra-field": process.stdout.write(JSON.stringify({ id: request.id, ok: true, result: null, extra: true }) + "\n"); break;
      case "exit": process.exit(7); break;
      case "partial-exit": process.stdout.write('{"id":', () => process.exit(0)); break;
      case "oversized": process.stdout.write("x".repeat(2 * 1024 * 1024 + 1) + "\n"); break;
      case "split-unicode": {
        const response = Buffer.from(JSON.stringify({ id: request.id, ok: true, result: "café 🐈" }) + "\n");
        const split = response.indexOf(Buffer.from("🐈")) + 2;
        process.stdout.write(response.subarray(0, split));
        setTimeout(() => process.stdout.write(response.subarray(split)), 10);
        break;
      }
      default: throw new Error("Unknown fixture operation");
    }
  });
`;

function bridge(): NativeBridge {
  return new NativeBridge(process.execPath, ["--input-type=module", "-e", childSource]);
}

test("native transport returns exact replies and confirms repeated clean close", async () => {
  const native = bridge();
  try {
    assert.ok(native.pid);
    assert.deepEqual(await native.request("echo", { value: { message: "hello", empty: null } }), { message: "hello", empty: null });
    assert.equal(await native.request("echo", { value: false }), false);
    native.assertAlive();
  } finally {
    await native.close();
  }
  await native.close();
  assert.throws(() => native.request("echo", { value: 1 }), /lease is closed/);
});

test("native operation refusal permits a later serialized operation", async () => {
  const native = bridge();
  try {
    await assert.rejects(native.request("error"), /operation refused/);
    assert.equal(await native.request("echo", { value: "after refusal" }), "after refusal");
  } finally {
    await native.close();
  }
});

test("native transport refuses overlapping operations and closing during an operation", async () => {
  const native = bridge();
  try {
    const pending = native.request("delay");
    assert.throws(() => native.request("echo", { value: "overlap" }), /must be serialized/);
    await assert.rejects(native.close(), /during a native operation/);
    assert.equal(await pending, "finished");
  } finally {
    await native.close();
  }
});

test("native transport preserves Unicode split between pipe chunks", async () => {
  const native = bridge();
  try {
    assert.equal(await native.request("split-unicode"), "café 🐈");
  } finally {
    await native.close();
  }
});

for (const [operation, error] of [
  ["malformed", /invalid protocol data/],
  ["extra-field", /invalid protocol data/],
  ["mismatch", /does not match/],
  ["exit", /bridge exited/],
  ["partial-exit", /bridge exited/],
  ["oversized", /exceeds its bound/],
] as const) {
  test(`native transport rejects ${operation} and retains cleanup uncertainty`, async () => {
    const native = bridge();
    await assert.rejects(native.request(operation), error);
    assert.throws(() => native.assertAlive(), error);
    await assert.rejects(native.close(), /cleanup was not confirmed/);
  });
}

test("native transport rejects oversized requests before occupying its operation slot", async () => {
  const native = bridge();
  try {
    assert.throws(() => native.request("echo", { value: "x".repeat(2 * 1024 * 1024) }), /request exceeds its bound/);
    assert.equal(await native.request("echo", { value: "still usable" }), "still usable");
  } finally {
    await native.close();
  }
});

test("Windows factory uses shared transport and confirms native bridge shutdown", { skip: process.platform !== "win32" }, async () => {
  const native = await createWindowsBridge();
  assert.ok(native instanceof WindowsBridge);
  assert.ok(native instanceof NativeBridge);
  await native.close();
  await native.close();
});
