# Redline IQ - Contract Analysis Application

### Overview
Redline IQ is a contract analysis web application designed to empower individuals with AI-powered tools to understand, manage, and mitigate risks associated with legal contracts. It acts as a "digital lawyer in your pocket," providing plain-English summaries, risk detection, key term extraction, negotiation guidance, contract monitoring, and emergency legal triage. The project aims to make legal understanding accessible to ordinary people, helping them navigate contracts with confidence.

### Pilot Access and Pricing
- The RedlineIQ pilot is free, with no account-level usage quotas or paid tiers.
- File uploads have an app-wide 20 MB per-file and 50 MB per-request safety limit; this is not a pilot usage quota and must be shown beside upload controls. Per server process, two upload workflows may be admitted at once and four may queue; overload receives a retryable response instead of unbounded request buffering.

### User Preferences
- Emojis are NOT used anywhere in the UI (lucide-react icons only)
- All risk flags must be grounded with exact clause quotes (minimum 10 characters)
- Confidence scores are validated (0.0 - 1.0)
- Risk flags without proper quotes are filtered out server-side
- This is informational, NOT legal advice (disclaimer required and visible on mobile)
- Risk score guidelines: 0-25 Safe, 26-50 Caution, 51-75 High Risk, 76-100 Do Not Sign
- Industry playbooks provide mode-specific red flags and "commonly seen vs unusual" guidance
- Legal disclaimer visible: Desktop sidebar footer + Mobile compact strip above bottom nav
- UI polished with gradient accents, rounded elements, backdrop-blur effects, smooth scrolling, and custom scrollbar styling

### System Architecture

