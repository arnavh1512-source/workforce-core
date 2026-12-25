/**
 * The only script on either site, served from /static/passkey.js and allowed by
 * `script-src 'self'` on the pages that use it. It turns the server's options into
 * the browser's passkey call and puts the answer into the form. It keeps nothing.
 * Without it, or in a browser without passkeys, the buttons stay hidden.
 */
export const PASSKEY_SCRIPT_TAG = '<script src="/static/passkey.js" defer></script>';

export const PASSKEY_SCRIPT = `"use strict";
(() => {
  if (!window.PublicKeyCredential || !navigator.credentials) return;
  const bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const text = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
  const ids = (list) => (list || []).map((c) => ({ ...c, id: bytes(c.id) }));

  async function answer(kind, o) {
    if (kind === "create") {
      const c = await navigator.credentials.create({ publicKey: { ...o, challenge: bytes(o.challenge), user: { ...o.user, id: bytes(o.user.id) }, excludeCredentials: ids(o.excludeCredentials) } });
      const r = c.response;
      return { id: c.id, rawId: c.id, type: c.type, clientExtensionResults: {}, response: { clientDataJSON: text(r.clientDataJSON), attestationObject: text(r.attestationObject), transports: r.getTransports ? r.getTransports() : [] } };
    }
    const c = await navigator.credentials.get({ publicKey: { ...o, challenge: bytes(o.challenge), allowCredentials: ids(o.allowCredentials) } });
    const r = c.response;
    return { id: c.id, rawId: c.id, type: c.type, clientExtensionResults: {}, response: { clientDataJSON: text(r.clientDataJSON), authenticatorData: text(r.authenticatorData), signature: text(r.signature), userHandle: r.userHandle ? text(r.userHandle) : undefined } };
  }

  for (const box of document.querySelectorAll("[data-passkey]")) {
    const form = box.closest("form");
    const button = box.querySelector("button");
    const result = box.querySelector("input[type=hidden]");
    const problem = box.querySelector("[role=alert]");
    box.hidden = false;
    button.addEventListener("click", async () => {
      button.disabled = true;
      problem.textContent = "";
      try {
        result.value = "";
        const res = await fetch(box.dataset.options, { method: "POST", credentials: "same-origin", body: new URLSearchParams(new FormData(form)) });
        if (!res.ok) throw new Error("refused");
        const options = await res.json();
        result.value = JSON.stringify(await answer(box.dataset.passkey, options));
        form.submit();
      } catch (e) {
        button.disabled = false;
        problem.textContent = e && e.name === "InvalidStateError" ? "This device already has a passkey here." : "Nothing happened. Try again, or use another way.";
      }
    });
  }
})();
`;
