import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type ProviderGuide = {
  id: string;
  label: string;
  host?: string;
  port?: string;
  username: string;
  password: string;
  sender: string;
  note: string;
  docs?: string;
  docsLabel?: string;
};

const providerGuides: ProviderGuide[] = [
  {
    id: "gmail",
    label: "Gmail account",
    host: "smtp.gmail.com",
    port: "587",
    username: "Your full Gmail address",
    password: "An app password, only when allowed for the account",
    sender: "The Gmail address or an authorized alias",
    note: "Google recommends Sign in with Google. This form does not support OAuth, and Google may reject password-based access. Do not use your normal Google password.",
    docs: "https://knowledge.workspace.google.com/admin/gmail/send-email-from-a-printer-scanner-or-app",
    docsLabel: "Google SMTP and app-password setup",
  },
  {
    id: "google-workspace",
    label: "Google Workspace relay",
    host: "smtp-relay.gmail.com",
    port: "587",
    username: "Depends on the Workspace relay rule",
    password: "Depends on the Workspace relay rule",
    sender: "An address allowed by your Workspace policy",
    note: "A Workspace administrator must configure the SMTP relay. Depending on that policy, it may require SMTP authentication or a trusted public IP address.",
    docs: "https://knowledge.workspace.google.com/admin/gmail/send-email-from-a-printer-scanner-or-app",
    docsLabel: "Google Workspace relay setup",
  },
  {
    id: "microsoft-365",
    label: "Microsoft 365",
    host: "smtp.office365.com",
    port: "587",
    username: "The licensed Microsoft 365 mailbox",
    password: "Only if password-based SMTP AUTH is permitted",
    sender: "The mailbox, or an address it can send as",
    note: "SMTP AUTH must be enabled for the mailbox. Microsoft is retiring Basic Auth for SMTP; this form supports username and password, not OAuth. It will not work when your tenant requires OAuth.",
    docs: "https://learn.microsoft.com/en-us/exchange/mail-flow-best-practices/how-to-set-up-a-multifunction-device-or-application-to-send-email-using-microsoft-365-or-office-365",
    docsLabel: "Microsoft 365 SMTP setup and limitations",
  },
  {
    id: "resend",
    label: "Resend",
    host: "smtp.resend.com",
    port: "587",
    username: "resend",
    password: "A Resend API key",
    sender: "An address on a verified sending domain",
    note: "Create an API key for SMTP and verify the sending domain first. Paste the key into the password field; it is stored encrypted.",
    docs: "https://resend.com/docs/send-with-smtp",
    docsLabel: "Resend SMTP documentation",
  },
  {
    id: "sendgrid",
    label: "SendGrid",
    host: "smtp.sendgrid.net",
    port: "587",
    username: "apikey",
    password: "A SendGrid API key with Mail permissions",
    sender: "An authenticated sender identity",
    note: "Use the literal username apikey and put the API key in the password field. Authenticate the sender address or domain in SendGrid first.",
    docs: "https://www.twilio.com/docs/sendgrid/for-developers/sending-email/integrating-with-the-smtp-api",
    docsLabel: "SendGrid SMTP API setup",
  },
  {
    id: "other",
    label: "Another SMTP provider",
    username: "Use the username specified by your provider",
    password: "Use the provider's SMTP password or API key",
    sender: "Use a verified or provider-authorized address",
    note: "Copy the exact host and port from your provider's SMTP documentation. Prefer port 587 for STARTTLS or 465 for implicit TLS when your provider supports them. This app accepts ports 25, 465, 587, and 2525.",
  },
];

type Props = {
  onApply: (host: string, port: string) => void;
  disabled?: boolean;
};

export function SmtpProviderGuide({ onApply, disabled = false }: Props) {
  const [providerId, setProviderId] = useState("");
  const provider = providerGuides.find((item) => item.id === providerId);

  return (
    <section
      aria-labelledby="smtp-provider-guide-title"
      className="space-y-3 rounded-lg border bg-muted/20 p-4"
      data-testid="smtp-provider-guide"
    >
      <div className="space-y-1">
        <h3 id="smtp-provider-guide-title" className="text-sm font-semibold">Provider setup guide</h3>
        <p className="text-xs text-muted-foreground">
          See common host, port, and credential formats. Applying a preset changes only the host and port.
        </p>
      </div>

      <Select value={providerId} onValueChange={setProviderId} disabled={disabled}>
        <SelectTrigger data-testid="select-smtp-provider" aria-label="Choose an SMTP provider">
          <SelectValue placeholder="Choose a provider" />
        </SelectTrigger>
        <SelectContent>
          {providerGuides.map((item) => (
            <SelectItem
              key={item.id}
              value={item.id}
              data-testid={`option-smtp-provider-${item.id}`}
            >
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {provider && (
        <div className="space-y-3 text-sm" aria-live="polite">
          <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[8rem_1fr]">
            {provider.host && <><dt className="text-muted-foreground">SMTP host</dt><dd className="font-mono break-all">{provider.host}</dd></>}
            {provider.port && <><dt className="text-muted-foreground">Port</dt><dd>{provider.port} (STARTTLS)</dd></>}
            <dt className="text-muted-foreground">Username</dt><dd>{provider.username}</dd>
            <dt className="text-muted-foreground">Password</dt><dd>{provider.password}</dd>
            <dt className="text-muted-foreground">From address</dt><dd>{provider.sender}</dd>
          </dl>
          <p className="text-xs text-muted-foreground">{provider.note}</p>
          {provider.docs && (
            <a
              className="inline-block text-sm text-primary underline underline-offset-4"
              href={provider.docs}
              target="_blank"
              rel="noopener noreferrer"
            >
              {provider.docsLabel}
            </a>
          )}
          {provider.host && provider.port && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => onApply(provider.host!, provider.port!)}
              data-testid="button-apply-smtp-provider"
            >
              Use host and port
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
