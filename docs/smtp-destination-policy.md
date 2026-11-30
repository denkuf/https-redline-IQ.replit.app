# SMTP destination policy

Administrator-configured SMTP supports public mail relays only. Private, loopback,
link-local, carrier-grade NAT, documentation, benchmarking, multicast, reserved,
and other non-global destinations are rejected. IPv6 must be globally routable;
special-use IPv6 ranges and 6to4 are blocked. A hostname is accepted only when
every IPv4 and IPv6 address returned by DNS is public.

The server re-resolves the hostname before each email, validates every answer,
and connects to one of those validated IP addresses directly. For a DNS name,
the original hostname remains the TLS server name for certificate verification.
This pins the connection and prevents a DNS change between validation and socket
creation from redirecting the SMTP connection.

Only ports 25, 465, 587, and 2525 are supported. Private SMTP relays and arbitrary
ports are intentionally unsupported; they must not be enabled implicitly through
an administrator-supplied host or port.

DNS resolution has a five-second limit. If a lookup does not finish in time,
saving settings and sending mail stop with a retryable error; no SMTP connection
is opened using an unresolved hostname.
