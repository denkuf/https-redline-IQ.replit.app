import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

const SMTP_PORTS = new Set([25, 465, 587, 2525]);
export const SMTP_DNS_TIMEOUT_MS = 5000;

const blockedIPv4 = new BlockList();
for (const subnet of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  blockedIPv4.addSubnet(subnet[0], subnet[1], "ipv4");
}

const globalIPv6 = new BlockList();
globalIPv6.addSubnet("2000::", 3, "ipv6");
const blockedIPv6 = new BlockList();
for (const subnet of [
  ["2001::", 23], // IETF special-purpose assignments, including benchmarking and ORCHID
  ["2001:db8::", 32], // documentation range outside 2001::/23
  ["2002::", 16], // 6to4 tunneling
  ["3fff::", 20], // documentation range
] as const) {
  blockedIPv6.addSubnet(subnet[0], subnet[1], "ipv6");
}

export class SmtpDestinationError extends Error {
  constructor() {
    super("SMTP must use a supported port and a hostname resolving only to public IP addresses.");
    this.name = "SmtpDestinationError";
  }
}

export class SmtpDnsTimeoutError extends Error {
  constructor() {
    super("SMTP hostname lookup timed out. Check the host or retry.");
    this.name = "SmtpDnsTimeoutError";
  }
}

export function isPublicSmtpAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blockedIPv4.check(address, "ipv4");
  if (family === 6) {
    return globalIPv6.check(address, "ipv6") && !blockedIPv6.check(address, "ipv6");
  }
  return false;
}

function normalizeHostname(host: string): string | null {
  const candidate = host.trim().replace(/\.$/, "").toLowerCase();
  if (!candidate || candidate.length > 253 || isIP(candidate)) return candidate || null;
  // Accept DNS names only; reject URL syntax, whitespace, empty labels, and numeric
  // shorthand that some networking libraries interpret as an IPv4 address.
  if (/^[\d.]+$/.test(candidate)) return null;
  const labels = candidate.split(".");
  if (labels.length < 2 || ["localhost", "local", "internal", "test", "invalid", "example"].includes(labels.at(-1)!)) return null;
  if (labels.some(label => label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))) return null;
  return candidate;
}

type ResolvedAddress = { address: string; family: number };
export type SmtpLookup = (hostname: string, options: { all: true; verbatim: true }) => Promise<ResolvedAddress[]>;

/**
 * Policy: SMTP may connect only to globally routable IPv4/IPv6 addresses and
 * standard SMTP ports. All DNS answers must be public. The chosen address is
 * returned for the caller to pin the socket to, preventing DNS rebinding between
 * validation and connection. Private SMTP relays are intentionally unsupported.
 */
export async function resolvePublicSmtpDestination(
  host: string,
  port: number,
  lookup: SmtpLookup = dnsLookup,
  timeoutMs = SMTP_DNS_TIMEOUT_MS,
): Promise<{ connectHost: string; servername?: string }> {
  if (!SMTP_PORTS.has(port)) throw new SmtpDestinationError();

  const normalizedHost = normalizeHostname(host);
  if (!normalizedHost) throw new SmtpDestinationError();

  const family = isIP(normalizedHost);
  if (family) {
    if (!isPublicSmtpAddress(normalizedHost)) throw new SmtpDestinationError();
    return { connectHost: normalizedHost };
  }

  let addresses: ResolvedAddress[];
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    addresses = await Promise.race([
      lookup(normalizedHost, { all: true, verbatim: true }),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new SmtpDnsTimeoutError()), timeoutMs);
      }),
    ]);
  } catch (error) {
    if (error instanceof SmtpDnsTimeoutError) throw error;
    throw new SmtpDestinationError();
  } finally {
    if (timeout) clearTimeout(timeout);
  }
  if (!addresses.length || addresses.some(({ address }) => !isPublicSmtpAddress(address))) {
    throw new SmtpDestinationError();
  }

  // Pin the TCP socket to a validated IP. Keep the original DNS name for TLS
  // certificate verification and SNI; never let Nodemailer resolve it again.
  return { connectHost: addresses[0].address, servername: normalizedHost };
}

export function isValidSmtpHostname(host: string): boolean {
  const normalized = normalizeHostname(host);
  return !!normalized && (!isIP(normalized) || isPublicSmtpAddress(normalized));
}

export function isSupportedSmtpPort(port: number): boolean {
  return SMTP_PORTS.has(port);
}
