import { useState, useEffect, useRef } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { AlertTriangle, Quote, CheckCircle, Info, AlertCircle, X } from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { RiskBadge } from "./RiskBadge";
import { ConfidenceIndicator } from "./ConfidenceIndicator";
import { NegotiationSuggestion } from "./NegotiationSuggestion";
import { ExplainSimple } from "./ExplainSimple";
import { IsThisNormal } from "./IsThisNormal";
import type { RiskFlag } from "@shared/schema";

interface RiskFlagsProps {
  riskFlags: RiskFlag[];
  contractType?: string;
  industryMode?: string;
  highlightedFlagTitle?: string;
}

export function RiskFlags({ riskFlags, contractType = "general", industryMode = "general", highlightedFlagTitle }: RiskFlagsProps) {
  const itemRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const [isFiltered, setIsFiltered] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [severityFilter, setSeverityFilter] = useState<"all" | RiskFlag["severity"]>("all");

  const sortedFlagsForInit = [...riskFlags].sort((a, b) => {
    const order = { High: 0, Medium: 1, Low: 2 };
    return order[a.severity] - order[b.severity];
  });
  const [openItems, setOpenItems] = useState<string[]>(
    sortedFlagsForInit.filter(f => f.severity === "High").map((_, i) => `risk-${i}`)
  );

  useEffect(() => {
    if (!highlightedFlagTitle) {
      setIsFiltered(false);
      return;
    }
    const sortedFlags = [...riskFlags].sort((a, b) => {
      const order = { High: 0, Medium: 1, Low: 2 };
      return order[a.severity] - order[b.severity];
    });
    const matchIndex = sortedFlags.findIndex(
      f => f.title.toLowerCase() === highlightedFlagTitle.toLowerCase()
    );
    if (matchIndex === -1) return;
    setIsFiltered(true);
    // When filtered, the single visible item is always at index 0
    setOpenItems(["risk-0"]);
    // Scroll to the item after a short delay (tab switch animation)
    setTimeout(() => {
      const el = itemRefs.current["risk-0"];
      if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 200);
  }, [highlightedFlagTitle]);

  const sortedFlags = [...riskFlags].sort((a, b) => {
    const order = { High: 0, Medium: 1, Low: 2 };
    return order[a.severity] - order[b.severity];
  });

  const searchTerms = searchQuery.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const visibleFlags = sortedFlags.filter((risk) => {
    const matchesHighlightedFlag = !isFiltered || !highlightedFlagTitle
      || risk.title.toLocaleLowerCase() === highlightedFlagTitle.toLocaleLowerCase();
    const matchesSeverity = severityFilter === "all" || risk.severity === severityFilter;
    const searchableText = [
      risk.title,
      risk.explanation,
      risk.clauseReference,
      risk.clauseQuote,
      risk.standardNote,
      risk.unusualNote,
      risk.negotiation?.whatItDoes,
      risk.negotiation?.whyItsRisky,
      risk.negotiation?.suggestedChangePlain,
      risk.negotiation?.suggestedChangeFormal,
      risk.negotiation?.negotiationScript,
    ].filter(Boolean).join(" ").toLocaleLowerCase();
    const matchesSearch = searchTerms.every((term) => searchableText.includes(term));
    return matchesHighlightedFlag && matchesSeverity && matchesSearch;
  });

  const highCount = riskFlags.filter((r) => r.severity === "High").length;
  const mediumCount = riskFlags.filter((r) => r.severity === "Medium").length;
  const lowCount = riskFlags.filter((r) => r.severity === "Low").length;

  if (!riskFlags.length) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-primary" />
            Risk Analysis
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col items-center py-8 text-center">
            <div className="h-12 w-12 rounded-full bg-green-100 dark:bg-green-900/30 flex items-center justify-center mb-4">
              <CheckCircle className="h-6 w-6 text-green-600 dark:text-green-400" />
            </div>
            <p className="font-medium text-green-700 dark:text-green-400">No risk flags in this assessment</p>
            <p className="text-sm text-muted-foreground mt-1">
              This is not a guarantee of safety. Review the source and assessment limitations before signing.
            </p>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <CardTitle className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-primary" />
            Risk Analysis
          </CardTitle>
          <div className="flex items-center gap-3 text-sm">
            {isFiltered ? (
              <button
                onClick={() => setIsFiltered(false)}
                data-testid="show-all-risks"
                className="flex items-center gap-1.5 text-xs text-primary border border-primary/30 bg-primary/5 hover:bg-primary/10 rounded px-2 py-1 transition-colors"
              >
                <X className="h-3 w-3" />
                Show all {riskFlags.length} risks
              </button>
            ) : (
              <>
                {highCount > 0 && (
                  <span className="text-red-600 dark:text-red-400">{highCount} High</span>
                )}
                {mediumCount > 0 && (
                  <span className="text-amber-600 dark:text-amber-400">{mediumCount} Medium</span>
                )}
                {lowCount > 0 && (
                  <span className="text-green-600 dark:text-green-400">{lowCount} Low</span>
                )}
              </>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center">
          <Input
            value={searchQuery}
            onChange={(event) => {
              setSearchQuery(event.target.value);
              setOpenItems([]);
            }}
            placeholder="Search risk titles, clauses, or explanations"
            aria-label="Search risk flags"
            data-testid="input-search-risk-flags"
            className="sm:flex-1"
          />
          <Select
            value={severityFilter}
            onValueChange={(value) => {
              setSeverityFilter(value as typeof severityFilter);
              setOpenItems([]);
            }}
          >
            <SelectTrigger
              className="w-full sm:w-[180px]"
              aria-label="Filter risk flags by severity"
              data-testid="select-risk-severity"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all" data-testid="option-risk-severity-all">All severities</SelectItem>
              <SelectItem value="High" data-testid="option-risk-severity-high">High</SelectItem>
              <SelectItem value="Medium" data-testid="option-risk-severity-medium">Medium</SelectItem>
              <SelectItem value="Low" data-testid="option-risk-severity-low">Low</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <p data-testid="risk-filter-count" aria-live="polite">
            Showing {visibleFlags.length} of {riskFlags.length} risks
          </p>
          {(searchQuery.trim() || severityFilter !== "all") && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery("");
                setSeverityFilter("all");
                setOpenItems([]);
              }}
              className="text-primary underline-offset-4 hover:underline"
              data-testid="button-clear-risk-filters"
            >
              Clear filters
            </button>
          )}
        </div>
        {visibleFlags.length === 0 ? (
          <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground" role="status" data-testid="risk-filter-empty">
            No risk flags match these filters.
          </p>
        ) : (
          <Accordion type="multiple" value={openItems} onValueChange={setOpenItems}>
            {visibleFlags.map((risk, i) => {
              const itemKey = `risk-${i}`;
              const isHighlighted = highlightedFlagTitle
                ? risk.title.toLowerCase() === highlightedFlagTitle.toLowerCase()
                : false;
              return (
            <AccordionItem
              key={i}
              value={itemKey}
              data-testid={`risk-flag-${i}`}
              ref={(el) => { itemRefs.current[itemKey] = el; }}
              className={isHighlighted && openItems.includes(itemKey)
                ? "ring-2 ring-primary/40 rounded-md transition-all duration-300"
                : ""}
            >
              <AccordionTrigger className="hover:no-underline">
                <div className="flex items-center gap-3 text-left flex-wrap">
                  <RiskBadge severity={risk.severity} />
                  <span className="font-medium">{risk.title}</span>
                  {risk.isStandard === false && (
                    <Badge variant="outline" className="text-xs">Unusual</Badge>
                  )}
                  {risk.negotiation && (
                    <Badge variant="secondary" className="text-xs">Has Suggestions</Badge>
                  )}
                </div>
              </AccordionTrigger>
              <AccordionContent className="space-y-4 pt-2">
                <p className="text-muted-foreground">{risk.explanation}</p>

                {/* Standard/Unusual context note */}
                {risk.isStandard === true && risk.standardNote && (
                  <div className="flex items-start gap-2 text-xs text-green-700 dark:text-green-400 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 p-2 rounded" data-testid={`standard-note-${i}`}>
                    <Info className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                    <span><strong>Commonly seen:</strong> {risk.standardNote}</span>
                  </div>
                )}
                {risk.isStandard === false && risk.unusualNote && (
                  <div className="flex items-start gap-2 text-xs text-orange-700 dark:text-orange-400 bg-orange-50 dark:bg-orange-900/20 border border-orange-200 dark:border-orange-800 p-2 rounded" data-testid={`unusual-note-${i}`}>
                    <Info className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                    <span><strong>Unusual:</strong> {risk.unusualNote}</span>
                  </div>
                )}

                <div className="p-3 bg-muted/50 rounded-md border-l-2 border-primary">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground mb-2">
                    <Quote className="h-3 w-3" />
                    <span>{risk.clauseReference}</span>
                  </div>
                  <p className="text-sm italic">"{risk.clauseQuote}"</p>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs text-muted-foreground">Confidence:</span>
                  <ConfidenceIndicator confidence={risk.confidence} />
                  {risk.confidence < 0.75 && (
                    <TooltipProvider delayDuration={200}>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Badge
                            variant="outline"
                            className="text-xs gap-1 cursor-help border-amber-300 text-amber-700 dark:border-amber-600 dark:text-amber-400"
                            data-testid={`low-confidence-badge-${i}`}
                          >
                            <AlertCircle className="h-3 w-3" />
                            Low confidence
                          </Badge>
                        </TooltipTrigger>
                        <TooltipContent side="top" className="max-w-xs">
                          <p className="text-xs">
                            This assessment has lower confidence — the clause may be ambiguous or context-dependent. Consider professional review.
                          </p>
                        </TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  )}
                </div>

                {risk.negotiation && (
                  <NegotiationSuggestion suggestion={risk.negotiation} riskTitle={risk.title} />
                )}

                <div className="flex flex-wrap gap-2 pt-3 border-t">
                  <ExplainSimple clauseText={risk.clauseQuote} riskTitle={risk.title} />
                  <IsThisNormal 
                    clauseText={risk.clauseQuote} 
                    contractType={contractType}
                    industryMode={industryMode}
                  />
                </div>
              </AccordionContent>
            </AccordionItem>
              );
            })}
          </Accordion>
        )}
      </CardContent>
    </Card>
  );
}
