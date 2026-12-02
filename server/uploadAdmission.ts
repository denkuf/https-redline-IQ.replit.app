import type { RequestHandler } from "express";

export const MAX_CONCURRENT_UPLOADS_PER_PROCESS = 2;
export const MAX_QUEUED_UPLOADS_PER_PROCESS = 4;

export class UploadCapacityError extends Error {
  readonly status = 503;
  readonly code = "UPLOAD_CAPACITY_REACHED";

  constructor() {
    super("Uploads are busy right now. Please retry in a moment.");
    this.name = "UploadCapacityError";
  }
}

export class UploadAdmissionCancelledError extends Error {
  constructor() {
    super("The upload request was cancelled before it could be processed.");
    this.name = "UploadAdmissionCancelledError";
  }
}

type Release = () => void;

interface Waiter {
  signal?: AbortSignal;
  resolve: (release: Release) => void;
  reject: (error: Error) => void;
  onAbort?: () => void;
}

/**
 * Process-local FIFO admission control. The permit is held until the HTTP
 * response ends, so multipart buffers and in-flight upload processing remain
 * inside the same memory/concurrency budget.
 */
export class UploadAdmission {
  private active = 0;
  private readonly queue: Waiter[] = [];

  constructor(
    readonly maxConcurrent = MAX_CONCURRENT_UPLOADS_PER_PROCESS,
    readonly maxQueued = MAX_QUEUED_UPLOADS_PER_PROCESS,
  ) {
    if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) {
      throw new Error("Upload concurrency must be a positive integer.");
    }
    if (!Number.isInteger(maxQueued) || maxQueued < 0) {
      throw new Error("Upload queue capacity must be a non-negative integer.");
    }
  }

  get activeCount(): number {
    return this.active;
  }

  get queuedCount(): number {
    return this.queue.length;
  }

  acquire(signal?: AbortSignal): Promise<Release> {
    if (signal?.aborted) return Promise.reject(new UploadAdmissionCancelledError());
    if (this.active < this.maxConcurrent) {
      this.active++;
      return Promise.resolve(this.createRelease());
    }
    if (this.queue.length >= this.maxQueued) {
      return Promise.reject(new UploadCapacityError());
    }

    return new Promise<Release>((resolve, reject) => {
      const waiter: Waiter = { signal, resolve, reject };
      if (signal) {
        waiter.onAbort = () => {
          const index = this.queue.indexOf(waiter);
          if (index >= 0) this.queue.splice(index, 1);
          reject(new UploadAdmissionCancelledError());
        };
        signal.addEventListener("abort", waiter.onAbort, { once: true });
      }
      this.queue.push(waiter);
    });
  }

  private createRelease(): Release {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
      this.dispatch();
    };
  }

  private dispatch(): void {
    while (this.active < this.maxConcurrent && this.queue.length > 0) {
      const waiter = this.queue.shift()!;
      if (waiter.onAbort) waiter.signal?.removeEventListener("abort", waiter.onAbort);
      if (waiter.signal?.aborted) {
        waiter.reject(new UploadAdmissionCancelledError());
        continue;
      }
      this.active++;
      waiter.resolve(this.createRelease());
    }
  }
}

export function createUploadAdmissionMiddleware(admission: UploadAdmission): RequestHandler {
  return (req, res, next) => {
    const controller = new AbortController();
    const abortQueuedRequest = () => controller.abort();
    req.once("aborted", abortQueuedRequest);

    void admission.acquire(controller.signal).then((release) => {
      req.removeListener("aborted", abortQueuedRequest);
      let released = false;
      const releaseOnce = () => {
        if (released) return;
        released = true;
        req.removeListener("aborted", releaseOnce);
        res.removeListener("finish", releaseOnce);
        res.removeListener("close", releaseOnce);
        release();
      };
      if (req.aborted || res.destroyed) {
        releaseOnce();
        return;
      }
      req.once("aborted", releaseOnce);
      res.once("finish", releaseOnce);
      res.once("close", releaseOnce);
      next();
    }).catch((error: unknown) => {
      req.removeListener("aborted", abortQueuedRequest);
      if (req.aborted || error instanceof UploadAdmissionCancelledError) return;
      if (error instanceof UploadCapacityError) {
        res.setHeader("Retry-After", "2");
        res.status(error.status).json({ code: error.code, message: error.message });
        return;
      }
      next(error);
    });
  };
}
