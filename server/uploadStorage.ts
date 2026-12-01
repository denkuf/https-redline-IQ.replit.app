import type { Request } from "express";
import type { StorageEngine } from "multer";
import {
  MAX_UPLOAD_TOTAL_SIZE_BYTES,
  MAX_UPLOAD_TOTAL_SIZE_LABEL,
} from "@shared/uploadLimits";

interface UploadBudget {
  bufferedBytes: number;
  exceeded: boolean;
}

export class UploadRequestTooLargeError extends Error {
  readonly status = 413;
  readonly code = "LIMIT_UPLOAD_TOTAL_SIZE";

  constructor() {
    super(`Combined uploaded files exceed the ${MAX_UPLOAD_TOTAL_SIZE_LABEL} per-request limit.`);
    this.name = "UploadRequestTooLargeError";
  }
}

/**
 * Memory storage with one shared byte budget across all files in a request.
 * Once exceeded, subsequent chunks are drained but never retained.
 */
export class AggregateLimitedMemoryStorage implements StorageEngine {
  private readonly budgets = new WeakMap<Request, UploadBudget>();

  _handleFile(
    req: Request,
    file: Express.Multer.File,
    callback: (error?: any, info?: Partial<Express.Multer.File>) => void,
  ): void {
    let budget = this.budgets.get(req);
    if (!budget) {
      budget = { bufferedBytes: 0, exceeded: false };
      this.budgets.set(req, budget);
    }

    const chunks: Buffer[] = [];
    let fileSize = 0;
    let callbackCalled = false;
    const finish = (error?: Error, info?: Partial<Express.Multer.File>) => {
      if (callbackCalled) return;
      callbackCalled = true;
      callback(error, info);
    };

    file.stream.on("data", (chunk: Buffer) => {
      if (budget!.exceeded) return;
      if (budget!.bufferedBytes + chunk.length > MAX_UPLOAD_TOTAL_SIZE_BYTES) {
        budget!.exceeded = true;
        chunks.length = 0;
        fileSize = 0;
        finish(new UploadRequestTooLargeError());
        return;
      }
      budget!.bufferedBytes += chunk.length;
      fileSize += chunk.length;
      chunks.push(chunk);
    });

    file.stream.once("error", (error) => finish(error));
    file.stream.once("end", () => {
      if (budget!.exceeded) return;
      finish(undefined, { buffer: Buffer.concat(chunks, fileSize), size: fileSize });
    });
  }

  _removeFile(
    _req: Request,
    file: Express.Multer.File,
    callback: (error: Error | null) => void,
  ): void {
    delete (file as any).buffer;
    callback(null);
  }
}
