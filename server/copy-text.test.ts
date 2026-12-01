import test from "node:test";
import assert from "node:assert/strict";
import { copyText } from "../client/src/lib/copyText";

test("successful clipboard write does not call the fallback", async () => {
  const text = "[DELETED: original][ADDED: accepted replacement]";
  await copyText(text, async value => { assert.equal(value, text); }, () => {
    assert.fail("Fallback should not run");
  });
});

test("denied or unavailable clipboard access can use the fallback", async () => {
  for (const write of [undefined, async () => { throw new Error("Denied"); }]) {
    let calls = 0;
    await copyText("accepted edits", write, text => {
      calls++;
      assert.equal(text, "accepted edits");
      return true;
    });
    assert.equal(calls, 1);
  }
});

test("false and throwing fallback results never report copy success", async () => {
  for (const fallback of [() => false, () => { throw new Error("Unsupported"); }]) {
    await assert.rejects(copyText("accepted edits", async () => { throw new Error("Denied"); }, fallback), /Allow clipboard access/);
  }
});
