import assert from "node:assert/strict";
import test from "node:test";
import nodemailer from "nodemailer";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { insertContractSchema } from "../shared/schema";

test("generated database schemas validate with the upgraded Zod", () => {
  const input = { name: "Example contract", extractedText: "Example agreement text." };
  assert.deepEqual(insertContractSchema.parse(input), input);
  assert.equal(insertContractSchema.safeParse({ name: "Missing contract text" }).success, false);
  assert.equal(insertContractSchema.safeParse({ ...input, version: "not a number" }).success, false);
});

test("oversized constrained arrays fail without accumulating per-element errors", () => {
  const result = z.array(z.string()).max(2).safeParse(Array(10_000).fill(42));
  assert.equal(result.success, false);
  if (!result.success) {
    assert.equal(result.error.issues.length, 1);
    assert.equal(result.error.issues[0].code, "too_big");
  }
});

test("form resolver supports generated Zod 4 schemas", async () => {
  const resolver = zodResolver(insertContractSchema.pick({ name: true, extractedText: true }));
  const options = { fields: {}, shouldUseNativeValidation: false };
  const input = { name: "Example contract", extractedText: "Contract text" };
  const valid = await resolver(input, undefined, options);
  assert.deepEqual(valid.values, input);
  assert.deepEqual(valid.errors, {});
  const invalid = await resolver({ name: "Example contract" } as typeof input, undefined, options);
  assert.ok(invalid.errors.extractedText);
});

test("upgraded Nodemailer composes transactional messages without external delivery", async () => {
  const transport = nodemailer.createTransport({ streamTransport: true, buffer: true });
  const info = await transport.sendMail({
    from: '"RedlineIQ" <sender@example.com>',
    to: "recipient@example.com",
    subject: "Password reset",
    text: "Use your private reset link.",
    html: "<p>Use your private reset link.</p>",
  });
  assert.deepEqual(info.envelope, { from: "sender@example.com", to: ["recipient@example.com"] });
  const message = info.message.toString();
  assert.match(message, /Subject: Password reset/);
  assert.match(message, /Content-Type: multipart\/alternative/);
  assert.match(message, /Use your private reset link/);
});

test("recipient group comments cannot redirect mail to a display-text address", async () => {
  const transport = nodemailer.createTransport({ jsonTransport: true });
  const info = await transport.sendMail({
    from: "sender@example.com",
    to: "G: (a; <evil@example.net>) <recipient@example.com>;",
    subject: "Private message",
    text: "Only the intended recipient should receive this.",
  });
  assert.deepEqual(info.envelope.to, ["recipient@example.com"]);
});
