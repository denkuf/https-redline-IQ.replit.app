import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

export function AIFeedback({ pending, error, retry, recoveryAction }: {
  pending: boolean;
  error?: Error | null;
  retry: () => void;
  recoveryAction?: { label: string; onClick: () => void };
}) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    setSeconds(0);
    if (!pending) return;
    const timer = setInterval(() => setSeconds(s => s + 1), 1000);
    return () => clearInterval(timer);
  }, [pending]);
  if (pending) return <p role="status" className="text-sm text-muted-foreground my-3">
    {seconds < 20 ? "Processing your request…" : "Still processing. Your input is preserved; please do not submit it again."} {seconds}s
  </p>;
  if (!error) return null;
  return <div role="alert" className="my-4 rounded-lg border border-destructive/40 p-4 space-y-3">
    <p className="text-sm">{error.message}</p>
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" onClick={retry}>Retry request</Button>
      {recoveryAction && (
        <Button variant="secondary" onClick={recoveryAction.onClick} data-testid="button-recover-unreadable-upload">
          {recoveryAction.label}
        </Button>
      )}
    </div>
  </div>;
}
