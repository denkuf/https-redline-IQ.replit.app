import { MAX_UPLOAD_FILE_SIZE_LABEL } from "@shared/uploadLimits";

export function UploadSizeHint() {
  return (
    <p className="text-xs text-muted-foreground" data-testid="upload-size-guidance">
      Maximum file size: {MAX_UPLOAD_FILE_SIZE_LABEL} per file.
    </p>
  );
}