**Frontend (React + TypeScript)**
-   **Framework**: Vite + React with TypeScript
-   **Routing**: Wouter
-   **State Management**: TanStack Query v5
-   **UI Components**: Shadcn/UI with Radix primitives
-   **Styling**: Tailwind CSS with custom design tokens (Primary: Blue #199 89% 48%; Dark mode supported)
-   **UI/UX Decisions**:
    -   Ultra-modern mobile-first design with a focus on clarity and ease of use.
    -   Responsive layout: Sidebar on desktop (768px+), bottom tab bar on mobile for navigation (Home, Scan, Chat, History, More).
    -   Visual risk heatmap using color-coded sections (Safe/Caution/Danger).
    -   Custom RedlineIQ branded authentication pages (Login, Register) with secure bcryptjs password hashing (12 salt rounds). Users auto-verify on registration (no email service required). Password show/hide toggles on both pages.
    -   User data isolation ensuring users only access their own data.

**Backend (Express + TypeScript)**
-   **Framework**: Express.js
-   **Database**: PostgreSQL with Drizzle ORM
-   **Authentication**: Custom email/password authentication system with branded pages and secure session management using `express-session` and `connect-pg-simple`. Protected routes enforce authentication.
-   **Core Features**:
    -   **Contract Upload & Analysis**: Supports PDF, DOCX, DOC, and image files (camera capture), with text paste option. Features industry mode selection, jurisdiction selector (country + US state), situation profile (role/leverage/top concern), and optional risk preferences for personalized analysis.
    -   **Verdict Engine**: Provides a 0-100 risk score, verdict labels (Safe, Caution, High Risk, Do Not Sign), top 3 risks, and negotiation priorities.
    -   **AI Analysis**: Delivers plain-English summaries, risk flags with exact clause quotes, industry-specific red flags, "commonly seen" vs "unusual" clause tagging, key term extraction, and confidence scores. Long-contract analysis bounds concurrent provider calls, cancels pending parts after a required failure, deduplicates overlap findings by source identity, and includes merged findings from throughout the contract in score review. Missing-protection candidates from parts are checked across the complete source before being reported as absent.
    -   **Negotiation Guidance**: Offers explanations of clauses, reasons for risk, suggested changes (plain and formal), and negotiation scripts.
    -   **Red Flag Shield (Quick Scan)**: Instant analysis of pasted text for red flags.
    -   **Legal Guardian Dashboard**: Centralized dashboard with a circular score indicator, quick action grid, and visual urgency badges.
    -   **Signed Contracts Monitoring**: Tracks signed contracts, deadlines, and obligations.
    -   **Negotiation Coach**: Provides strategic responses in different tones for negotiation scenarios.
    -   **Emergency Mode**: Legal triage providing relevant contracts, clauses, and next steps for user-described problems.
    -   **Contract Obligations**: Tracks payments, renewals, and termination windows with reminders.
    -   **Company Intelligence**: Anonymized counterparty data and risk patterns.
    -   **Life Command Center**: Comprehensive dashboard with guardian alerts, legal score, quick stats, recent scans, active obligations, and quick action grid.
    -   **Screenshot Intelligence (Universal Clarity Engine)**: AI analysis of text, files, or photos for meaning, importance, next steps, deadlines, consequences, and hidden catches with risk-level coloring.
    -   **Ask-Anytime Advocate Chat**: Memory-enabled AI chat leveraging user contracts, obligations, and preferences for contextual guidance.
    -   **Recurring Obligation Tracker**: Manages subscriptions, insurance, memberships, and other life commitments with due dates and auto-renew/exit window warnings.
    -   **Personal Guardian Mode**: Background monitoring categorizing obligations as Urgent, Due Soon, or Safe.
    -   **Legal & Life Memory Engine**: Auto-saves user preferences and context from advocate chat.
    -   **Missing Clause Detection**: AI proactively identifies critical protections absent from the contract (e.g. no limitation of liability, no IP ownership clause). Industry-aware checklists (7 modes). Each missing clause shown with severity badge, plain-English explanation of the risk, and ready-to-paste sample language. Displayed in the Risks tab below risk flags. Missing clauses factored into risk score (+5-8 pts per High, +2-3 pts per Medium). Merged and deduplicated across chunked analysis.
    -   **Clause-by-Clause Annotated Reader**: The Doc tab shows the contract broken into named, labeled clause sections. Each clause card shows: clause name, original text, plain-English translation, risk badge (Safe/Caution/High Risk/Flagged), and Standard/Unusual pill. Clauses with existing risk flags display them inline as links to the Risks tab. Progress tracker ("X of Y clauses reviewed") tracks how far the user has read. All collapsed by default with expand/collapse controls. Raw contract text preserved in a collapsible section below with "select to explain" feature. Clause annotations are generated lazily on first Doc tab visit and cached to the analysis JSON for instant subsequent loads. POST /api/contracts/:id/clauses handles generation and caching.
    -   **Bonus Features**: "Explain Like I'm 12," "What If? Simulator," "Contract Expiry Radar," "Is This Normal?," "Share-Safe Summary," and "Trust Seal."
    -   **Notification System**: In-app notifications for contract deadlines and obligation reminders. Bell icon with unread count in header. Generate reminders from upcoming deadlines.
    -   **Contract Comparison**: Side-by-side diff view comparing contract versions. Upload revised versions and see risk score changes, added/removed clauses.
     -   **Contract Names and Versions**: Names can be entered on upload/paste, inferred from a document heading or useful filename, and corrected from the review header. Renaming updates the owner’s full version family. Revised versions receive unique sequential labels, remain linked through their parent records, and show version labels in history, comparison, review, and export filenames.
    -   **Shareable Summary Links**: Generate public share links for contract summaries. Public view at /shared/:token accessible without authentication. Links expire after 7 days.
     -   **Onboarding Tutorial**: The public first-run welcome uses `redlineiq_onboarded` and remembers Skip or completion. It migrates the earlier `redlineiq_onboarding_complete` key without removing it; the separate signed-in five-step tutorial still uses that key.
    -   **Favorites/Pinned Contracts**: Star/pin contracts on History page. Favorites tab to filter pinned contracts.
    -   **Weekly Legal Health Digest**: Legal score, urgent alerts, upcoming deadlines, auto-renew warnings, and contract stats.
    -   **Template Library**: 6 pre-loaded contract templates (NDA, Freelance, Lease, Employment, SaaS, Vendor) with annotations, risk-level coloring, and common red flags.
    -   **Re-Analysis After Edits**: Upload revised contract version from contract detail page. Creates new version and navigates to comparison view.
    -   **Account Deletion**: Full atomic transaction for user data removal upon account deletion.
    -   **Smart Redline Generator**: "Redlines" button on the contract analysis page triggers AI generation of tracked-change edits — red strikethrough (deleted text) and green underline (replacement text), identical to lawyer track-changes markup. The model receives only the cited source clauses for actionable risks, so unrelated pages in long contracts do not consume the redline prompt budget. Large evidence sets are processed in bounded batches without an eight-batch ceiling. Oversized individual clauses are reviewed in overlapping windows before choosing a grounded passage; no source tail is silently discarded. Nothing is saved unless every batch returns one valid edit per risk; each edit must overlap that risk's cited clause in the full contract. Each edit is numbered with a reason annotation. Full-screen sheet viewer with edit summary sidebar, prev/next navigation, and "Copy Redlined Text" button (outputs `[DELETED]`/`[ADDED]` markers for accepted edits). Results cached per contract in `analysis.redlines`. Schema: `Redline` type with `id`, `originalText`, `replacementText`, `reason`, `riskFlagTitle`. Endpoint: `POST /api/contracts/:id/redlines`.

    -   **Redline .docx Export**: "Download .docx" keeps the tracked-changes review copy; "Download decision copy" creates a clean draft from server-saved Accept/Reject choices. Decision copies require every edit to be decided, apply accepted edits, and leave rejected source wording unchanged. Both exports are bound to the displayed generation and rebuilt from extracted text, so original fonts, tables, page layout, signatures, and scanned images are not preserved. Decision copies refuse unresolved placeholders, ambiguous source locations, and overlapping accepted edits. Endpoint: `POST /api/contracts/:id/export/redlines` or `/api/contracts/:id/export/redlines/final-copy`. Functions: `generateRedlineDocx` and `generateFinalRedlineDocx` in `server/export.ts`.

### External Dependencies
-   **AI**: OpenAI GPT-5.2 via Replit AI Integrations
-   **Database**: PostgreSQL
-   **ORM**: Drizzle ORM
-   **Session Store**: `connect-pg-simple` for PostgreSQL session storage
-   **Password Hashing**: `bcryptjs`
-   **File Parsing**: `pdf-parse`, `mammoth` (for DOCX), OpenAI Vision (for images)
-   **UI Icons**: `lucide-react`
-   **DOCX Generation**: `jszip` (raw OOXML track-changes export)