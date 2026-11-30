import test from "node:test";
import assert from "node:assert/strict";
import { isPublicSmtpAddress, isValidSmtpHostname, resolvePublicSmtpDestination, SMTP_DNS_TIMEOUT_MS, SmtpDnsTimeoutError } from "./smtpDestination";
import { createValidatedSmtpTransport } from "./email";

test("SMTP address policy rejects local, private, reserved, and special-use IPv4", () => {
  for (const address of [
    "0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "169.254.1.2",
    "172.20.1.2", "192.0.2.10", "192.168.1.2", "198.18.0.1",
    "198.51.100.1", "203.0.113.10", "224.0.0.1", "240.0.0.1",
  ]) assert.equal(isPublicSmtpAddress(address), false, address);
  assert.equal(isPublicSmtpAddress("8.8.8.8"), true);
});

test("SMTP address policy permits only globally routable IPv6 and rejects mapped/local ranges", () => {
  for (const address of [
    "::", "::1", "fc00::1", "fe80::1", "ff02::1", "::ffff:127.0.0.1",
    "2001:db8::1", "2001:2::1", "2002::1", "3fff::1",
  ]) assert.equal(isPublicSmtpAddress(address), false, address);
  assert.equal(isPublicSmtpAddress("2001:4860:4860::8888"), true);
});

test("SMTP resolution rejects mixed public/private DNS answers and never falls back to re-resolution", async () => {
  const privateAnswer = async () => [
    { address: "8.8.8.8", family: 4 },
    { address: "10.0.0.5", family: 4 },
  ];
  await assert.rejects(resolvePublicSmtpDestination("mail.example.com", 587, privateAnswer));
  const privateIPv6Answer = async () => [
    { address: "2001:4860:4860::8888", family: 6 },
    { address: "fd00::5", family: 6 },
  ];
  await assert.rejects(resolvePublicSmtpDestination("mail.example.com", 587, privateIPv6Answer));

  let resolutions = 0;
  const changingAnswer = async () => {
    resolutions++;
    return [{ address: resolutions === 1 ? "8.8.8.8" : "127.0.0.1", family: 4 }];
  };
  const pinned = await resolvePublicSmtpDestination("mail.example.com", 465, changingAnswer);
  assert.deepEqual(pinned, { connectHost: "8.8.8.8", servername: "mail.example.com" });
  assert.equal(resolutions, 1);
});

test("SMTP policy accepts common public-provider ports and rejects arbitrary ports and numeric shorthand", async () => {
  const publicLookup = async () => [{ address: "142.250.72.14", family: 4 }];
  for (const port of [25, 465, 587, 2525]) {
    assert.equal((await resolvePublicSmtpDestination("smtp.example.com", port, publicLookup)).connectHost, "142.250.72.14");
  }
  await assert.rejects(resolvePublicSmtpDestination("smtp.example.com", 8080, publicLookup));
  await assert.rejects(resolvePublicSmtpDestination("127.1", 587, publicLookup));
  assert.equal(isValidSmtpHostname("smtp.example.com"), true);
  assert.equal(isValidSmtpHostname("localhost"), false);
  assert.equal(isValidSmtpHostname("127.0.0.1"), false);
});

test("Nodemailer transport uses the validated IP and original TLS hostname on supported ports", async () => {
  const captured: any[] = [];
  let messageSent = false;
  const createTransport = ((options: any) => {
    captured.push(options);
    return { sendMail: async () => { messageSent = true; } };
  }) as any;
  const lookup = async () => [{ address: "8.8.8.8", family: 4 }];

  for (const port of [25, 465, 587, 2525]) {
    await createValidatedSmtpTransport(
      { host: "smtp.provider.example.com", port, user: "unit-test-user", pass: "unit-test-password" },
      { lookup, createTransport },
    );
  }

  assert.equal(captured.length, 4);
  for (const options of captured) {
    assert.equal(options.host, "8.8.8.8");
    assert.equal(options.tls.servername, "smtp.provider.example.com");
    assert.equal(options.secure, options.port === 465);
    assert.equal(options.requireTLS, options.port !== 465);
  }
  assert.equal(messageSent, false);
});

test("Nodemailer uses a public IP literal directly without performing DNS lookups", async () => {
  let captured: any;
  const transport = await createValidatedSmtpTransport(
    { host: "8.8.8.8", port: 587, user: "unit-test-user", pass: "unit-test-password" },
    {
      lookup: async () => { throw new Error("A literal IP must not trigger DNS"); },
      createTransport: ((options: any) => {
        captured = options;
        return { sendMail: async () => undefined };
      }) as any,
    },
  );

  assert.equal(captured.host, "8.8.8.8");
  assert.equal("tls" in captured, false);
  assert.equal(typeof transport.sendMail, "function");
});

test("SMTP DNS lookup times out with a safe error and does not await a stalled resolver", async () => {
  const resolver = () => new Promise<never>(() => {});
  const started = Date.now();

  await assert.rejects(
    resolvePublicSmtpDestination("smtp.provider.example.com", 587, resolver, 10),
    error => {
      assert.ok(error instanceof SmtpDnsTimeoutError);
      assert.match(error.message, /timed out/i);
      assert.doesNotMatch(error.message, /provider\.example|8\.8\.8\.8/i);
      return true;
    },
  );
  assert.ok(Date.now() - started < SMTP_DNS_TIMEOUT_MS);
});
