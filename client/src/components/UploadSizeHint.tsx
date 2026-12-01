import {
  MAX_UPLOAD_FILE_SIZE_LABEL,
  MAX_UPLOAD_TOTAL_SIZE_LABEL,
} from "@shared/uploadLimits";

export function UploadSizeHint() {
  return (
    <p className="text-xs text-muted-foreground" data-testid="upload-size-guidance">
      Maximum file size: {MAX_UPLOAD_FILE_SIZE_LABEL} per file, {MAX_UPLOAD_TOTAL_SIZE_LABEL} combined per upload. This is a request-size limit, not an account usage quota.
    </p>
  );
}
