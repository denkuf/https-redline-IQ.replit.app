import { useEffect, useState } from "react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Logo } from "@/components/Logo";

export default function PasswordRecovery({ reset = false }: { reset?: boolean }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [token] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get("token") || "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [complete, setComplete] = useState(false);

  useEffect(() => {
    if (reset && window.location.hash) {
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, [reset]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (reset && password !== confirmation) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch(`/api/auth/${reset ? "reset-password" : "forgot-password"}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reset ? { token, password } : { email }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Please try again.");
      setMessage(data.message);
      setComplete(true);
      setPassword("");
      setConfirmation("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to connect. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const missingToken = reset && !/^[a-f0-9]{64}$/.test(token);
  return (
    <div className="min-h-screen bg-gradient-to-b from-primary/5 to-background flex flex-col items-center justify-center p-6 gap-6">
      <Logo size="xl" />
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>{reset ? "Set a new password" : "Forgot your password?"}</CardTitle>
          <CardDescription>
            {reset
              ? "Choose a new password for your existing account. Reset links expire after one hour."
              : "Enter your account email to receive a reset link. This also lets Replit users set an app password."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {complete ? (
            <div role="status" className="space-y-4">
              <p className="text-sm" data-testid="text-recovery-success">{message}</p>
              {reset ? (
                <Button asChild className="w-full"><a href="/login">Sign in with new password</a></Button>
              ) : (
                <Button variant="outline" onClick={() => { setComplete(false); setMessage(""); }}>Send another link</Button>
              )}
            </div>
          ) : missingToken ? (
            <p role="alert" className="text-sm text-destructive">This reset link is missing or invalid. Request a new link below.</p>
          ) : (
            <form onSubmit={submit} className="space-y-4">
              {!reset ? (
                <div className="space-y-2">
                  <Label htmlFor="recovery-email">Account email</Label>
                  <Input id="recovery-email" type="email" autoComplete="email" required maxLength={254}
                    value={email} onChange={e => setEmail(e.target.value)} disabled={busy} data-testid="input-recovery-email" />
                </div>
              ) : (
                <>
                  <div className="space-y-2">
                    <Label htmlFor="new-password">New password</Label>
                    <Input id="new-password" type="password" autoComplete="new-password" required minLength={8} maxLength={72}
                      value={password} onChange={e => setPassword(e.target.value)} disabled={busy} data-testid="input-new-password" />
                    <p className="text-xs text-muted-foreground">At least 8 characters. Existing sessions will be signed out.</p>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="confirm-new-password">Confirm new password</Label>
                    <Input id="confirm-new-password" type="password" autoComplete="new-password" required minLength={8} maxLength={72}
                      value={confirmation} onChange={e => setConfirmation(e.target.value)} disabled={busy} data-testid="input-confirm-new-password" />
                  </div>
                </>
              )}
              {error && <p role="alert" className="text-sm text-destructive" data-testid="text-recovery-error">{error}</p>}
              <Button type="submit" className="w-full" disabled={busy} data-testid="button-recovery-submit">
                {busy ? (reset ? "Updating password…" : "Sending…") : (reset ? "Save new password" : "Send reset link")}
              </Button>
            </form>
          )}
          {reset && !complete && <Link href="/forgot-password" className="block text-sm text-primary hover:underline">Request a new reset link</Link>}
          <a href="/api/login" className="block text-sm text-primary hover:underline">Continue with Replit</a>
          <Link href="/login" className="block text-sm text-muted-foreground hover:underline">Back to sign in</Link>
        </CardContent>
      </Card>
    </div>
  );
}
