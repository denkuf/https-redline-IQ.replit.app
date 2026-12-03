import { useState, useRef, useCallback, useEffect, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { UploadSizeHint } from "@/components/UploadSizeHint";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import {
  ScanSearch,
  Upload,
  Camera,
  FileText,
  Image,
  X,
  Loader2,
  ShieldCheck,
  ShieldAlert,
  ShieldX,
  AlertTriangle,
  CheckCircle,
  Clock,
  ArrowRight,
  Ban,
  Eye,
  ChevronDown,
  ChevronUp,
  History,
  Trash2,
  RotateCcw,
  Download,
  Search,
} from "lucide-react";
import { queryClient, aiFetch, apiRequest, isUnreadableUploadError } from "@/lib/queryClient";
import { screenshotResultSchema } from "@shared/aiResults";
import { AIFeedback } from "@/components/AIFeedback";
import { useToast } from "@/hooks/use-toast";
import { getOversizedFileMessage } from "@/lib/uploadSizeValidation";
import type { QuickScan as QuickScanType, ScreenshotAnalysis } from "@shared/schema";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";

interface ScanResult {
  id: number;
  inputText: string;
  inputType: string;
  sourceFileName: string | null;
  analysis: ScreenshotAnalysis;
  createdAt: string;
  privateNote: string | null;
}

export default function QuickScan() {
  const [activeTab, setActiveTab] = useState("paste");
  const [text, setText] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [result, setResult] = useState<ScanResult | null>(null);
  const [catchOpen, setCatchOpen] = useState(false);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const textInputRef = useRef<HTMLTextAreaElement>(null);
  const { toast } = useToast();

  const historyQuery = useQuery<ScanResult[]>({
    queryKey: ["/api/quick-scans"],
  });
  const trashQuery = useQuery<ScanResult[]>({
    queryKey: ["/api/quick-scans/trash"],
  });

  const scanMutation = useMutation({
    mutationFn: async (payload: { text?: string; file?: File }) => {
      const formData = new FormData();
      if (payload.file) {
        formData.append("file", payload.file);
      }
      if (payload.text) {
        formData.append("text", payload.text);
      }
      const res = await aiFetch("/api/screenshot-intelligence", {
        method: "POST",
        body: formData,
        credentials: "include",
      });
      if (!res.ok) {
        const errText = await res.text();
        throw new Error(errText || res.statusText);
      }
      return res.json();
    },
    onSuccess: (data) => {
      setResult(data);
      setCatchOpen(false);
      setText("");
      setSelectedFile(null);
      queryClient.invalidateQueries({ queryKey: ["/api/quick-scans"] });
      toast({ title: "Analysis complete", description: "Your document has been analyzed." });
    },
    onError: (error: Error) => {
      if (isUnreadableUploadError(error)) return;
      toast({ title: "Analysis failed", description: error.message, variant: "destructive" });
    },
  });

  const retrySavedMutation = useMutation({
    mutationFn: async (id: number) => {
      const response = await apiRequest("POST", `/api/quick-scans/${id}/retry`, {});
      return response.json();
    },
    onSuccess: data => {
      setResult(data);
      queryClient.invalidateQueries({ queryKey: ["/api/quick-scans"] });
    },
  });

  const deleteScanMutation = useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", `/api/quick-scans/${id}`);
      return id;
    },
    onSuccess: (id) => {
      queryClient.setQueryData<ScanResult[]>(["/api/quick-scans"], (history) =>
        history?.filter((item) => item.id !== id),
      );
      queryClient.invalidateQueries({ queryKey: ["/api/quick-scans/trash"] });
      setResult((current) => current?.id === id ? null : current);
      toast({ title: "Scan moved to recovery bin", description: "You can restore it or permanently delete it from the recovery bin." });
    },
    onError: (error: Error) => {
      toast({ title: "Could not delete scan", description: error.message, variant: "destructive" });
    },
  });

  const clearHistoryMutation = useMutation({
    mutationFn: async () => {
      await apiRequest("DELETE", "/api/quick-scans");
    },
    onSuccess: () => {
      queryClient.setQueryData<ScanResult[]>(["/api/quick-scans"], []);
      queryClient.invalidateQueries({ queryKey: ["/api/quick-scans"] });
      queryClient.invalidateQueries({ queryKey: ["/api/quick-scans/trash"] });
      setResult(null);
      toast({ title: "Scans moved to recovery bin", description: "You can restore them or permanently delete them from the recovery bin." });
    },
    onError: (error: Error) => {
      toast({ title: "Could not clear scan history", description: error.message, variant: "destructive" });
    },
  });

  const downloadScanMutation = useMutation({
    mutationFn: async (id: number) => {
      const response = await apiRequest("GET", `/api/quick-scans/${id}/export/txt`);
      return { id, file: await response.blob() };
    },
    onSuccess: ({ id, file }) => {
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = `quick-scan-${id}.txt`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast({ title: "Download started", description: "Your Quick Scan report is ready to save." });
    },
    onError: (error: Error) => {
      toast({ title: "Could not download scan", description: error.message, variant: "destructive" });
    },
  });

  const downloadAllScansMutation = useMutation({
    mutationFn: async () => {
      const response = await apiRequest("GET", "/api/quick-scans/export/txt");
      const filename = response.headers.get("content-disposition")
        ?.match(/filename="([^"]+)"/i)?.[1] || "quick-scan-history.txt";
      return { filename, file: await response.blob() };
    },
    onSuccess: ({ filename, file }) => {
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast({ title: "Export started", description: "All saved Quick Scans are in one text file." });
    },
    onError: (error: Error) => {
      toast({ title: "Could not export scan history", description: error.message, variant: "destructive" });
    },
  });

  const restoreScanMutation = useMutation({
    mutationFn: async (id: number) => {
      const response = await apiRequest("POST", `/api/quick-scans/${id}/restore`, {});
      return response.json() as Promise<ScanResult>;
    },
    onSuccess: (restored) => {
      queryClient.setQueryData<ScanResult[]>(["/api/quick-scans"], (history) =>
        [restored, ...(history ?? []).filter((item) => item.id !== restored.id)]
          .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
      );
      queryClient.setQueryData<ScanResult[]>(["/api/quick-scans/trash"], (history) =>
        history?.filter((item) => item.id !== restored.id),
      );
      toast({ title: "Scan restored", description: "It is back in Recent Scans." });
    },
    onError: (error: Error) => {
      toast({ title: "Could not restore scan", description: error.message, variant: "destructive" });
    },
  });

  const permanentlyDeleteScanMutation = useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", `/api/quick-scans/${id}/permanent`);
      return id;
    },
    onSuccess: (id) => {
      queryClient.setQueryData<ScanResult[]>(["/api/quick-scans/trash"], (history) =>
        history?.filter((item) => item.id !== id),
      );
      toast({ title: "Scan permanently deleted", description: "The saved scan and its source text were removed." });
    },
    onError: (error: Error) => {
      toast({ title: "Could not permanently delete scan", description: error.message, variant: "destructive" });
    },
  });

  const savePrivateNoteMutation = useMutation({
    mutationFn: async ({ id, privateNote }: { id: number; privateNote: string }) => {
      const response = await apiRequest("PATCH", `/api/quick-scans/${id}/note`, { privateNote });
      return response.json() as Promise<{ id: number; privateNote: string | null }>;
    },
    onSuccess: (saved) => {
      queryClient.setQueryData<ScanResult[]>(["/api/quick-scans"], (history) =>
        history?.map((item) => item.id === saved.id ? { ...item, privateNote: saved.privateNote } : item),
      );
      setResult((current) => current?.id === saved.id ? { ...current, privateNote: saved.privateNote } : current);
      toast({ title: "Private note saved", description: "Only you can see this note." });
    },
    onError: (error: Error) => {
      toast({ title: "Could not save private note", description: error.message, variant: "destructive" });
    },
  });

  const handleSubmit = () => {
    if (activeTab === "paste" && text.trim()) {
      scanMutation.mutate({ text: text.trim() });
    } else if ((activeTab === "upload" || activeTab === "camera") && selectedFile) {
      scanMutation.mutate({ file: selectedFile });
    }
  };

  const handleDrag = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "dragenter" || e.type === "dragover") {
      setDragActive(true);
    } else if (e.type === "dragleave") {
      setDragActive(false);
    }
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer.files?.[0]) {
      const file = e.dataTransfer.files[0];
      const tooLargeMessage = getOversizedFileMessage(file);
      if (tooLargeMessage) {
        toast({ title: "File is too large", description: tooLargeMessage, variant: "destructive" });
        return;
      }
      setSelectedFile(file);
    }
  }, [toast]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) {
      const tooLargeMessage = getOversizedFileMessage(file);
      if (tooLargeMessage) {
        toast({ title: "File is too large", description: tooLargeMessage, variant: "destructive" });
        return;
      }
      setSelectedFile(file);
    }
  };

  const clearFile = () => setSelectedFile(null);

  const canSubmit =
    !scanMutation.isPending &&
    ((activeTab === "paste" && text.trim().length > 0) ||
      ((activeTab === "upload" || activeTab === "camera") && selectedFile !== null));

  const loadHistoryItem = (item: ScanResult) => {
    setResult(item);
    setCatchOpen(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  return (
    <div className="container max-w-2xl mx-auto py-6 px-4 space-y-6">
      <div className="flex items-center gap-3">
        <div className="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center">
          <ScanSearch className="h-5 w-5 text-primary" />
        </div>
        <div>
          <h1 className="text-xl font-bold" data-testid="text-page-title">Screenshot Intelligence</h1>
          <p className="text-sm text-muted-foreground">
            Paste, upload, or photograph anything confusing to understand it instantly.
          </p>
        </div>
      </div>

      <Card>
        <CardContent className="pt-6 space-y-4">
          <Tabs value={activeTab} onValueChange={setActiveTab}>
            <TabsList className="grid w-full grid-cols-3" data-testid="tabs-input-method">
              <TabsTrigger value="paste" data-testid="tab-paste">
                <FileText className="h-4 w-4 mr-2" />
                <span className="hidden sm:inline">Paste Text</span>
                <span className="sm:hidden">Text</span>
              </TabsTrigger>
              <TabsTrigger value="upload" data-testid="tab-upload">
                <Upload className="h-4 w-4 mr-2" />
                <span className="hidden sm:inline">Upload File</span>
                <span className="sm:hidden">File</span>
              </TabsTrigger>
              <TabsTrigger value="camera" data-testid="tab-camera">
                <Camera className="h-4 w-4 mr-2" />
                <span className="hidden sm:inline">Take Photo</span>
                <span className="sm:hidden">Photo</span>
              </TabsTrigger>
            </TabsList>

            <TabsContent value="paste" className="mt-4 space-y-3">
              <Textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                ref={textInputRef}
                placeholder="Paste any text here - contracts, emails, notices, messages..."
                className="min-h-[140px]"
                data-testid="input-paste-text"
              />
              <p className="text-xs text-muted-foreground">
                Paste from contracts, emails, WhatsApp, letters, or anywhere else.
              </p>
            </TabsContent>

            <TabsContent value="upload" className="mt-4 space-y-3">
              {selectedFile ? (
                <div className="flex items-center gap-3 p-4 rounded-md bg-muted">
                  {selectedFile.type.startsWith("image/") ? (
                    <Image className="h-6 w-6 text-primary" />
                  ) : (
                    <FileText className="h-6 w-6 text-primary" />
                  )}
                  <div className="flex-1 min-w-0">
                    <p className="font-medium truncate text-sm" data-testid="text-selected-file">{selectedFile.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {(selectedFile.size / 1024 / 1024).toFixed(2)} MB
                    </p>
                  </div>
                  <Button variant="ghost" size="icon" onClick={clearFile} data-testid="button-clear-file">
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              ) : (
                <div
                  className={`relative border-2 border-dashed rounded-md p-10 transition-colors ${
                    dragActive
                      ? "border-primary bg-primary/5"
                      : "border-muted-foreground/25"
                  }`}
                  onDragEnter={handleDrag}
                  onDragLeave={handleDrag}
                  onDragOver={handleDrag}
                  onDrop={handleDrop}
                >
                  <input
                    type="file"
                    accept=".pdf,.doc,.docx,.jpg,.jpeg,.png"
                    onChange={handleFileChange}
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                    data-testid="input-file-upload"
                  />
                  <div className="flex flex-col items-center gap-3 text-center">
                    <div className="p-3 rounded-full bg-primary/10">
                      <Upload className="h-6 w-6 text-primary" />
                    </div>
                    <div>
                      <p className="font-medium text-sm">Drop a file here or click to browse</p>
                      <p className="text-xs text-muted-foreground mt-1">
                        PDF, DOCX, JPG, PNG
                      </p>
                    </div>
                  </div>
                </div>
              )}
              <UploadSizeHint />
            </TabsContent>

            <TabsContent value="camera" className="mt-4 space-y-3">
              {selectedFile && selectedFile.type.startsWith("image/") ? (
                <div className="flex items-center gap-3 p-4 rounded-md bg-muted">
                  <Camera className="h-6 w-6 text-primary" />
                  <div className="flex-1 min-w-0">
                    <p className="font-medium truncate text-sm" data-testid="text-camera-file">{selectedFile.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {(selectedFile.size / 1024 / 1024).toFixed(2)} MB
                    </p>
                  </div>
                  <Button variant="ghost" size="icon" onClick={clearFile} data-testid="button-clear-camera">
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              ) : (
                <div
                  className="border-2 border-dashed rounded-md p-10 transition-colors border-primary/50 bg-primary/5 cursor-pointer"
                  onClick={() => cameraInputRef.current?.click()}
                  data-testid="button-open-camera"
                >
                  <input
                    ref={cameraInputRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={handleFileChange}
                    className="hidden"
                    data-testid="input-camera-capture"
                  />
                  <div className="flex flex-col items-center gap-3 text-center">
                    <div className="p-3 rounded-full bg-primary/10">
                      <Camera className="h-6 w-6 text-primary" />
                    </div>
                    <p className="font-medium text-sm">Tap to take a photo</p>
                    <p className="text-xs text-muted-foreground">
                      Our AI will extract and analyze the text
                    </p>
                  </div>
                </div>
              )}
              <UploadSizeHint />
            </TabsContent>
          </Tabs>

          <Button
            onClick={handleSubmit}
            disabled={!canSubmit}
            className="w-full"
            data-testid="button-analyze"
          >
            {scanMutation.isPending ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Analyzing...
              </>
            ) : (
              <>
                <ScanSearch className="mr-2 h-4 w-4" />
                Analyze
              </>
            )}
          </Button>
        </CardContent>
      </Card>

      {scanMutation.isPending && (
        <Card data-testid="scan-loading">
          <CardContent className="pt-6 space-y-4">
            <Skeleton className="h-5 w-3/4" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-full" />
          </CardContent>
        </Card>
      )}

      <AIFeedback
        pending={scanMutation.isPending}
        error={scanMutation.error}
        retry={handleSubmit}
        recoveryAction={isUnreadableUploadError(scanMutation.error) && selectedFile ? {
          label: "Remove file and use pasted text",
          onClick: () => {
            setSelectedFile(null);
            setActiveTab("paste");
            window.setTimeout(() => textInputRef.current?.focus(), 0);
          },
        } : undefined}
      />
      <AIFeedback pending={retrySavedMutation.isPending} error={retrySavedMutation.error} retry={() => result && retrySavedMutation.mutate(result.id)} />
      {result && !screenshotResultSchema.safeParse(result.analysis).success && <Card><CardContent className="pt-6 space-y-3">
        <h2 className="font-semibold">Analysis incomplete—no assessment available</h2>
        <p className="text-sm text-muted-foreground">This saved scan has no usable assessment. Its source is preserved.</p>
        <pre className="whitespace-pre-wrap text-sm max-h-64 overflow-auto">{result.inputText}</pre>
        <Button disabled={retrySavedMutation.isPending} onClick={() => retrySavedMutation.mutate(result.id)}>Retry this saved scan</Button>
      </CardContent></Card>}
      {result?.analysis && screenshotResultSchema.safeParse(result.analysis).success && !scanMutation.isPending && !scanMutation.isError
        && <AnalysisResults
          analysis={result.analysis}
          inputText={result.inputText}
          sourceFileName={result.sourceFileName}
          catchOpen={catchOpen}
          setCatchOpen={setCatchOpen}
        />}

      {historyQuery.isError && <p role="alert">Could not load scan history. <button className="underline" onClick={() => historyQuery.refetch()}>Retry loading history</button></p>}

      <HistorySection
        history={historyQuery.data}
        isLoading={historyQuery.isLoading}
        onSelect={loadHistoryItem}
        onDelete={(id) => deleteScanMutation.mutate(id)}
        deletingId={deleteScanMutation.isPending ? deleteScanMutation.variables : undefined}
        onDownload={(id) => downloadScanMutation.mutate(id)}
        downloadingId={downloadScanMutation.isPending ? downloadScanMutation.variables : undefined}
        onClearHistory={() => clearHistoryMutation.mutate()}
        isClearing={clearHistoryMutation.isPending}
        disableHistoryActions={deleteScanMutation.isPending || downloadScanMutation.isPending || downloadAllScansMutation.isPending || savePrivateNoteMutation.isPending || restoreScanMutation.isPending || permanentlyDeleteScanMutation.isPending}
        onExportAll={() => downloadAllScansMutation.mutate()}
        isExportingAll={downloadAllScansMutation.isPending}
        onSaveNote={(id, privateNote) => savePrivateNoteMutation.mutate({ id, privateNote })}
        savingNoteId={savePrivateNoteMutation.isPending ? savePrivateNoteMutation.variables?.id : undefined}
      />
      {trashQuery.isError ? (
        <p role="alert" className="text-sm">
          Could not load the recovery bin. <button className="underline" onClick={() => trashQuery.refetch()}>Retry</button>
        </p>
      ) : (
        <RecoveryBin
          scans={trashQuery.data}
          restoringId={restoreScanMutation.isPending ? restoreScanMutation.variables : undefined}
          permanentlyDeletingId={permanentlyDeleteScanMutation.isPending ? permanentlyDeleteScanMutation.variables : undefined}
          onRestore={(id) => restoreScanMutation.mutate(id)}
          onPermanentlyDelete={(id) => permanentlyDeleteScanMutation.mutate(id)}
        />
      )}
    </div>
  );
}

function RiskIndicator({ level }: { level: string }) {
  switch (level) {
    case "safe":
      return (
        <div className="flex items-center gap-2" data-testid="risk-indicator-safe">
          <ShieldCheck className="h-5 w-5 text-green-600 dark:text-green-400" />
          <Badge variant="outline" className="bg-green-50 text-green-700 border-green-200 dark:bg-green-950 dark:text-green-300 dark:border-green-800">
            Safe
          </Badge>
        </div>
      );
    case "caution":
      return (
        <div className="flex items-center gap-2" data-testid="risk-indicator-caution">
          <ShieldAlert className="h-5 w-5 text-yellow-600 dark:text-yellow-400" />
          <Badge variant="outline" className="bg-yellow-50 text-yellow-700 border-yellow-200 dark:bg-yellow-950 dark:text-yellow-300 dark:border-yellow-800">
            Caution
          </Badge>
        </div>
      );
    case "danger":
      return (
        <div className="flex items-center gap-2" data-testid="risk-indicator-danger">
          <ShieldX className="h-5 w-5 text-red-600 dark:text-red-400" />
          <Badge variant="destructive">
            Danger
          </Badge>
        </div>
      );
    default:
      return null;
  }
}

function AnalysisResults({
  analysis,
  inputText,
  sourceFileName,
  catchOpen,
  setCatchOpen,
}: {
  analysis: ScreenshotAnalysis;
  inputText: string;
  sourceFileName: string | null;
  catchOpen: boolean;
  setCatchOpen: (v: boolean) => void;
}) {
  return (
    <div className="space-y-4" data-testid="scan-result">
      <Card>
        <CardContent className="pt-6 space-y-5">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <h2 className="text-lg font-semibold">Analysis</h2>
            <RiskIndicator level={analysis.riskLevel} />
          </div>

          <Collapsible className="rounded-md border">
            <CollapsibleTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="w-full justify-between"
                data-testid="button-toggle-scan-source"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <FileText className="h-4 w-4 shrink-0" />
                  <span className="truncate">
                    Original source{sourceFileName ? ` · ${sourceFileName}` : ""}
                  </span>
                </span>
                <ChevronDown className="h-4 w-4 shrink-0" />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <pre
                className="mx-3 mb-3 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-xs text-muted-foreground"
                data-testid="text-scan-source"
              >
                {inputText}
              </pre>
            </CollapsibleContent>
          </Collapsible>

          <Section icon={<CheckCircle className="h-4 w-4 text-primary" />} title="What this is" data-testid="section-what-it-is">
            <p className="text-sm text-muted-foreground" data-testid="text-what-it-is">{analysis.whatItIs}</p>
          </Section>

          <Section icon={<AlertTriangle className="h-4 w-4 text-yellow-600 dark:text-yellow-400" />} title="Why it matters" data-testid="section-why-it-matters">
            <p className="text-sm text-muted-foreground" data-testid="text-why-it-matters">{analysis.whyItMatters}</p>
          </Section>

          <Section icon={<ArrowRight className="h-4 w-4 text-primary" />} title="What to do next" data-testid="section-what-to-do">
            <p className="text-sm whitespace-pre-line text-muted-foreground" data-testid="text-what-to-do">{analysis.whatToDoNext}</p>
          </Section>

          {analysis.deadline && (
            <Section icon={<Clock className="h-4 w-4 text-orange-600 dark:text-orange-400" />} title="Deadline" data-testid="section-deadline">
              <p className="text-sm font-medium" data-testid="text-deadline">{analysis.deadline}</p>
            </Section>
          )}

          <Section icon={<Ban className="h-4 w-4 text-destructive" />} title="Consequence of ignoring" data-testid="section-consequence">
            <p className="text-sm text-muted-foreground" data-testid="text-consequence">{analysis.consequenceOfIgnoring}</p>
          </Section>

          {analysis.whatsTheCatch && (
            <Collapsible open={catchOpen} onOpenChange={setCatchOpen}>
              <CollapsibleTrigger asChild>
                <Button variant="ghost" size="sm" className="w-full justify-between" data-testid="button-whats-the-catch">
                  <span className="flex items-center gap-2">
                    <Eye className="h-4 w-4" />
                    What&apos;s the Catch?
                  </span>
                  {catchOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div className="p-3 mt-1 rounded-md bg-muted text-sm text-muted-foreground" data-testid="text-whats-the-catch">
                  {analysis.whatsTheCatch}
                </div>
              </CollapsibleContent>
            </Collapsible>
          )}
        </CardContent>
      </Card>

      {analysis.flags && analysis.flags.length > 0 && (
        <Card>
          <CardContent className="pt-6 space-y-3">
            <h3 className="text-sm font-semibold flex items-center gap-2">
              <AlertTriangle className="h-4 w-4" />
              Flags ({analysis.flags.length})
            </h3>
            {analysis.flags.map((flag, i) => (
              <div
                key={i}
                className="p-3 rounded-md bg-muted/50 space-y-1"
                data-testid={`flag-item-${i}`}
              >
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-medium" data-testid={`flag-issue-${i}`}>{flag.issue}</span>
                  <SeverityBadge severity={flag.severity} />
                </div>
                <p className="text-xs text-muted-foreground" data-testid={`flag-explanation-${i}`}>{flag.explanation}</p>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function Section({
  icon,
  title,
  children,
  ...props
}: {
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
  "data-testid"?: string;
}) {
  return (
    <div className="space-y-1" data-testid={props["data-testid"]}>
      <h3 className="text-sm font-medium flex items-center gap-2">
        {icon}
        {title}
      </h3>
      {children}
    </div>
  );
}

function SeverityBadge({ severity }: { severity: string }) {
  switch (severity) {
    case "High":
      return <Badge variant="destructive" className="text-xs">{severity}</Badge>;
    case "Medium":
      return <Badge variant="secondary" className="text-xs">{severity}</Badge>;
    default:
      return <Badge variant="outline" className="text-xs">{severity}</Badge>;
  }
}

function HistorySection({
  history,
  isLoading,
  onSelect,
  onDelete,
  deletingId,
  onDownload,
  downloadingId,
  onClearHistory,
  isClearing,
  disableHistoryActions,
  onExportAll,
  isExportingAll,
  onSaveNote,
  savingNoteId,
}: {
  history: ScanResult[] | undefined;
  isLoading: boolean;
  onSelect: (item: ScanResult) => void;
  onDelete: (id: number) => void;
  deletingId?: number;
  onDownload: (id: number) => void;
  downloadingId?: number;
  onClearHistory: () => void;
  isClearing: boolean;
  disableHistoryActions: boolean;
  onExportAll: () => void;
  isExportingAll: boolean;
  onSaveNote: (id: number, privateNote: string) => void;
  savingNoteId?: number;
}) {
  const [searchQuery, setSearchQuery] = useState("");

  if (isLoading) {
    return (
      <div className="space-y-3" data-testid="history-loading">
        <h3 className="text-sm font-semibold flex items-center gap-2">
          <History className="h-4 w-4" />
          Recent Scans
        </h3>
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  if (!history || history.length === 0) return null;

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredHistory = normalizedQuery
    ? history.filter((item) => {
        const parsedAnalysis = screenshotResultSchema.safeParse(item.analysis);
        const searchableText = [
          item.sourceFileName,
          item.inputText,
          parsedAnalysis.success ? item.analysis.whatItIs : "",
          parsedAnalysis.success ? item.analysis.summary : "",
        ]
          .filter(Boolean)
          .join("\n")
          .toLowerCase();
        return searchableText.includes(normalizedQuery);
      })
    : history;

  return (
    <div className="space-y-3" data-testid="history-section">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold flex items-center gap-2">
          <History className="h-4 w-4" />
          Recent Scans
        </h3>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label="Export all saved scans"
            disabled={isClearing || disableHistoryActions || isExportingAll}
            onClick={onExportAll}
            data-testid="button-export-all-scans"
          >
            {isExportingAll ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
            Export all
          </Button>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                disabled={isClearing || disableHistoryActions}
                data-testid="button-clear-scan-history"
              >
                {isClearing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Trash2 className="mr-2 h-4 w-4" />}
                Clear history
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Move all saved scans to the recovery bin?</AlertDialogTitle>
                <AlertDialogDescription>
                  This removes scans from Recent Scans but keeps them in the recovery bin until you restore or permanently delete them.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Keep scans</AlertDialogCancel>
                <AlertDialogAction
                  onClick={onClearHistory}
                  disabled={isClearing || disableHistoryActions}
                  className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  data-testid="button-confirm-clear-scan-history"
                >
                  Move all scans
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </div>
      <div className="relative">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          type="search"
          value={searchQuery}
          onChange={(event) => setSearchQuery(event.target.value)}
          placeholder="Search by filename, source text, or summary"
          aria-label="Search saved scans"
          data-testid="input-search-saved-scans"
          className="pl-9"
        />
      </div>
      {filteredHistory.length === 0 ? (
        <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground" role="status" data-testid="text-no-scan-search-results">
          No saved scans match “{searchQuery.trim()}”.
        </p>
      ) : filteredHistory.map((item) => {
        const parsedAnalysis = screenshotResultSchema.safeParse(item.analysis);
        const summary = parsedAnalysis.success ? item.analysis.whatItIs : "Incomplete scan—open to retry";
        const sourcePreview = getMatchingSourcePreview(item.inputText, normalizedQuery);

        return (
          <Card
            key={item.id}
            className="cursor-pointer hover-elevate"
            onClick={() => onSelect(item)}
            data-testid={`history-item-${item.id}`}
          >
            <CardContent className="py-3 px-4 flex items-center gap-3">
              <RiskDot level={item.analysis?.riskLevel} />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium truncate" data-testid={`history-summary-${item.id}`}>
                  {highlightSearchText(summary, searchQuery, item.id)}
                </p>
                <div className="flex items-center gap-2 flex-wrap mt-0.5">
                  <span className="text-xs text-muted-foreground">
                    {item.inputType === "image" ? "Photo" : item.inputType === "file" ? "File" : "Text"}
                  </span>
                  {item.sourceFileName && (
                    <span className="text-xs text-muted-foreground truncate max-w-[120px]">
                      {highlightSearchText(item.sourceFileName, searchQuery, item.id)}
                    </span>
                  )}
                  {item.createdAt && (
                    <span className="text-xs text-muted-foreground">
                      {new Date(item.createdAt).toLocaleDateString()}
                    </span>
                  )}
                </div>
                {sourcePreview && (
                  <p className="mt-1 truncate text-xs text-muted-foreground" data-testid={`history-source-preview-${item.id}`}>
                    Source match: {highlightSearchText(sourcePreview, searchQuery, item.id)}
                  </p>
                )}
                <PrivateScanNoteEditor
                  scanId={item.id}
                  privateNote={item.privateNote ?? null}
                  isSaving={savingNoteId === item.id}
                  onSave={onSaveNote}
                />
              </div>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Download scan: ${summary}`}
                data-testid={`button-download-scan-${item.id}`}
                disabled={isClearing || disableHistoryActions || downloadingId === item.id || deletingId === item.id}
                onClick={(event) => {
                  event.stopPropagation();
                  onDownload(item.id);
                }}
              >
                {downloadingId === item.id
                  ? <Loader2 className="h-4 w-4 animate-spin" />
                  : <Download className="h-4 w-4" />}
              </Button>
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Delete scan: ${summary}`}
                    data-testid={`button-delete-scan-${item.id}`}
                    disabled={isClearing || disableHistoryActions || deletingId === item.id || downloadingId === item.id}
                    onClick={(event) => event.stopPropagation()}
                  >
                    {deletingId === item.id
                      ? <Loader2 className="h-4 w-4 animate-spin" />
                      : <Trash2 className="h-4 w-4" />}
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Move this saved scan to the recovery bin?</AlertDialogTitle>
                    <AlertDialogDescription>
                      You can restore this scan later or permanently delete it from the recovery bin.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Keep scan</AlertDialogCancel>
                    <AlertDialogAction
                      onClick={() => onDelete(item.id)}
                      disabled={isClearing || disableHistoryActions || deletingId === item.id || downloadingId === item.id}
                      className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                      data-testid={`button-confirm-delete-scan-${item.id}`}
                    >
                      Move to recovery bin
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
              <ArrowRight className="h-4 w-4 text-muted-foreground flex-shrink-0" aria-hidden="true" />
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}

function RecoveryBin({
  scans,
  restoringId,
  permanentlyDeletingId,
  onRestore,
  onPermanentlyDelete,
}: {
  scans: ScanResult[] | undefined;
  restoringId?: number;
  permanentlyDeletingId?: number;
  onRestore: (id: number) => void;
  onPermanentlyDelete: (id: number) => void;
}) {
  if (!scans?.length) return null;
  const isBusy = restoringId !== undefined || permanentlyDeletingId !== undefined;

  return (
    <section className="space-y-3" data-testid="recovery-bin">
      <div>
        <h3 className="text-sm font-semibold flex items-center gap-2">
          <RotateCcw className="h-4 w-4" />
          Recovery bin ({scans.length})
        </h3>
        <p className="text-xs text-muted-foreground mt-1">
          Scans stay here until restored or permanently deleted.
        </p>
      </div>
      {scans.map((item) => {
        const parsedAnalysis = screenshotResultSchema.safeParse(item.analysis);
        const summary = parsedAnalysis.success ? item.analysis.whatItIs : "Incomplete scan";
        return (
          <Card key={item.id} data-testid={`trashed-scan-${item.id}`}>
            <CardContent className="py-3 px-4 flex flex-wrap items-center gap-3">
              <RiskDot level={item.analysis?.riskLevel} />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium truncate">{summary}</p>
                <div className="flex items-center gap-2 flex-wrap mt-0.5 text-xs text-muted-foreground">
                  <span>{item.inputType === "image" ? "Photo" : item.inputType === "file" ? "File" : "Text"}</span>
                  {item.sourceFileName && <span className="truncate max-w-[150px]">{item.sourceFileName}</span>}
                  {item.createdAt && <span>Saved {new Date(item.createdAt).toLocaleDateString()}</span>}
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isBusy}
                onClick={() => onRestore(item.id)}
                data-testid={`button-restore-scan-${item.id}`}
              >
                {restoringId === item.id
                  ? <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  : <RotateCcw className="mr-2 h-4 w-4" />}
                Restore
              </Button>
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={isBusy}
                    data-testid={`button-permanent-delete-scan-${item.id}`}
                  >
                    {permanentlyDeletingId === item.id
                      ? <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      : <Trash2 className="mr-2 h-4 w-4" />}
                    Permanently delete
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Permanently delete this scan?</AlertDialogTitle>
                    <AlertDialogDescription>
                      This permanently removes the assessment, source text, and private note. This action cannot be undone.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Keep in recovery bin</AlertDialogCancel>
                    <AlertDialogAction
                      onClick={() => onPermanentlyDelete(item.id)}
                      disabled={isBusy}
                      className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                      data-testid={`button-confirm-permanent-delete-scan-${item.id}`}
                    >
                      Delete permanently
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </CardContent>
          </Card>
        );
      })}
    </section>
  );
}

function PrivateScanNoteEditor({
  scanId,
  privateNote,
  isSaving,
  onSave,
}: {
  scanId: number;
  privateNote: string | null;
  isSaving: boolean;
  onSave: (id: number, privateNote: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState(privateNote ?? "");
  useEffect(() => setDraft(privateNote ?? ""), [privateNote]);

  return (
    <div className="mt-1" onClick={(event) => event.stopPropagation()}>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-7 px-2 text-xs"
        aria-expanded={expanded}
        data-testid={`button-open-private-note-${scanId}`}
        onClick={() => setExpanded((current) => !current)}
      >
        <FileText className="mr-1 h-3.5 w-3.5" />
        {privateNote ? "Edit private note" : "Add private note"}
        {privateNote ? <span className="ml-1 text-muted-foreground">· Saved</span> : null}
      </Button>
      {expanded && (
        <div className="mt-2 space-y-2 rounded-md border bg-background p-3" data-testid={`private-note-editor-${scanId}`}>
          <label htmlFor={`private-note-${scanId}`} className="text-xs font-medium">
            Private note
          </label>
          <Textarea
            id={`private-note-${scanId}`}
            value={draft}
            maxLength={2000}
            rows={3}
            placeholder="Add a reminder for yourself about this scan."
            aria-label={`Private note for saved scan ${scanId}`}
            data-testid={`textarea-private-note-${scanId}`}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              Only you can see this note. It is not included in AI analysis or exports. {draft.length}/2000
            </p>
            <Button
              type="button"
              size="sm"
              disabled={isSaving || draft === (privateNote ?? "")}
              onClick={() => onSave(scanId, draft)}
              data-testid={`button-save-private-note-${scanId}`}
            >
              {isSaving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              Save note
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function getMatchingSourcePreview(source: string, query: string): string | null {
  if (!query) return null;
  const index = source.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
  if (index < 0) return null;

  const start = Math.max(0, index - 45);
  const end = Math.min(source.length, index + query.length + 65);
  const excerpt = source.slice(start, end).replace(/\s+/g, " ").trim();
  return `${start > 0 ? "… " : ""}${excerpt}${end < source.length ? " …" : ""}`;
}

function highlightSearchText(text: string, query: string, scanId: number): ReactNode {
  const term = query.trim();
  if (!term) return text;

  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(${escaped})`, "gi"));
  if (parts.length === 1) return text;

  const normalizedTerm = term.toLocaleLowerCase();
  return parts.map((part, index) => part.toLocaleLowerCase() === normalizedTerm
    ? (
      <mark
        key={index}
        data-testid={`history-search-highlight-${scanId}`}
        className="rounded-sm bg-amber-200 px-0.5 text-amber-950 dark:bg-amber-400/30 dark:text-amber-100"
      >
        {part}
      </mark>
    )
    : part);
}

function RiskDot({ level }: { level?: string }) {
  const color =
    level === "safe"
      ? "bg-green-500"
      : level === "caution"
        ? "bg-yellow-500"
        : level === "danger"
          ? "bg-red-500"
          : "bg-muted-foreground";
  return <div className={`h-2.5 w-2.5 rounded-full flex-shrink-0 ${color}`} />;
}
