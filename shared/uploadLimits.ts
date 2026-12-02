export const MAX_UPLOAD_FILE_SIZE_MB = 20;
export const MAX_UPLOAD_FILE_SIZE_BYTES = MAX_UPLOAD_FILE_SIZE_MB * 1024 * 1024;
export const MAX_UPLOAD_FILE_SIZE_LABEL = `${MAX_UPLOAD_FILE_SIZE_MB} MB`;

// This bounds the total file content buffered for one multipart upload request.
// It is a server request-safety limit, not an account usage quota. Process-wide
// concurrency is bounded separately in server/uploadAdmission.ts.
export const MAX_UPLOAD_TOTAL_SIZE_MB = 50;
export const MAX_UPLOAD_TOTAL_SIZE_BYTES = MAX_UPLOAD_TOTAL_SIZE_MB * 1024 * 1024;
export const MAX_UPLOAD_TOTAL_SIZE_LABEL = `${MAX_UPLOAD_TOTAL_SIZE_MB} MB`;
