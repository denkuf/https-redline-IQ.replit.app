import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { MAX_UPLOAD_FILE_SIZE_BYTES, MAX_UPLOAD_FILE_SIZE_LABEL } from "../shared/uploadLimits";
import { getOversizedFileMessage, mergeSelectedFiles, partitionUploadFiles } from "../client/src/lib/uploadSizeValidation";

test("the exact shared size limit is accepted and larger files are identified", () => {
  const atLimit = { name: "exact-limit.pdf", size: MAX_UPLOAD_FILE_SIZE_BYTES };
  const overLimit = { name: "large-contract.pdf", size: MAX_UPLOAD_FILE_SIZE_BYTES + 1 };

  assert.equal(getOversizedFileMessage(atLimit), null);
  const message = getOversizedFileMessage(overLimit);
  assert.ok(message);
  assert.ok(message.includes(overLimit.name));
  assert.ok(message.includes(MAX_UPLOAD_FILE_SIZE_LABEL));
  assert.ok(message.includes("20.01 MB"));
  assert.match(message, /Choose a smaller file/i);
});

test("mixed multi-file selections reject only oversized files", () => {
  const withinLimit = { name: "main-contract.pdf", size: MAX_UPLOAD_FILE_SIZE_BYTES };
  const oversized = { name: "large-exhibit.pdf", size: MAX_UPLOAD_FILE_SIZE_BYTES + 1 };
  const smallerExhibit = { name: "schedule.pdf", size: 1000 };

  const result = partitionUploadFiles([withinLimit, oversized, smallerExhibit]);
  assert.deepEqual(result.accepted, [withinLimit, smallerExhibit]);
  assert.deepEqual(result.oversized, [oversized]);

  const previousSelection = { name: "previous.pdf", size: 500 };
  const updatedSelection = mergeSelectedFiles([previousSelection], result.accepted, 5);
  assert.deepEqual(updatedSelection, [previousSelection, withinLimit, smallerExhibit]);
});

test("all file-upload flows validate size before selecting a file", () => {
  const uploadFlows = [
    "client/src/components/FileUpload.tsx",
    "client/src/pages/QuickScan.tsx",
    "client/src/pages/ContractAnalysis.tsx",
    "client/src/pages/ContractCompare.tsx",
    "client/src/pages/Emergency.tsx",
    "client/src/pages/NegotiationCoach.tsx",
  ];

  for (const path of uploadFlows) {
    const source = readFileSync(resolve(process.cwd(), path), "utf8");
    assert.ok(source.includes("getOversizedFileMessage"), `${path} must validate selected file size`);
  }
});
