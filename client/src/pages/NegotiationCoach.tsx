import { useState, useRef } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { UploadSizeHint } from "@/components/UploadSizeHint";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { MessageSquare, Loader2, Copy, Check, Lightbulb, Upload, X, FileText, ArrowLeft, History, RotateCcw } from "lucide-react";
import { useLocation } from "wouter";
import { apiRequest, aiFetch, queryClient, isUnreadableUploadError } from "@/lib/queryClient";
import { AIFeedback } from "@/components/AIFeedback";
import { negotiationResultSchema } from "@shared/aiResults";
import { useToast } from "@/hooks/use-toast";
import { getOversizedFileMessage } from "@/lib/uploadSizeValidation";

interface NegotiationResult {
  strategy: string;
  replies: { tone: string; message: string }[];
}

interface CoachSession {
  id: number;
  counterpartyMessage: string;
  aiStrategy: string | null;
  draftReplies: { tone: string; message: string }[] | null;
  createdAt: string;
}

async function readNegotiationResult(response: Response): Promise<NegotiationResult> {
  try {
    return negotiationResultSchema.parse(await response.json());
  } catch {
    throw new Error("The response was incomplete. Your input is still here; please retry.");
  }
}

export default function NegotiationCoach() {
  const [message, setMessage] = useState("");
  const [result, setResult] = useState<NegotiationResult | null>(null);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const messageInputRef = useRef<HTMLTextAreaElement>(null);
  const [, setLocation] = useLocation();
  const { toast } = useToast();

  const sessionsQuery = useQuery<CoachSession[]>({
    queryKey: ["/api/negotiation-coach/sessions"],
  });

  const coachMutation = useMutation({
    mutationFn: async ({ text, file }: { text: string; file: File | null }) => {
      if (file) {
        const formData = new FormData();
        formData.append("file", file);
        if (text.trim()) formData.append("message", text);
        const res = await aiFetch("/api/negotiation-coach", {
          method: "POST",
          body: formData,
          credentials: "include",
        });
        if (!res.ok) throw new Error("Failed to generate replies");
        return readNegotiationResult(res);
      }
      const response = await apiRequest("POST", "/api/negotiation-coach", { message: text });
      return readNegotiationResult(response);
    },
    onSuccess: (data) => {
      setResult(data);
      queryClient.invalidateQueries({ queryKey: ["/api/negotiation-coach/sessions"] });
    },
  });

  const openSavedDraft = (session: CoachSession) => {
    const savedResult = negotiationResultSchema.safeParse({
      strategy: session.aiStrategy,
      replies: session.draftReplies,
    });
    if (!savedResult.success) {
      toast({
        title: "Saved draft is incomplete",
        description: "This draft cannot be reopened because its response options are missing.",
        variant: "destructive",
      });
      return;
    }
    setMessage(session.counterpartyMessage);
    setUploadedFile(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
    setResult(savedResult.data);
    setCopiedIndex(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleSubmit = () => {
    if (message.trim() || uploadedFile) {
      coachMutation.mutate({ text: message, file: uploadedFile });
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const tooLargeMessage = getOversizedFileMessage(file);
    if (tooLargeMessage) {
      toast({ title: "File is too large", description: tooLargeMessage, variant: "destructive" });
      return;
    }
    setUploadedFile(file);
  };

  const copyReply = async (text: string, index: number) => {
    await navigator.clipboard.writeText(text);
    setCopiedIndex(index);
    setTimeout(() => setCopiedIndex(null), 2000);
  };

  const getToneBadgeVariant = (tone: string): "default" | "secondary" | "destructive" | "outline" => {
    switch (tone.toLowerCase()) {
      case "firm":
        return "destructive";
      case "friendly":
        return "default";
      case "professional":
        return "secondary";
      default:
        return "outline";
    }
  };

  return (
    <div className="container max-w-4xl mx-auto py-8 px-4">
      <div className="mb-8">
        <div className="flex items-center gap-3 mb-2">
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 -ml-1 shrink-0"
            onClick={() => setLocation("/dashboard")}
            data-testid="button-back"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center">
            <MessageSquare className="h-5 w-5 text-primary" />
          </div>
          <h1 className="text-2xl font-bold">Negotiation Coach</h1>
        </div>
        <p className="text-muted-foreground">
          Paste what the other party said, and get strategic responses in different tones.
        </p>
      </div>

      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="text-lg">What did they say?</CardTitle>
          <CardDescription>
            Paste the other party's message, email, or response
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            ref={messageInputRef}
            placeholder="e.g., We cannot change that clause, it is our standard policy..."
            className="min-h-[120px]"
            data-testid="input-counterparty-message"
          />

          <div className="flex items-center gap-3">
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.docx,.doc,.txt,.png,.jpg,.jpeg"
              onChange={handleFileChange}
              className="hidden"
              data-testid="input-file-upload"
            />
            <Button
              variant="outline"
              size="sm"
              onClick={() => fileInputRef.current?.click()}
              data-testid="button-upload-file"
            >
              <Upload className="h-4 w-4 mr-2" />
              Upload File
            </Button>
            {uploadedFile && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground bg-muted px-3 py-1.5 rounded-md">
                <FileText className="h-4 w-4 flex-shrink-0" />
                <span className="truncate max-w-[200px]">{uploadedFile.name}</span>
                <button
                  onClick={() => {
                    setUploadedFile(null);
                    if (fileInputRef.current) fileInputRef.current.value = "";
                  }}
                  className="hover:text-foreground"
                  data-testid="button-remove-file"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}
          </div>

          <p className="text-xs text-muted-foreground">
            Paste text above or upload a file (PDF, DOCX, image) containing their message
          </p>
          <UploadSizeHint />

          <Button
            onClick={handleSubmit}
            disabled={(!message.trim() && !uploadedFile) || coachMutation.isPending}
            data-testid="button-get-replies"
          >
            {coachMutation.isPending ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Generating Responses...
              </>
            ) : (
              <>
                <MessageSquare className="mr-2 h-4 w-4" />
                Get Response Options
              </>
            )}
          </Button>
        </CardContent>
      </Card>

      <section className="space-y-3 mb-6" data-testid="coach-history">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4" />
          <h2 className="text-sm font-semibold">Saved drafts</h2>
        </div>
        {sessionsQuery.isLoading && (
          <p className="text-sm text-muted-foreground">Loading saved drafts…</p>
        )}
        {sessionsQuery.isError && (
          <div role="alert" className="flex items-center justify-between gap-3 rounded-md border p-3">
            <p className="text-sm text-muted-foreground">Could not load saved drafts.</p>
            <Button variant="outline" size="sm" onClick={() => sessionsQuery.refetch()}>
              Retry
            </Button>
          </div>
        )}
        {!sessionsQuery.isLoading && !sessionsQuery.isError && sessionsQuery.data?.length === 0 && (
          <p className="text-sm text-muted-foreground">Your saved response options will appear here.</p>
        )}
        {sessionsQuery.data?.map((session) => (
          <Card key={session.id} data-testid={`coach-session-${session.id}`}>
            <CardContent className="flex flex-col sm:flex-row sm:items-center gap-3 p-4">
              <div className="flex-1 min-w-0 space-y-1">
                <p className="text-sm font-medium line-clamp-2">
                  {session.counterpartyMessage}
                </p>
                <p className="text-xs text-muted-foreground">
                  {session.createdAt ? new Date(session.createdAt).toLocaleDateString() : "Saved draft"}
                  {session.draftReplies?.length ? ` · ${session.draftReplies.length} response options` : ""}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => openSavedDraft(session)}
                data-testid={`button-open-coach-session-${session.id}`}
              >
                <RotateCcw className="mr-2 h-4 w-4" />
                Reopen draft
              </Button>
            </CardContent>
          </Card>
        ))}
      </section>

      <AIFeedback
        pending={coachMutation.isPending}
        error={coachMutation.error}
        retry={handleSubmit}
        recoveryAction={isUnreadableUploadError(coachMutation.error) && uploadedFile ? {
          label: "Remove file and use typed text",
          onClick: () => {
            setUploadedFile(null);
            window.setTimeout(() => messageInputRef.current?.focus(), 0);
          },
        } : undefined}
      />
      {result && !coachMutation.isPending && !coachMutation.isError && (
        <div className="space-y-6" data-testid="negotiation-result">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-lg">
                <Lightbulb className="h-5 w-5 text-primary" />
                Strategy Advice
              </CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-muted-foreground">{result.strategy}</p>
            </CardContent>
          </Card>

          <div className="space-y-4">
            <h3 className="font-semibold">Choose Your Response:</h3>
            {result.replies.map((reply, index) => (
              <Card key={index} className="hover-elevate" data-testid={`reply-${reply.tone.toLowerCase()}`}>
                <CardHeader className="pb-2">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <Badge variant={getToneBadgeVariant(reply.tone)} data-testid={`badge-tone-${reply.tone.toLowerCase()}`}>{reply.tone}</Badge>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => copyReply(reply.message, index)}
                      data-testid={`button-copy-reply-${index}`}
                    >
                      {copiedIndex === index ? (
                        <>
                          <Check className="mr-2 h-4 w-4" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="mr-2 h-4 w-4" />
                          Copy
                        </>
                      )}
                    </Button>
                  </div>
                </CardHeader>
                <CardContent>
                  <p className="text-foreground">{reply.message}</p>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
