import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import type { Request } from "express";
import { MAX_UPLOAD_TOTAL_SIZE_BYTES } from "@shared/uploadLimits";
import { AggregateLimitedMemoryStorage, UploadRequestTooLargeError } from "./uploadStorage";

function storeChunk(
  storage: AggregateLimitedMemoryStorage,
  req: Request,
  chunk: Buffer,
): Promise<Partial<Express.Multer.File>> {
  return new Promise((resolve, reject) => {
    const stream = Readable.from([chunk]);
    storage._handleFile(req, {
      fieldname: "files",
      originalname: "fixture.pdf",
      encoding: "7bit",
      mimetype: "application/pdf",
      stream,
    } as Express.Multer.File, (error, info) => error ? reject(error) : resolve(info || {}));
  });
}

test("aggregate upload storage accepts file content exactly at its request limit", async () => {
  const storage = new AggregateLimitedMemoryStorage();
  const req = {} as Request;
  const belowLimit = await storeChunk(storage, req, Buffer.alloc(MAX_UPLOAD_TOTAL_SIZE_BYTES - 1));
  const finalByte = await storeChunk(storage, req, Buffer.from([1]));

  assert.equal(belowLimit.size, MAX_UPLOAD_TOTAL_SIZE_BYTES - 1);
  assert.equal(finalByte.size, 1);
});

test("aggregate upload storage rejects the first byte above its request limit", async () => {
  const storage = new AggregateLimitedMemoryStorage();
  const req = {} as Request;
  await storeChunk(storage, req, Buffer.alloc(MAX_UPLOAD_TOTAL_SIZE_BYTES));

  await assert.rejects(
    storeChunk(storage, req, Buffer.from([1])),
    (error: unknown) => error instanceof UploadRequestTooLargeError
      && error.status === 413
      && error.code === "LIMIT_UPLOAD_TOTAL_SIZE",
  );
});
