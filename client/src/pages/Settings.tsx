import { useState, useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
import { Settings as SettingsIcon, Shield, Trash2, Bell, AlertTriangle, UserX, Mail, CheckCircle2, Send } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Disclaimer } from "@/components/Disclaimer";
import { useAuth } from "@/hooks/use-auth";
import { SmtpProviderGuide } from "@/components/SmtpProviderGuide";
import { PILOT_ACCESS_STATEMENT } from "@shared/pilotTerms";

interface AccountSettings {
  notificationsEnabled: boolean;
  isAdmin: boolean;
  emailStatus: "configured" | "not_configured" | "unavailable";
  usage: { savedContracts: number; completedAssessments: number; savedScans: number; signedContracts: number };
}

export default function Settings() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const accountQuery = useQuery<AccountSettings>({ queryKey: ["/api/account/settings"] });
  const account = accountQuery.data;
  const notificationMutation = useMutation({
    mutationFn: async (notificationsEnabled: boolean) => {
      const res = await apiRequest("PATCH", "/api/account/settings", { notificationsEnabled });
      return res.json();
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/account/settings"] }),
    onError: () => toast({ title: "Preference not saved", description: "Please retry. Your previous setting is unchanged.", variant: "destructive" }),
  });

  // SMTP config state
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("587");
  const [smtpUser, setSmtpUser] = useState("");
  const [smtpPass, setSmtpPass] = useState("");
  const [emailFrom, setEmailFrom] = useState("");
  const emailConfigFieldsInitialized = useRef(false);
  const testEmail = user?.email || "";
  const [testEmailCooldownUntil, setTestEmailCooldownUntil] = useState<number | null>(null);
  const [testEmailClock, setTestEmailClock] = useState(Date.now());
  const startTestEmailCooldown = (seconds: number) => {
    const now = Date.now();
    setTestEmailClock(now);
    setTestEmailCooldownUntil(seconds > 0 ? now + seconds * 1000 : null);
  };
  const testEmailRetrySeconds = testEmailCooldownUntil
    ? Math.max(0, Math.ceil((testEmailCooldownUntil - testEmailClock) / 1000))
    : 0;

  useEffect(() => {
    if (!testEmailCooldownUntil) return;
    const timer = window.setInterval(() => setTestEmailClock(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [testEmailCooldownUntil]);

  useEffect(() => {
    if (testEmailCooldownUntil && testEmailRetrySeconds === 0) setTestEmailCooldownUntil(null);
  }, [testEmailCooldownUntil, testEmailRetrySeconds]);

  const {
    data: emailConfig,
    isError: emailConfigError,
    isLoading: emailConfigLoading,
    refetch: refetchEmailConfig,
  } = useQuery<Record<string, any>>({
    queryKey: ["/api/admin/email-config"],
    enabled: account?.isAdmin === true,
    staleTime: 0,
    refetchOnMount: "always",
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/admin/email-config");
      return res.json();
    },
  });
  useEffect(() => {
      if (emailConfig) {
        if (!emailConfigFieldsInitialized.current) {
          emailConfigFieldsInitialized.current = true;
          setSmtpHost(emailConfig.SMTP_HOST || "");
          setSmtpPort(emailConfig.SMTP_PORT || "587");
          setSmtpUser("");
          setSmtpPass("");
          setEmailFrom(emailConfig.EMAIL_FROM || "");
        }
        const retrySeconds = Number(emailConfig.testEmailCooldownSeconds) || 0;
        startTestEmailCooldown(retrySeconds);
      }
  }, [emailConfig]);

  const saveEmailConfigMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/admin/email-config", {
        SMTP_HOST: smtpHost,
        SMTP_PORT: smtpPort,
        SMTP_USER: smtpUser,
        SMTP_PASS: smtpPass,
        EMAIL_FROM: emailFrom,
      });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/email-config"] });
      queryClient.invalidateQueries({ queryKey: ["/api/account/settings"] });
      setSmtpPass("");
      setSmtpUser("");
      toast({ title: "Email configuration saved", description: "SMTP settings have been updated." });
    },
    onError: (error: any) => {
      toast({ title: "Save failed", description: error.message || "Could not save email configuration.", variant: "destructive" });
    },
  });

  const removeSmtpCredentialsMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("DELETE", "/api/admin/email-config/credentials");
      return res.json() as Promise<{ removed: boolean; environmentCredentialsConfigured: boolean }>;
    },
    onSuccess: (result) => {
      setSmtpUser("");
      setSmtpPass("");
      queryClient.invalidateQueries({ queryKey: ["/api/admin/email-config"] });
      queryClient.invalidateQueries({ queryKey: ["/api/account/settings"] });
      toast({
        title: result.removed ? "Saved SMTP credentials removed" : "No saved SMTP credentials",
        description: result.environmentCredentialsConfigured
          ? "Environment-provided SMTP credentials remain active and may still be used."
          : "Email delivery may stop until SMTP credentials are saved again.",
      });
    },
    onError: (error: any) => {
      toast({ title: "Could not remove SMTP credentials", description: error.message || "Saved credentials were not changed.", variant: "destructive" });
    },
  });

  const testEmailMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/admin/email-config/test", { email: testEmail });
      return res.json();
    },
    onSuccess: (result: { cooldownSeconds?: number }) => {
      startTestEmailCooldown(result.cooldownSeconds || 0);
      toast({ title: "Test email sent", description: `A test message was sent to ${testEmail}.` });
    },
    onError: (error: any) => {
      if (error.retryAfterSeconds) startTestEmailCooldown(error.retryAfterSeconds);
      toast({ title: "Test failed", description: error.message || "Could not send test email. Check your SMTP settings.", variant: "destructive" });
    },
  });

  const purgeAllMutation = useMutation({
    mutationFn: async () => {
      await apiRequest("DELETE", "/api/contracts/purge-all");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/contracts"] });
      toast({
        title: "All data deleted",
        description: "All your contracts have been permanently removed.",
      });
    },
    onError: () => {
      toast({
        title: "Delete failed",
        description: "Unable to delete data. Please try again.",
        variant: "destructive",
      });
    },
  });

  const deleteAccountMutation = useMutation({
    mutationFn: async () => {
      await apiRequest("DELETE", "/api/auth/account");
    },
    onSuccess: () => {
      toast({
        title: "Account deleted",
        description: "Your account has been permanently removed.",
      });
      window.location.href = "/";
    },
    onError: () => {
      toast({
        title: "Delete failed",
        description: "Unable to delete account. Please try again.",
        variant: "destructive",
      });
    },
  });

  return (
    <div className="max-w-2xl mx-auto">
      <div className="mb-8">
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <SettingsIcon className="h-6 w-6 text-primary" />
          Settings
        </h1>
        <p className="text-muted-foreground mt-1">
          Manage your privacy and notification preferences
        </p>
      </div>

      <div className="space-y-6">
        {accountQuery.isError && <div role="alert"><p>Could not load your settings or usage.</p><Button variant="outline" onClick={() => accountQuery.refetch()}>Retry loading settings</Button></div>}
        <Card data-testid="card-pilot-access">
          <CardHeader>
            <CardTitle>Pilot access and pricing</CardTitle>
            <CardDescription>
              {PILOT_ACCESS_STATEMENT}
            </CardDescription>
          </CardHeader>
        </Card>
        {account && <Card><CardHeader><CardTitle>Your usage</CardTitle><CardDescription>Saved records in this account, not a billing plan or quota.</CardDescription></CardHeader><CardContent className="text-sm space-y-1">
          <p>{account.usage.savedContracts} saved contracts · {account.usage.completedAssessments} usable assessments</p>
          <p>{account.usage.savedScans} saved scans · {account.usage.signedContracts} signed contracts</p>
        </CardContent></Card>}
        {/* ── Email / SMTP Configuration ── */}
        {account?.isAdmin && <Card data-testid="card-email-config">
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle className="flex items-center gap-2">
                <Mail className="h-5 w-5" />
                Email Configuration
              </CardTitle>
              {(emailConfig as any)?.configured && (
                <Badge variant="outline" className="text-green-700 border-green-300 bg-green-50 dark:bg-green-950/30 dark:text-green-400 dark:border-green-800 gap-1">
                  <CheckCircle2 className="h-3 w-3" />
                  Configured
                </Badge>
              )}
            </div>
            <CardDescription>
              Administrator-only setup for verification and password-reset email. You can configure it later. Use a public SMTP relay on port 25, 465, 587, or 2525; private or internal relays are blocked. Saved credentials are encrypted and never returned to the browser. Leave credential fields blank to keep existing values or environment secrets.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {emailConfigLoading && <p role="status">Loading saved email settings…</p>}
            {emailConfigError && <div role="alert" className="space-y-2">
              <p>Could not load email configuration. Do not assume email delivery is available.</p>
              <Button variant="outline" size="sm" onClick={() => refetchEmailConfig()}>Retry loading email settings</Button>
            </div>}
            {emailConfig?.passwordConfigured && <p className="text-sm text-muted-foreground">SMTP credentials are saved. A successful test is still required to confirm delivery.</p>}
            {emailConfig?.environmentCredentialsConfigured && (
              <p className="text-sm text-muted-foreground" data-testid="smtp-environment-credentials-note">
                Environment-provided SMTP credentials are active and cannot be removed from this screen.
              </p>
            )}
            <SmtpProviderGuide onApply={(host, port) => {
              setSmtpHost(host);
              setSmtpPort(port);
            }} disabled={!emailConfig} />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="smtp-host">SMTP Host</Label>
                <Input
                  id="smtp-host"
                  placeholder="smtp.gmail.com"
                  value={smtpHost}
                  disabled={!emailConfig}
                  onChange={(e) => setSmtpHost(e.target.value)}
                  data-testid="input-smtp-host"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="smtp-port">Port</Label>
                <Input
                  id="smtp-port"
                  placeholder="587"
                  value={smtpPort}
                  disabled={!emailConfig}
                  onChange={(e) => setSmtpPort(e.target.value)}
                  data-testid="input-smtp-port"
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="smtp-user">SMTP Username</Label>
              <Input
                id="smtp-user"
                placeholder="you@example.com"
                value={smtpUser}
                  disabled={!emailConfig}
                onChange={(e) => setSmtpUser(e.target.value)}
                data-testid="input-smtp-user"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="smtp-pass">SMTP Password / App Password / API Key</Label>
              <Input
                id="smtp-pass"
                type="password"
                placeholder="••••••••"
                value={smtpPass}
                  disabled={!emailConfig}
                onChange={(e) => setSmtpPass(e.target.value)}
                data-testid="input-smtp-pass"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="email-from">From Address</Label>
              <Input
                id="email-from"
                placeholder="noreply@yourdomain.com"
                value={emailFrom}
                  disabled={!emailConfig}
                onChange={(e) => setEmailFrom(e.target.value)}
                data-testid="input-email-from"
              />
              <p className="text-xs text-muted-foreground">The address users see in the "From" field. Defaults to SMTP username if blank.</p>
            </div>

            <Button
              onClick={() => saveEmailConfigMutation.mutate()}
              disabled={saveEmailConfigMutation.isPending || !emailConfig}
              data-testid="button-save-email-config"
            >
              {saveEmailConfigMutation.isPending ? "Saving…" : "Save Email Settings"}
            </Button>

            {emailConfig?.savedCredentialsConfigured && (
              <div className="space-y-2 border-t pt-4" data-testid="saved-smtp-credential-controls">
                <div className="space-y-1">
                  <Label>Saved SMTP credentials</Label>
                  <p className="text-sm text-muted-foreground">
                    Remove the encrypted username and password saved in the app. Host, port, and From address will stay.
                  </p>
                </div>
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={removeSmtpCredentialsMutation.isPending || saveEmailConfigMutation.isPending}
                      data-testid="button-remove-smtp-credentials"
                    >
                      Remove saved credentials
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Remove saved SMTP credentials?</AlertDialogTitle>
                      <AlertDialogDescription>
                        This removes only the saved SMTP username and password. It also clears any credentials currently typed into this form.
                        Host, port, and From address remain unchanged. Environment-provided credentials are not affected.
                        {emailConfig.environmentCredentialsConfigured
                          ? " Environment credentials remain active and may still be used."
                          : " If no environment credentials are set, email delivery will stop until credentials are saved again."}
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel data-testid="button-cancel-remove-smtp-credentials">Keep credentials</AlertDialogCancel>
                      <AlertDialogAction
                        onClick={() => removeSmtpCredentialsMutation.mutate()}
                        disabled={removeSmtpCredentialsMutation.isPending}
                        className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                        data-testid="button-confirm-remove-smtp-credentials"
                      >
                        {removeSmtpCredentialsMutation.isPending ? "Removing…" : "Remove credentials"}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </div>
            )}

            {(emailConfig as any)?.configured && (
              <div className="pt-4 border-t space-y-2">
                <Label>Send a test email</Label>
                <p className="text-sm text-muted-foreground">Test emails go only to your administrator account. You can send one test per minute.</p>
                <div className="flex gap-2">
                  <Input
                    value={testEmail}
                    readOnly
                    disabled={!emailConfig}
                    className="flex-1"
                    data-testid="input-test-email"
                  />
                  <Button
                    variant="outline"
                    onClick={() => testEmailMutation.mutate()}
                    disabled={!emailConfig || testEmailMutation.isPending || !testEmail || testEmailRetrySeconds > 0}
                    data-testid="button-send-test-email"
                  >
                    <Send className="h-4 w-4 mr-2" />
                    {testEmailMutation.isPending ? "Sending…" : testEmailRetrySeconds > 0 ? `Try again in ${testEmailRetrySeconds}s` : "Send Test"}
                  </Button>
                </div>
                {testEmailRetrySeconds > 0 && <p role="status" className="text-sm text-muted-foreground">You can send another test in {testEmailRetrySeconds} seconds.</p>}
              </div>
            )}
          </CardContent>
        </Card>}

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Bell className="h-5 w-5" />
              Notifications
            </CardTitle>
            <CardDescription>
              Control how and when you receive notifications
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="space-y-0.5">
                <Label htmlFor="notifications">In-app review notifications</Label>
                <p className="text-sm text-muted-foreground">
                  Allow reminders to review stale signed-contract analyses. Security and account-recovery emails are not affected.
                </p>
              </div>
              <Switch
                id="notifications"
                checked={account?.notificationsEnabled ?? false}
                onCheckedChange={(checked) => notificationMutation.mutate(checked)}
                disabled={!account || notificationMutation.isPending}
                data-testid="switch-notifications"
              />
            </div>
            <p className="text-sm text-muted-foreground">{account?.emailStatus === "configured"
              ? "Email service is configured; delivery has not been confirmed here."
              : account?.emailStatus === "not_configured"
                ? "Email service is not configured. Verification and password-reset emails cannot be delivered yet."
                : "Email availability is unknown."}</p>
            <p className="text-sm text-muted-foreground">Scheduled deadline emails are not available. Review tracked deadlines in the dashboard.</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Shield className="h-5 w-5" />
              Privacy Controls
            </CardTitle>
            <CardDescription>
              Manage your data and privacy settings
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="space-y-2">
              <Label>Contract retention</Label>
              <p className="text-sm text-muted-foreground">
                Automatic deletion is not available. Your saved contracts remain until you delete them using the controls below.
              </p>
            </div>

            <div className="pt-4 border-t">
              <div className="flex items-start justify-between">
                <div className="space-y-0.5">
                  <Label className="text-destructive flex items-center gap-2">
                    <Trash2 className="h-4 w-4" />
                    Delete All Data
                  </Label>
                  <p className="text-sm text-muted-foreground">
                    Permanently remove all your contracts and analysis history
                  </p>
                </div>
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button variant="destructive" data-testid="button-delete-all">
                      Delete All
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle className="flex items-center gap-2">
                        <AlertTriangle className="h-5 w-5 text-destructive" />
                        Delete All Data?
                      </AlertDialogTitle>
                      <AlertDialogDescription>
                        This will permanently delete all your contracts and analysis history.
                        This action cannot be undone.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Cancel</AlertDialogCancel>
                      <AlertDialogAction
                        onClick={() => purgeAllMutation.mutate()}
                        className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                      >
                        Yes, Delete Everything
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-destructive">
              <UserX className="h-5 w-5" />
              Delete Account
            </CardTitle>
            <CardDescription>
              Permanently delete your account and all associated data
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex items-start justify-between">
              <div className="space-y-0.5">
                <p className="text-sm text-muted-foreground">
                  This will permanently delete your account ({user?.email}), all your contracts, 
                  analysis history, and any other data associated with your account. 
                  This action cannot be undone.
                </p>
              </div>
            </div>
            <div className="mt-4">
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button variant="destructive" data-testid="button-delete-account">
                    <UserX className="h-4 w-4 mr-2" />
                    Delete My Account
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle className="flex items-center gap-2">
                      <AlertTriangle className="h-5 w-5 text-destructive" />
                      Delete Your Account?
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                      This will permanently delete your account and all associated data including 
                      contracts, analysis history, and settings. You will be logged out immediately.
                      This action cannot be undone.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      onClick={() => deleteAccountMutation.mutate()}
                      className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                      data-testid="button-confirm-delete-account"
                    >
                      Yes, Delete My Account
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5" />
              Legal Disclaimer
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="prose prose-sm dark:prose-invert max-w-none">
              <p className="text-muted-foreground">
                Redline IQ provides informational analysis of contracts using artificial intelligence.
                This service is not a substitute for professional legal advice.
              </p>
              <ul className="text-muted-foreground space-y-2 mt-4">
                <li>Our analysis is for informational purposes only</li>
                <li>We do not provide legal advice or representation</li>
                <li>Important decisions should be reviewed by a qualified attorney</li>
                <li>AI analysis may contain errors or miss context-specific issues</li>
                <li>We are not liable for decisions made based on our analysis</li>
              </ul>
            </div>
            <Disclaimer className="mt-6" />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
