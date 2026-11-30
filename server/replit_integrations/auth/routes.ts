import type { Express, Request, Response, NextFunction } from "express";
import { authStorage } from "./storage";
import { storage } from "../../storage";
import { sendVerificationEmail, sendEmail, isEmailConfigured } from "../../email";
import { consumePasswordReset, issuePasswordReset } from "../../passwordReset";

function getAuthenticatedUserId(req: Request): string | undefined {
  const sessionUserId = (req.session as any)?.userId;
  const passportUser = (req as any).user;
  return sessionUserId || passportUser?.claims?.sub || passportUser?.id;
}

/** Requires a valid session AND a verified email. Use for all product routes. */
export function isAuthenticated(req: Request, res: Response, next: NextFunction): void {
  const userId = getAuthenticatedUserId(req);
  if (userId) {
    authStorage.getUser(userId).then(user => {
      if (!user) {
        res.status(401).json({ message: "Unauthorized" });
      } else if (!user.emailVerified) {
        res.status(403).json({ message: "Email not verified" });
      } else {
        next();
      }
    }).catch(() => {
      res.status(500).json({ message: "Authentication error" });
    });
  } else {
    res.status(401).json({ message: "Unauthorized" });
  }
}

/**
 * Requires a valid session only — does NOT check emailVerified.
 * Use for identity-bootstrap endpoints (e.g. /api/auth/user) so the app
 * shell can read the user's emailVerified state and route to VerifyEmail.
 */
export function isLoggedIn(req: Request, res: Response, next: NextFunction): void {
  if (getAuthenticatedUserId(req)) {
    next();
  } else {
    res.status(401).json({ message: "Unauthorized" });
  }
}

export function getSession(req: Request): { userId: string } | null {
  const userId = getAuthenticatedUserId(req);
  if (userId) return { userId };
  return null;
}

