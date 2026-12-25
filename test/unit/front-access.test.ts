import { describe, expect, it } from "vitest";
import { frontSettings } from "../../src/workspace/front-pages.ts";
import { askForm, readAsk, signInDoorway, thanksPage } from "../../src/workspace/access-pages.ts";
import { deviceName, keptSection, keepRuleSection } from "../../src/workspace/kept.ts";
import { loginPage } from "../../src/workspace/pages.ts";
import { welcome } from "../../src/workspace/owner-companies.ts";
import { inviteMail, mailto } from "../../src/workspace/mailto.ts";

/** The words and small rules of asking for access, the owner's mail and staying signed in. */
const form = (o: Partial<Record<string, string | string[]>> = {}) =>
  new Map((Object.entries({ company: "Visitor Traders", name: "Vera", email: "vera@visitor.test", message: "Hello", ...o }) as Array<[string, string | string[]]>).map(([k, v]) => [k, Array.isArray(v) ? v : [v]]));
const ok = (o: Partial<Record<string, string | string[]>> = {}) => {
  const r = readAsk(form(o));
  if (!r.ok) throw new Error(r.problem);
  return r.value;
};

describe("the form that asks for access", () => {
  it("is plain, asks for five things, says what happens to them and has no script or game", () => {
    const page = String(askForm("tok"));
    for (const name of ["company", "name", "email", "department", "message", "website"]) expect(page, name).toContain(`name="${name}"`);
    expect(page).toContain('maxlength="1000"');
    expect(page).toContain("90 days");
    expect(page).toContain("No account is made");
    expect(page).toContain('value="tok"');
    expect(page).not.toMatch(/<script|style=|https?:\/\//);
    expect(page.match(/type="checkbox"/g)!.length).toBe(13);
    expect(String(thanksPage())).toContain("received");
  });

  it("keeps a stranger's markup as text when the form comes back", () => {
    const page = String(askForm("t", { company: `"><script>x</script>`, name: "<b>n</b>", email: "e", departments: [], message: "</textarea><script>y</script>" }, "Check the address."));
    expect(page).not.toContain("<script>");
    expect(page).not.toContain("<b>n</b>");
    expect(page).toContain("&lt;/textarea&gt;");
  });

  it("cleans and limits what was typed", () => {
    expect(ok({ company: " A\u202eB\u200b\n C " }).company).toBe("AB C");
    expect(ok({ message: "a\u0000\r\nb\u0007" }).message).toBe("a\nb");
    expect(ok({ message: "call 98123 45678 about a/c 123456789012" }).message).not.toMatch(/98123|123456789012/);
    expect(ok({ department: ["sales", "nope", "sales", "outcome"] }).departments).toEqual(["sales"]);
    for (const bad of [{ company: "" }, { name: "  " }, { email: "x" }, { message: "x".repeat(1001) }, { company: "x".repeat(101) }]) {
      expect(readAsk(form(bad)).ok, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("under the sign-in form", () => {
  it("offers to ask for access and, only when set, the owner's quiet door", () => {
    const none = String(signInDoorway(frontSettings({ productName: "Acme Works" })));
    expect(none).toContain('No link yet? <a href="/ask-for-access">Ask for access</a>');
    expect(none).toContain("What is Acme Works?");
    expect(none).not.toContain("I run this site");
    expect(String(signInDoorway(frontSettings({ ownerDoor: "https://owner.example/" })))).toContain('<a class="owner" href="https://owner.example/">I run this site</a>');
  });

  it("offers to stay signed in, off by default, on the password and the passkey form, not for a shared computer", () => {
    for (const passkeys of [false, true]) {
      const page = String(loginPage("t", undefined, passkeys));
      const boxes = page.match(/<input type="checkbox" name="keep" value="yes">/g) ?? [];
      expect(boxes.length).toBe(passkeys ? 2 : 1);
      expect(page).toContain("This is my own device: keep me signed in");
      expect(page).toContain("Not on a shared computer");
      expect(page).not.toMatch(/name="keep"[^>]*checked/);
    }
  });
});

describe("devices that stay signed in", () => {
  it("names a device from what the browser says, never with its own words", () => {
    expect(deviceName("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/130 Safari/537.36 Edg/130")).toBe("Edge on Windows");
    expect(deviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Safari/604.1")).toBe("Safari on iPhone");
    expect(deviceName("Mozilla/5.0 (Linux; Android 15) Chrome/130 Mobile Safari/537.36")).toBe("Chrome on Android");
    expect(deviceName("Mozilla/5.0 (X11; Linux x86_64) Gecko/20100101 Firefox/131.0")).toBe("Firefox on Linux");
    expect(deviceName("<script>alert(1)</script>")).toBe("A browser");
    expect(deviceName(undefined)).toBe("A browser");
  });

  it("lists them with a way to end each, and says when the company does not allow it", () => {
    const d = { id: "00000000-0000-4000-8000-000000000001", device: "<i>x</i>", since: "a", lastUsed: "b", until: "c", current: true };
    const page = String(keptSection("tok", { allowed: true, devices: [d] }));
    expect(page).toContain(`action="/account/kept/${d.id}/end"`);
    expect(page).toContain("this one");
    expect(page).not.toContain("<i>x</i>");
    expect(String(keptSection("tok", { allowed: true, devices: [] }))).toContain("No device");
    expect(String(keptSection("tok", { allowed: false, devices: [] }))).toContain("does not allow");
    expect(String(keepRuleSection("tok", true))).toContain('name="allow" value="no"');
    expect(String(keepRuleSection("tok", false))).toContain('name="allow" value="yes"');
  });
});

describe("the private link by the owner's own mail", () => {
  it("fills in recipient, subject and text, encoded so that nothing can add a header or a second recipient", () => {
    const href = mailto("a+b@x.test", "Hi & bye?", "line one\nline two #3 100%");
    expect(href).toBe("mailto:a%2Bb@x.test?subject=Hi%20%26%20bye%3F&body=line%20one%0D%0Aline%20two%20%233%20100%25");
    const sly = mailto("x@y.test?bcc=evil@z.test&body=no,other@z.test", "s\r\nBcc: e@z.test", "b");
    expect(sly.slice(0, sly.indexOf("?"))).not.toContain(",");
    expect(sly.match(/\?/g)!.length).toBe(1);
    expect(sly.match(/&/g)!.length).toBe(1);
    expect(sly).not.toContain("\r");
  });

  it("says who can use the link, and offers the mail beside the text to copy", () => {
    const link = "https://site.example/invite/abc";
    const mail = inviteMail("Meera", link);
    expect(mail.body).toContain(link);
    expect(mail.body).toMatch(/once, for 7 days/);
    const page = String(welcome("Meera", link, "meera@acme.test")).replaceAll("&#61;", "=");
    expect(page).toContain("Whoever has the link can use it, once, for 7 days.");
    expect(page).toContain('href="mailto:meera@acme.test?subject=');
    expect(page).toContain("Open in my mail");
    expect(page).toContain('<pre class="copy">');
    expect(page).toContain("No email is sent");
  });
});
