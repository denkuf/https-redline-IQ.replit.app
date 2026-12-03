import { Link } from "wouter";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { FileText, ChevronRight, Trash2, Clock, AlertTriangle, CheckCircle, RefreshCw } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import type { Contract } from "@shared/schema";
import { assessedContract } from "@shared/assessment";
import { getRedlineReviewProgress } from "@/lib/redlineProgress";
import { contractBaseName, contractVersionNumber } from "@shared/contractNaming";

interface ContractCardProps {
  contract: Contract;
  isNew?: boolean;
  onDelete?: (id: number) => void;
}

export function ContractCard({ contract, isNew = false, onDelete }: ContractCardProps) {
  contract = assessedContract(contract);
  const queryClient = useQueryClient();

  const retryMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/contracts/${contract.id}/reanalyze`, {});
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/contracts"] });
      queryClient.invalidateQueries({ queryKey: ["/api/contracts", contract.id] });
    },
  });

  const statusConfig = {
    pending: { label: "Pending", icon: Clock, color: "bg-muted text-muted-foreground" },
    analyzing: { label: "Analyzing", icon: Clock, color: "bg-primary/10 text-primary" },
    completed: { label: "Analyzed", icon: CheckCircle, color: "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400" },
    error: { label: "Error", icon: AlertTriangle, color: "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400" },
  };

  const status = statusConfig[contract.status as keyof typeof statusConfig] || statusConfig.pending;
  const StatusIcon = status.icon;

  const riskCount = contract.analysis?.riskFlags?.length || 0;
  const highRiskCount = contract.analysis?.riskFlags?.filter((r) => r.severity === "High").length || 0;
  const reviewProgress = getRedlineReviewProgress(contract);

  return (
    <Card className="hover-elevate transition-all duration-200 border-border/40" data-testid={`contract-card-${contract.id}`}>
      <CardContent className="p-4">
        <div className="flex items-start gap-4">
          <div className="p-3 rounded-xl bg-primary/10 shrink-0">
            <FileText className="h-5 w-5 text-primary" />
          </div>
          
          <div className="flex-1 min-w-0">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="font-semibold text-sm truncate" data-testid={`contract-name-${contract.id}`}>
                  {contractBaseName(contract.name, contract.version)}
                </h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {contract.type !== "unknown" ? contract.type : "Contract"}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-1 shrink-0">
                {isNew && (
                  <Badge
                    className="bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300 text-[10px]"
                    aria-label="Newly completed and not yet viewed"
                    data-testid={`badge-contract-new-${contract.id}`}
                  >
                    New
                  </Badge>
                )}
                <Badge variant="outline" className="text-[10px]" data-testid={`badge-contract-version-${contract.id}`}>
                  v{contractVersionNumber(contract.version)}
                </Badge>
                <Badge className={`${status.color} text-[10px]`}>
                  <StatusIcon className="h-3 w-3 mr-1" />
                  {status.label}
                </Badge>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 mt-2.5">
              <span className="text-[11px] text-muted-foreground flex items-center gap-1">
                <Clock className="h-3 w-3" />
                {formatDistanceToNow(new Date(contract.createdAt), { addSuffix: true })}
              </span>
              
              {contract.status === "completed" && riskCount > 0 && (
                <span className="text-[11px] flex items-center gap-1">
                  <AlertTriangle className={`h-3 w-3 ${highRiskCount > 0 ? "text-red-500" : "text-amber-500"}`} />
                  {riskCount} risk{riskCount !== 1 ? "s" : ""} found
                </span>
              )}
              {reviewProgress && (
                <span className="text-[11px] text-muted-foreground" data-testid={`redline-review-progress-${contract.id}`}>
                  Review: {reviewProgress.accepted} accepted · {reviewProgress.rejected} rejected · {reviewProgress.pending} pending
                </span>
              )}
            </div>

            {contract.status === "error" && contract.errorReason && (
              <p className="text-[11px] text-red-600 dark:text-red-400 mt-1.5 line-clamp-2" data-testid={`error-reason-${contract.id}`}>
                {contract.errorReason}
              </p>
            )}

            <div className="flex items-center gap-2 mt-3.5">
              {contract.status === "error" ? (
                <>
                  <Button
                    size="sm"
                    variant="destructive"
                    onClick={() => retryMutation.mutate()}
                    disabled={retryMutation.isPending}
                    data-testid={`button-retry-${contract.id}`}
                  >
                    <RefreshCw className={`h-3.5 w-3.5 mr-1 ${retryMutation.isPending ? "animate-spin" : ""}`} />
                    {retryMutation.isPending ? "Retrying…" : "Try Again"}
                  </Button>
                  <Link href={`/contract/${contract.id}`}>
                    <Button size="sm" variant="outline" data-testid={`button-view-${contract.id}`}>
                      Details
                    </Button>
                  </Link>
                </>
              ) : (
                <Link href={`/contract/${contract.id}`}>
                  <Button size="sm" data-testid={`button-view-${contract.id}`}>
                    View Analysis
                    <ChevronRight className="h-3.5 w-3.5 ml-1" />
                  </Button>
                </Link>
              )}
              {onDelete && (
                <Button
                  size="icon"
                  variant="ghost"
                  onClick={() => onDelete(contract.id)}
                  data-testid={`button-delete-${contract.id}`}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              )}
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