export function registerAuthRoutes(
  app: Express,
  resetEmail = { isConfigured: isEmailConfigured, send: sendEmail },
): void {
  const resetRequests = new Map<string, { count: number; expires: number }>();
  const resetLimit = (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    for (const [key, value] of resetRequests) if (value.expires <= now) resetRequests.delete(key);
    const key = req.ip || "unknown";
    const value = resetRequests.get(key) || { count: 0, expires: now + 15 * 60000 };
    value.count++;
    resetRequests.set(key, value);
    if (value.count > 20 || resetRequests.size > 10000) {
      res.setHeader("Retry-After", "900");
      return res.status(429).json({ message: "Too many attempts. Please try again in 15 minutes." });
    }
    next();
  };

  app.post("/api/auth/forgot-password", resetLimit, async (req, res) => {
    try {
      const email = req.body?.email;
      if (typeof email !== "string" || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
        return res.status(400).json({ message: "Enter a valid email address." });
      }
      if (!await resetEmail.isConfigured()) {
        return res.status(503).json({ message: "Password reset email is not available yet. Email delivery must be configured by the app administrator. You can still use Continue with Replit for a Replit account." });
      }
      const user = await authStorage.getUserByEmail(email);
      if (user?.email) {
        const token = await issuePasswordReset(user.id);
        if (token) {
          // Use a trusted origin, never a request-supplied Host header in production.
          const origin = process.env.NODE_ENV === "production"
            ? "https://redline-IQ.replit.app"
            : `https://${process.env.REPLIT_DEV_DOMAIN}`;
          // Fragment keeps the token out of HTTP access logs and referrer headers.
          const link = `${origin}/reset-password#token=${token}`;
          await resetEmail.send({
            to: user.email, subject: "Reset your RedlineIQ password",
            text: `To set a new RedlineIQ password, open this link:\n\n${link}\n\nThis link expires in one hour and works once. If you did not request it, ignore this email.`,
            requireDelivery: true,
          });
        }
      }
      res.json({ message: "If an account exists for this email, a password reset link has been sent. Check your inbox and spam folder." });
    } catch {
      // Do not log SMTP errors that might contain the reset email.
      res.status(503).json({ message: "We couldn't send a reset email. Please try again later or use Continue with Replit." });
    }
  });

  app.post("/api/auth/reset-password", resetLimit, async (req, res) => {
    try {
      const { token, password } = req.body || {};
      if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) {
        return res.status(400).json({ message: "This reset link is invalid or expired. Request a new link." });
      }
      if (typeof password !== "string" || password.length < 8 || Buffer.byteLength(password, "utf8") > 72) {
        return res.status(400).json({ message: "Use at least 8 characters and no more than 72 bytes for your password." });
      }
      if (!await consumePasswordReset(token, password)) {
        return res.status(400).json({ message: "This reset link is invalid or expired. Request a new link." });
      }
      res.clearCookie("connect.sid");
      res.json({ message: "Password updated. Sign in with your new password." });
    } catch {
      res.status(500).json({ message: "Couldn't reset your password. Please try again." });
    }
  });

  app.post("/api/auth/register", async (req: Request, res: Response) => {
    try {
      const { email, firstName, lastName, password } = req.body;
      
      if (!email || !firstName || !lastName || !password) {
        return res.status(400).json({ message: "All fields are required" });
      }

      if (password.length < 8) {
        return res.status(400).json({ message: "Password must be at least 8 characters" });
      }

      const existingUser = await authStorage.getUserByEmail(email);
      if (existingUser) {
        return res.status(400).json({ message: "An account with this email already exists" });
      }

      const user = await authStorage.createUser({ email, firstName, lastName, password });
      
      (req.session as any).userId = user.id;
      
      // Send verification email; fall back to console in dev if SMTP not configured
      try {
        await sendVerificationEmail(user.email, user.verificationCode!);
      } catch (emailErr) {
        console.error("[Email] Failed to send verification email:", emailErr);
        return res.status(500).json({ message: "Account created but we couldn't send your verification email. Please try again from the verification page." });
      }

      const isDev = process.env.NODE_ENV !== "production";
      res.status(201).json({ 
        id: user.id, 
        email: user.email, 
        firstName: user.firstName, 
        lastName: user.lastName,
        emailVerified: false,
        ...(isDev && { devCode: user.verificationCode }),
      });
    } catch (error) {
      console.error("Registration error:", error);
      res.status(500).json({ message: "Failed to create account" });
    }
  });

  app.post("/api/auth/verify-email", async (req: Request, res: Response) => {
    try {
      const userId = (req.session as any)?.userId;
      if (!userId) {
        return res.status(401).json({ message: "Please register or log in first" });
      }

      const { code } = req.body;
      if (!code) {
        return res.status(400).json({ message: "Verification code is required" });
      }

      const success = await authStorage.verifyEmailCode(userId, code);
      if (!success) {
        return res.status(400).json({ message: "Invalid or expired verification code" });
      }

      res.json({ message: "Email verified successfully" });
    } catch (error) {
      console.error("Verification error:", error);
      res.status(500).json({ message: "Verification failed" });
    }
  });

  app.post("/api/auth/resend-code", async (req: Request, res: Response) => {
    try {
      const userId = (req.session as any)?.userId;
      if (!userId) {
        return res.status(401).json({ message: "Please register or log in first" });
      }

      const user = await authStorage.getUser(userId);
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }

      if (user.emailVerified) {
        return res.status(400).json({ message: "Email is already verified" });
      }

      const code = await authStorage.resendVerificationCode(userId);

      try {
        await sendVerificationEmail(user.email, code);
      } catch (emailErr) {
        console.error("[Email] Failed to resend verification email:", emailErr);
        return res.status(500).json({ message: "We couldn't send your verification email. Please try again." });
      }

      const isDev = process.env.NODE_ENV !== "production";
      res.json({ 
        message: "Verification code sent",
        ...(isDev && { devCode: code }),
      });
    } catch (error) {
      console.error("Resend code error:", error);
      res.status(500).json({ message: "Failed to resend code" });
    }
  });

  app.post("/api/auth/login", async (req: Request, res: Response) => {
    try {
      const { email, password, rememberMe } = req.body;
      
      if (!email || !password) {
        return res.status(400).json({ message: "Email and password are required" });
      }

      const user = await authStorage.getUserByEmail(email);
      if (!user) {
        return res.status(401).json({ message: "Invalid email or password" });
      }

      const isValid = await authStorage.verifyPassword(user, password);
      if (!isValid) {
        return res.status(401).json({ message: "Invalid email or password" });
      }

      (req.session as any).userId = user.id;

      // Extend session to 30 days when "Remember me" is checked; default stays 7 days
      if (rememberMe === true) {
        req.session.cookie.maxAge = 30 * 24 * 60 * 60 * 1000;
      }

      if (!user.emailVerified) {
        const code = await authStorage.resendVerificationCode(user.id);

        try {
          await sendVerificationEmail(user.email, code);
        } catch (emailErr) {
          console.error("[Email] Failed to send login verification email:", emailErr);
          // Don't block login — the user can request a resend from the verify page
        }

        const isDev = process.env.NODE_ENV !== "production";
        return res.json({ 
          id: user.id, 
          email: user.email, 
          firstName: user.firstName, 
          lastName: user.lastName,
          emailVerified: false,
          ...(isDev && { devCode: code }),
        });
      }

      res.json({ 
        id: user.id, 
        email: user.email, 
        firstName: user.firstName, 
        lastName: user.lastName,
        emailVerified: true,
      });
    } catch (error) {
      console.error("Login error:", error);
      res.status(500).json({ message: "Login failed" });
    }
  });

  app.post("/api/auth/logout", (req: Request, res: Response) => {
    req.session.destroy((err) => {
      if (err) {
        return res.status(500).json({ message: "Logout failed" });
      }
      res.clearCookie("connect.sid");
      res.json({ message: "Logged out successfully" });
    });
  });

  app.get("/api/auth/user", isLoggedIn, async (req: Request, res: Response) => {
    try {
      const userId = getAuthenticatedUserId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });
      const user = await authStorage.getUser(userId);
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }
      res.json({
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        profileImageUrl: user.profileImageUrl,
        emailVerified: user.emailVerified,
      });
    } catch (error) {
      console.error("Error fetching user:", error);
      res.status(500).json({ message: "Failed to fetch user" });
    }
  });

  app.delete("/api/auth/account", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = getAuthenticatedUserId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });
      
      await storage.deleteAllUserData(userId);
      await authStorage.deleteUser(userId);
      
      req.session.destroy((err) => {
        if (err) {
          console.error("Error destroying session after account deletion:", err);
        }
        res.clearCookie("connect.sid");
        res.json({ message: "Account deleted successfully" });
      });
    } catch (error) {
      console.error("Error deleting account:", error);
      res.status(500).json({ message: "Failed to delete account" });
    }
  });
}
