import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Request, Response } from "express";
import {
  createUploadAdmissionMiddleware,
  UploadAdmission,
  UploadCapacityError,
} from "./uploadAdmission";
import { MAX_UPLOAD_TOTAL_SIZE_BYTES } from "@shared/uploadLimits";

test("upload admission caps buffered route concurrency and serves queued uploads FIFO", async () => {
  const admission = new UploadAdmission(2, 4);
  const order: number[] = [];
  const firstRelease = await admission.acquire();
  const secondRelease = await admission.acquire();
  const queued = Array.from({ length: 4 }, (_, index) => admission.acquire().then((release) => {
    order.push(index);
    return release;
  }));

  assert.deepEqual(order, []);
  assert.equal(admission.activeCount, 2);
  assert.equal(admission.queuedCount, 4);
  // Each request may briefly hold buffered chunks plus the contiguous file
  // buffer created by Buffer.concat, so this is the conservative file-buffer
  // bound for two simultaneously parsing maximum-sized requests.
  assert.equal(admission.maxConcurrent * MAX_UPLOAD_TOTAL_SIZE_BYTES * 2, 200 * 1024 * 1024);
  await assert.rejects(admission.acquire(), UploadCapacityError);

  firstRelease();
  const thirdRelease = await queued[0];
  assert.deepEqual(order, [0]);
  assert.equal(admission.activeCount, 2, "releasing an existing request admits one queued request");
  secondRelease();
  const fourthRelease = await queued[1];
  thirdRelease();
  const fifthRelease = await queued[2];
  fourthRelease();
  const sixthRelease = await queued[3];
  fifthRelease();
  sixthRelease();
  assert.equal(admission.activeCount, 0);
  assert.equal(admission.queuedCount, 0);
});

test("cancelled queued requests are removed without consuming future capacity", async () => {
  const admission = new UploadAdmission(1, 1);
  const releaseActive = await admission.acquire();
  const controller = new AbortController();
  const cancelled = admission.acquire(controller.signal);
  controller.abort();

  await assert.rejects(cancelled, /cancelled/i);
  assert.equal(admission.queuedCount, 0);

  releaseActive();
  const releaseNext = await admission.acquire();
  assert.equal(admission.activeCount, 1);
  releaseNext();
});

function fakeExchange() {
  const req = Object.assign(new EventEmitter(), { aborted: false }) as unknown as Request;
  const res = Object.assign(new EventEmitter(), {
    destroyed: false,
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: undefined as unknown,
    setHeader(name: string, value: string) { this.headers[name] = value; },
    getHeader(name: string) { return this.headers[name]; },
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { this.body = body; return this; },
  }) as unknown as Response;
  return { req, res };
}

function tick() {
  return new Promise<void>(resolve => setImmediate(resolve));
}

test("HTTP admission returns retryable 503 when the bounded queue is full", async () => {
  const admission = new UploadAdmission(1, 1);
  const middleware = createUploadAdmissionMiddleware(admission);
  const first = fakeExchange();
  const second = fakeExchange();
  const overflow = fakeExchange();
  let admitted = 0;
  middleware(first.req, first.res, () => { admitted++; });
  middleware(second.req, second.res, () => { admitted++; });
  middleware(overflow.req, overflow.res, () => { admitted++; });
  await tick();

  assert.equal(admitted, 1);
  assert.equal(overflow.res.statusCode, 503);
  assert.equal(overflow.res.getHeader("Retry-After"), "2");
  assert.equal((overflow.res as any).body.code, "UPLOAD_CAPACITY_REACHED");

  first.res.emit("finish");
  await tick();
  assert.equal(admitted, 2, "the queued request starts when an active response completes");
  second.res.emit("finish");
  assert.equal(admission.activeCount, 0);
});

test("disconnecting a queued HTTP request frees queue space", async () => {
  const admission = new UploadAdmission(1, 1);
  const middleware = createUploadAdmissionMiddleware(admission);
  const first = fakeExchange();
  const queued = fakeExchange();
  const nextQueued = fakeExchange();
  let queuedNextCalled = 0;
  middleware(first.req, first.res, () => {});
  middleware(queued.req, queued.res, () => { queuedNextCalled++; });
  await tick();

  queued.req.aborted = true;
  queued.req.emit("aborted");
  await tick();
  assert.equal(admission.queuedCount, 0);

  middleware(nextQueued.req, nextQueued.res, () => { queuedNextCalled++; });
  first.res.emit("close");
  await tick();
  assert.equal(queuedNextCalled, 1);
  assert.equal(admission.activeCount, 1);
  nextQueued.res.emit("finish");
  assert.equal(admission.activeCount, 0);
});

test("aborted active responses release their permit exactly once", async () => {
  const admission = new UploadAdmission(1, 0);
  const middleware = createUploadAdmissionMiddleware(admission);
  const active = fakeExchange();
  middleware(active.req, active.res, () => {});
  await tick();

  active.req.aborted = true;
  active.req.emit("aborted");
  active.res.emit("close");
  active.res.emit("finish");
  assert.equal(admission.activeCount, 0);
  const release = await admission.acquire();
  release();
});

