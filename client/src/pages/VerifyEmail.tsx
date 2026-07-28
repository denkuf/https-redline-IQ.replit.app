import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Logo } from "@/components/Logo";
import { Shield, Mail, RefreshCw } from "lucide-react";

interface VerifyEmailProps {
  email: string;
  devCode?: string; // only populated in development when SMTP is not configured
}

export default function VerifyEmail({ email, devCode: initialDevCode }: VerifyEmailProps) {
  const { toast } = useToast();
  const [code, setCode] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  // Dev-only: show code on screen when SMTP is not configured
  const [devCode, setDevCode] = useState(() => {
    if (initialDevCode) return initialDevCode;
    return sessionStorage.getItem("dev_verification_code") || "";
  });

  useEffect(() => {
    if (cooldown > 0) {
      const timer = setTimeout(() => setCooldown(cooldown - 1), 1000);
      return () => clearTimeout(timer);
    }
  }, [cooldown]);

  const handleVerify = async () => {
    if (code.length !== 6) return;
    setIsVerifying(true);
    try {
      await apiRequest("POST", "/api/auth/verify-email", { code });
      sessionStorage.removeItem("dev_verification_code");
      toast({
        title: "Email Verified",
        description: "Your account is now active!",
      });
      queryClient.invalidateQueries({ queryKey: ["/api/auth/user"] });
      window.location.href = "/";
    } catch (error: any) {
      toast({
        title: "Verification Failed",
        description: error.message || "Invalid or expired code. Please try again.",
        variant: "destructive",
      });
      setCode("");
    } finally {
      setIsVerifying(false);
    }
  };

  const handleResend = async () => {
    setIsResending(true);
    try {
      const response = await apiRequest("POST", "/api/auth/resend-code", {});
      const data = await response.json();
      // In dev, server may return the code for display
      if (data.devCode) {
        setDevCode(data.devCode);
      }
      toast({
        title: "Code Sent",
        description: "A new verification code has been sent to your email.",
      });
      setCooldown(30);
      setCode("");
    } catch (error: any) {
      toast({
        title: "Failed to Resend",
        description: error.message || "We couldn't send your verification email. Please try again.",
        variant: "destructive",
      });
    } finally {
      setIsResending(false);
    }
  };

  const maskedEmail = email
    ? email.replace(/(.{2})(.*)(@.*)/, "$1***$3")
    : "";

  return (
    <div className="min-h-screen bg-gradient-to-b from-primary/5 to-background flex items-center justify-center p-4">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <div className="flex justify-center mb-4">
            <div className="h-16 w-16 rounded-2xl bg-primary/10 flex items-center justify-center">
              <Mail className="h-8 w-8 text-primary" />
            </div>
          </div>
          <CardTitle className="text-2xl">Verify Your Email</CardTitle>
          <CardDescription>
            We sent a 6-digit code to <span className="font-medium text-foreground">{maskedEmail}</span>
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {/* Dev-only: display the code on screen when SMTP is not configured */}
          {devCode && (
            <div className="p-4 rounded-lg bg-amber-50 border border-amber-200 dark:bg-amber-950/30 dark:border-amber-800 text-center">
              <p className="text-xs text-amber-700 dark:text-amber-400 mb-1 font-medium">
                Development mode — code displayed (SMTP not configured)
              </p>
              <p className="text-2xl font-bold tracking-[0.5em] text-amber-800 dark:text-amber-300" data-testid="text-verification-code">
                {devCode}
              </p>
            </div>
          )}

          <div className="flex flex-col items-center gap-4">
            <p className="text-sm text-muted-foreground">Enter the 6-digit code from your email</p>
            <InputOTP
              maxLength={6}
              value={code}
              onChange={setCode}
              data-testid="input-verification-code"
            >
              <InputOTPGroup>
                <InputOTPSlot index={0} />
                <InputOTPSlot index={1} />
                <InputOTPSlot index={2} />
                <InputOTPSlot index={3} />
                <InputOTPSlot index={4} />
                <InputOTPSlot index={5} />
              </InputOTPGroup>
            </InputOTP>
          </div>

          <Button
            onClick={handleVerify}
            disabled={code.length !== 6 || isVerifying}
            className="w-full"
            data-testid="button-verify"
          >
            {isVerifying ? (
              <>
                <div className="h-4 w-4 mr-2 border-2 border-white border-t-transparent rounded-full animate-spin" />
                Verifying...
              </>
            ) : (
              <>
                <Shield className="h-4 w-4 mr-2" />
                Verify Email
              </>
            )}
          </Button>

          <div className="text-center">
            <Button
              variant="ghost"
              size="sm"
              onClick={handleResend}
              disabled={isResending || cooldown > 0}
              data-testid="button-resend-code"
            >
              <RefreshCw className={`h-4 w-4 mr-2 ${isResending ? "animate-spin" : ""}`} />
              {cooldown > 0 ? `Resend in ${cooldown}s` : "Resend Code"}
            </Button>
          </div>

          <div className="text-center">
            <p className="text-xs text-muted-foreground">
              Powered by <Logo size="sm" />
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
