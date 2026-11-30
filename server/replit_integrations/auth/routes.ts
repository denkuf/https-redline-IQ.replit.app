import type { Express, Request, Response, NextFunction } from "express";
import { authStorage } from "./storage";
import { storage } from "../../storage";
import { sendVerificationEmail } from "../../email";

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

export function registerAuthRoutes(app: Express): void {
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
