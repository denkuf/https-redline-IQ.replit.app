import { useState } from "react";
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

export default function Settings() {
  const [notifications, setNotifications] = useState(true);
  const [autoDeleteDays, setAutoDeleteDays] = useState("30");
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { user } = useAuth();

  // SMTP config state
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("587");
  const [smtpUser, setSmtpUser] = useState("");
  const [smtpPass, setSmtpPass] = useState("");
  const [emailFrom, setEmailFrom] = useState("");
  const [testEmail, setTestEmail] = useState(user?.email || "");
  const [smtpLoaded, setSmtpLoaded] = useState(false);

  const { data: emailConfig } = useQuery({
    queryKey: ["/api/admin/email-config"],
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/admin/email-config");
      return res.json();
    },
    onSuccess: (data: any) => {
      if (!smtpLoaded) {
        setSmtpHost(data.SMTP_HOST || "");
        setSmtpPort(data.SMTP_PORT || "587");
        setSmtpUser(data.SMTP_USER || "");
        setSmtpPass(data.SMTP_PASS || "");
        setEmailFrom(data.EMAIL_FROM || "");
        setSmtpLoaded(true);
      }
    },
  } as any);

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
      setSmtpLoaded(false);
      toast({ title: "Email configuration saved", description: "SMTP settings have been updated." });
    },
    onError: (error: any) => {
      toast({ title: "Save failed", description: error.message || "Could not save email configuration.", variant: "destructive" });
    },
  });

  const testEmailMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/admin/email-config/test", { email: testEmail });
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Test email sent", description: `A test message was sent to ${testEmail}.` });
    },
    onError: (error: any) => {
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
        {/* ── Email / SMTP Configuration ── */}
        <Card data-testid="card-email-config">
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
              SMTP credentials for sending verification emails and notifications. Leave blank to use environment secrets.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="smtp-host">SMTP Host</Label>
                <Input
                  id="smtp-host"
                  placeholder="smtp.gmail.com"
                  value={smtpHost}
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
                onChange={(e) => setSmtpUser(e.target.value)}
                data-testid="input-smtp-user"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="smtp-pass">SMTP Password / App Password</Label>
              <Input
                id="smtp-pass"
                type="password"
                placeholder="••••••••"
                value={smtpPass}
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
                onChange={(e) => setEmailFrom(e.target.value)}
                data-testid="input-email-from"
              />
              <p className="text-xs text-muted-foreground">The address users see in the "From" field. Defaults to SMTP username if blank.</p>
            </div>

            <Button
              onClick={() => saveEmailConfigMutation.mutate()}
              disabled={saveEmailConfigMutation.isPending}
              data-testid="button-save-email-config"
            >
              {saveEmailConfigMutation.isPending ? "Saving…" : "Save Email Settings"}
            </Button>

            {(emailConfig as any)?.configured && (
              <div className="pt-4 border-t space-y-2">
                <Label>Send a test email</Label>
                <div className="flex gap-2">
                  <Input
                    placeholder="recipient@example.com"
                    value={testEmail}
                    onChange={(e) => setTestEmail(e.target.value)}
                    className="flex-1"
                    data-testid="input-test-email"
                  />
                  <Button
                    variant="outline"
                    onClick={() => testEmailMutation.mutate()}
                    disabled={testEmailMutation.isPending || !testEmail}
                    data-testid="button-send-test-email"
                  >
                    <Send className="h-4 w-4 mr-2" />
                    {testEmailMutation.isPending ? "Sending…" : "Send Test"}
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>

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
                <Label htmlFor="notifications">Email Notifications</Label>
                <p className="text-sm text-muted-foreground">
                  Receive updates about your contract analyses
                </p>
              </div>
              <Switch
                id="notifications"
                checked={notifications}
                onCheckedChange={setNotifications}
                data-testid="switch-notifications"
              />
            </div>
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
              <Label htmlFor="auto-delete">Auto-delete contracts after</Label>
              <Select value={autoDeleteDays} onValueChange={setAutoDeleteDays}>
                <SelectTrigger className="w-[200px]" data-testid="select-auto-delete">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="7">7 days</SelectItem>
                  <SelectItem value="30">30 days</SelectItem>
                  <SelectItem value="90">90 days</SelectItem>
                  <SelectItem value="never">Never</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-sm text-muted-foreground">
                Automatically remove old contracts for your privacy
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
