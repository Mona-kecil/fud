import { describe, expect, it } from "vitest";
import { scrubEvent, scrubText } from "../domain/scrub";

function parseError(input: string) {
  try {
    JSON.parse(input);
  } catch (error) {
    return error instanceof Error ? error.message : "";
  }
  return "";
}

describe("scrubText", () => {
  it("drops the email snippet a JSON.parse error prints", () => {
    // V8 quotes the first characters of the input.
    const message = parseError("Warung Tenang Sari <html>Pembayaran Rp 150.000 berhasil</html>");
    expect(message).toContain("Warung");
    expect(scrubText(message)).toBe("Unexpected token [text], [text]... is not valid JSON");
  });

  it("drops quoted text, including an unterminated snippet", () => {
    expect(scrubText(`Unexpected token 'x', "Kopi Kenangan 45000"... is not valid JSON`)).toBe(
      "Unexpected token [text], [text]... is not valid JSON",
    );
    expect(scrubText(`Bad input "Kopi Kenangan`)).toBe("Bad input [text]");
  });

  it("drops rupiah amounts in every written form", () => {
    for (const amount of ["Rp 4.218.500", "Rp4218500", "IDR 12000", "Rp. 75.000,00", "1,250,000"]) {
      const scrubbed = scrubText(`Invalid total ${amount} for order`);
      expect(scrubbed).not.toMatch(/\d{3}/);
    }
  });

  it("drops digit runs of four or more but keeps short positions", () => {
    expect(scrubText("Account 1234567890 at position 12 (line 1 column 13)")).toBe(
      "Account [number] at position 12 (line 1 column 13)",
    );
  });

  it("drops email addresses", () => {
    expect(scrubText("Sender ayu.putri@example.co.id rejected")).toBe("Sender [email] rejected");
  });

  it("drops URL query strings and fragments", () => {
    const scrubbed = scrubText(
      "GET https://gmail.googleapis.com/gmail/v1/users/me/messages?access_token=ya29.secret&q=bca failed",
    );
    expect(scrubbed).not.toContain("ya29");
    expect(scrubbed).not.toContain("q=bca");
    expect(scrubText("Return to /payee?name=WARUNG+SARI")).toBe("Return to /payee?[query]");
    expect(scrubText("Landed on /cb#access_token=abc.def")).toBe("Landed on /cb#[fragment]");
  });
});

describe("scrubEvent", () => {
  const leaky = () => ({
    message: "Parsing failed for ayu@example.com",
    transaction: "GET /payee?name=WARUNG+SARI",
    server_name: "worker-host",
    request: {
      url: "https://fud.example/home?today=2026-12-19",
      headers: { authorization: "Bearer secret", cookie: "wos-session=secret" },
      cookies: { "wos-session": "secret" },
      data: '{"counterparty":"Warung Sari"}',
    },
    breadcrumbs: [{ category: "ui.click", message: "button.pay > span: Rp 150.000 Warung Sari" }],
    extra: { body: "<html>Total Rp 150.000</html>" },
    modules: { jose: "6.2.13" },
    user: { id: "user_01", email: "ayu@example.com", ip_address: "10.0.0.1", username: "Ayu" },
    contexts: {
      runtime: { name: "workerd" },
      browser: { name: "Safari" },
      request_body: { text: "Rp 150.000" },
      trace: { trace_id: "abc" },
    },
    exception: {
      values: [
        {
          type: "SyntaxError",
          value: `Unexpected token '<', "<html>Rp 150.000"... is not valid JSON`,
          mechanism: { type: "generic", data: { body: "Rp 150.000" } },
          stacktrace: {
            frames: [
              {
                filename: "https://fud.example/_app/chunk.js?token=secret",
                vars: { amount: 150000 },
              },
            ],
          },
        },
      ],
    },
  });

  it("removes request data, breadcrumbs and extra", () => {
    const event = scrubEvent(leaky(), "abc123");
    expect(event.request).toBeUndefined();
    expect(event.breadcrumbs).toBeUndefined();
    expect(event.extra).toBeUndefined();
    expect(event.modules).toBeUndefined();
    expect(event.server_name).toBeUndefined();
  });

  it("keeps only the pseudonymous id on the user", () => {
    expect(scrubEvent(leaky(), "abc123").user).toEqual({ id: "abc123" });
    expect(scrubEvent(leaky()).user).toBeUndefined();
  });

  it("keeps runtime contexts and drops the rest", () => {
    expect(Object.keys(scrubEvent(leaky(), "abc123").contexts ?? {})).toEqual([
      "runtime",
      "browser",
    ]);
  });

  it("redacts every text field", () => {
    const event = scrubEvent(leaky(), "abc123");
    expect(event.message).toBe("Parsing failed for [email]");
    expect(event.transaction).toBe("GET /payee?[query]");
    const [exception] = event.exception?.values ?? [];
    expect(exception?.value).toBe("Unexpected token [text], [text]... is not valid JSON");
    expect(exception?.mechanism?.data).toBeUndefined();
    expect(exception?.stacktrace?.frames?.[0]).toEqual({
      filename: "https://fud.example/_app/chunk.js?[query]",
    });
    expect(JSON.stringify(event)).not.toMatch(/Warung|150|secret|ayu@/i);
  });
});
