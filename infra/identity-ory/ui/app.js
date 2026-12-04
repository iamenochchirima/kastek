const config = await fetch("/config.json", { cache: "no-store" }).then(response => response.json());
const app = document.querySelector("#app");
const panel = document.querySelector(".panel");
const path = location.pathname;
const mode = path === "/registration" ? "registration"
  : path === "/recovery" ? "recovery"
    : path === "/settings" ? "settings"
      : path === "/verification" ? "verification"
        : path === "/signed-in" ? "signedIn" : "login";
const params = new URLSearchParams(location.search);
let returnTo = params.get("return_to") || config.defaultReturnUrl;
const isPasswordReset = params.get("reset") === "1";
let flow = null;
let submitValue = "password";

if (mode === "settings") panel.classList.add("wide");

const el = (tag, attributes = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (value === null || value === undefined || value === "") continue;
    if (key === "text") node.textContent = value;
    else if (key === "class") node.className = value;
    else node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
};

const title = () => mode === "registration" ? "Create account" : "Sign in";
const submitLabel = () => mode === "registration" ? "Create account" : "Sign in";
const busyLabel = () => mode === "registration" ? "Creating account…" : "Signing in…";

function labelFor(name, node) {
  if (node?.meta?.label?.text) return node.meta.label.text;
  if (name === "identifier") return "Email";
  if (name === "password") return "Password";
  if (name === "traits.email") return "Email";
  if (name === "traits.name") return "Name";
  if (name === "totp_code") return "Verification code";
  if (name === "code") return "Code";
  if (name === "lookup_secret") return "Recovery code";
  return name.replace(/^traits\./, "").replaceAll(".", " ");
}

function autocompleteFor(name) {
  if (name.includes("email") || name === "identifier") return "username";
  if (name === "password") return mode === "registration" || mode === "settings" ? "new-password" : "current-password";
  if (name === "traits.name") return "name";
  if (name === "code" || name === "totp_code") return "one-time-code";
  return "off";
}

function footer() {
  const link = el("a", { href: mode === "registration" ? `/login?return_to=${encodeURIComponent(returnTo)}` : `/registration?return_to=${encodeURIComponent(returnTo)}` });
  link.textContent = mode === "registration" ? "Sign in" : "Create account";
  return el("p", { class: "footer" }, mode === "registration" ? "Already have an account? " : "New here? ", link);
}

function message(text, error = false) {
  if (!text) return null;
  return el("p", { class: error ? "field-error" : "status", role: error ? "alert" : "status", text });
}

function appendMessage(parent, text, error = false) {
  if (!text) return;
  parent.append(message(text, error));
}

function renderCheckEmail(email) {
  app.replaceChildren(
    el("h1", { text: "Check your email" }),
    el("p", { class: "success" }, "We sent a verification code to ", el("strong", { text: email || "your email" }), "."),
    el("p", { class: "footer" }, el("a", { href: "/verification" }, "Verify email"), " · ", el("a", { href: "/login" }, "Back to sign in")),
  );
}

function renderExpired(text = "This link is no longer valid.", restart = "/recovery", restartLabel = "Start again") {
  app.replaceChildren(
    el("h1", { text: "Link expired" }),
    el("p", { class: "lede", text }),
    el("p", { class: "footer" }, el("a", { href: restart }, restartLabel)),
  );
}

function renderFailure(text = "The form could not be loaded.") {
  app.replaceChildren(
    el("h1", { text: "Something went wrong" }),
    el("p", { class: "lede", text }),
    el("p", { class: "footer" }, el("a", { href: location.pathname }, "Try again")),
  );
}

function firstError(body) {
  const messages = [
    ...(body?.ui?.messages ?? []),
    ...(body?.ui?.nodes ?? []).flatMap(node => node.messages ?? []),
    ...(body?.ui?.messages ?? []),
  ];
  return messages.find(entry => entry.type === "error")?.text;
}

async function post(action, payload) {
  const response = await fetch(action, {
    method: "POST",
    credentials: "include",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

async function startFlowResult(kind) {
  const response = await fetch(
    `${config.kratosPublicUrl}/self-service/${kind}/browser?return_to=${encodeURIComponent(returnTo)}`,
    { credentials: "include", headers: { Accept: "application/json" } },
  );
  return { ok: response.ok, status: response.status, body: await response.json().catch(() => ({})) };
}

async function startFlow(kind) {
  const result = await startFlowResult(kind);
  return result.ok ? result.body : null;
}

async function followUiFlowRedirect(redirectUrl) {
  try {
    const target = new URL(redirectUrl, location.origin);
    if (target.origin !== location.origin || target.pathname !== "/login") return false;
    const id = target.searchParams.get("flow");
    if (!id) return false;
    const next = await fetchFlow("login", id);
    if (!next) return false;
    history.replaceState(null, "", `${target.pathname}${target.search}`);
    renderFlow(next);
    return true;
  } catch {
    return false;
  }
}

async function followLoginChallenge(redirectUrl, destination) {
  try {
    const target = new URL(redirectUrl, config.kratosPublicUrl);
    const kratos = new URL(config.kratosPublicUrl);
    if (target.origin !== kratos.origin || !target.pathname.startsWith("/self-service/login/browser")) return false;
    target.searchParams.set("return_to", destination);
    const response = await fetch(target.toString(), { credentials: "include", headers: { Accept: "application/json" } });
    if (!response.ok) return false;
    const next = await response.json();
    returnTo = destination;
    history.replaceState(null, "", `/login?flow=${encodeURIComponent(next.id)}&return_to=${encodeURIComponent(destination)}`);
    renderFlow(next);
    return true;
  } catch {
    return false;
  }
}

async function fetchFlow(kind, id) {
  const response = await fetch(
    `${config.kratosPublicUrl}/self-service/${kind}/flows?id=${encodeURIComponent(id)}`,
    { credentials: "include", headers: { Accept: "application/json" } },
  );
  if (!response.ok) return null;
  return response.json();
}

function friendly(text) {
  if (!text) return text;
  if (text.includes("provided credentials are invalid")) return "Email or password is incorrect.";
  if (text.toLowerCase().includes("rate limit")) return "Too many attempts. Try again in a few minutes.";
  if (text.includes("Cross-Site-Request-Forgery") || text.includes("csrf")) return "This form expired. Reload and try again.";
  return text;
}

function nodesOf(flowValue) {
  return flowValue?.ui?.nodes ?? [];
}

function nodeByName(flowValue, name) {
  return nodesOf(flowValue).find(node => node.attributes?.name === name);
}

function csrfOf(flowValue) {
  return nodeByName(flowValue, "csrf_token")?.attributes?.value ?? "";
}

function makeForm(flowValue) {
  const form = el("form", { method: "post", action: flowValue.ui.action, novalidate: "" });
  form.append(el("input", { type: "hidden", name: "csrf_token", value: csrfOf(flowValue) }));
  return form;
}

function textField({ id, name, label, type = "text", value = "", autocomplete = "off", required = false, className }) {
  const field = el("div", { class: "field" });
  field.append(el("label", { for: id, text: label }));
  field.append(el("input", {
    id, name, type, value, autocomplete,
    required: required ? "required" : null,
    class: className,
  }));
  return field;
}

function wire(form, button, idle, busy, action) {
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = busy;
    try {
      await action();
    } finally {
      if (button.isConnected) {
        button.disabled = false;
        button.textContent = idle;
      }
    }
  });
}

function providerButtons(flowValue, field) {
  const providers = nodesOf(flowValue).filter(node =>
    node.attributes?.name === field && node.attributes?.type === "submit");
  return providers.map(node => {
    const provider = node.attributes.value;
    const label = provider === "google" ? "Continue with Google" : `Continue with ${provider}`;
    const button = el("button", { type: "button", class: "secondary provider", text: label });
    button.addEventListener("click", async () => {
      if (button.disabled) return;
      button.disabled = true;
      const payload = { method: "oidc", [field]: provider, csrf_token: csrfOf(flowValue) };
      const { status, body } = await post(flowValue.ui.action, payload);
      if (body.redirect_browser_to) { location.assign(body.redirect_browser_to); return; }
      if (status >= 200 && status < 300 && body.session) { location.assign(returnTo); return; }
      button.disabled = false;
      app.prepend(message(firstError(body) ?? "That provider is not available.", true));
    });
    return button;
  });
}

async function getPasskey(options) {
  if (!window.PublicKeyCredential || !navigator.credentials) {
    throw new Error("This browser does not support passkeys.");
  }
  const publicKey = { ...options.publicKey };
  publicKey.challenge = decodeBase64Url(publicKey.challenge);
  if (publicKey.allowCredentials) {
    publicKey.allowCredentials = publicKey.allowCredentials.map(credential => ({
      ...credential, id: decodeBase64Url(credential.id),
    }));
  }
  const credential = await navigator.credentials.get({ publicKey });
  return {
    id: credential.id,
    rawId: encodeBase64Url(credential.rawId),
    type: credential.type,
    response: {
      authenticatorData: encodeBase64Url(credential.response.authenticatorData),
      clientDataJSON: encodeBase64Url(credential.response.clientDataJSON),
      signature: encodeBase64Url(credential.response.signature),
      userHandle: credential.response.userHandle ? encodeBase64Url(credential.response.userHandle) : null,
    },
  };
}

function renderPasskeyLogin(flowValue, error) {
  const trigger = nodeByName(flowValue, "webauthn_login_trigger");
  const identifier = nodeByName(flowValue, "identifier")?.attributes?.value ?? "";
  app.replaceChildren(el("h1", { text: "Sign in" }));
  if (identifier) app.append(el("p", { class: "lede", text: identifier }));
  appendMessage(app, error, true);
  const button = el("button", { type: "button", text: "Continue with passkey" });
  button.addEventListener("click", async () => {
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = "Waiting for passkey…";
    try {
      const options = JSON.parse(trigger.attributes.value);
      const credential = await getPasskey(options);
      const { status, body } = await post(flowValue.ui.action, {
        method: "webauthn",
        identifier,
        webauthn_login: JSON.stringify(credential),
        csrf_token: csrfOf(flowValue),
      });
      if (status >= 200 && status < 300 && body.session) {
        location.assign(flowValue.return_to || returnTo);
        return;
      }
      const redirect = body.redirect_browser_to ?? body.error?.details?.redirect_browser_to;
      if (redirect) { location.assign(redirect); return; }
      renderPasskeyLogin(body.ui ? body : flowValue, firstError(body) ?? "The passkey was not accepted.");
    } catch (passkeyError) {
      renderPasskeyLogin(flowValue, passkeyError?.name === "NotAllowedError"
        ? "Passkey sign-in was cancelled."
        : "The passkey was not accepted.");
    } finally {
      if (button.isConnected) {
        button.disabled = false;
        button.textContent = "Continue with passkey";
      }
    }
  });
  app.append(button, el("p", { class: "footer" }, el("a", { href: "/login" }, "Use password instead")));
}

function renderFlow(next, error) {
  flow = next;
  if (nodesOf(flow).some(node => node.attributes?.name === "webauthn_login_trigger")) {
    return renderPasskeyLogin(flow);
  }
  app.replaceChildren(el("h1", { text: title() }));

  const methodValues = nodesOf(flow)
    .filter(node => node.attributes?.name === "method" && node.attributes?.type === "submit")
    .map(node => node.attributes.value);
  submitValue = methodValues.includes("password") ? "password" : methodValues.at(-1) ?? "password";

  const providers = providerButtons(flow, "provider");
  if (providers.length) {
    app.append(...providers, el("div", { class: "divider" }, el("span", { text: "or" })));
  }

  const form = el("form", { method: "post", action: flow.ui.action, novalidate: "" });
  const messages = [...(flow.ui.messages ?? [])];
  if (error) messages.push({ type: "error", text: error });
  for (const entry of messages) {
    if (entry.type === "error") form.append(el("p", { class: "error", role: "alert", text: friendly(entry.text) }));
  }

  for (const node of nodesOf(flow)) {
    const attributes = node.attributes ?? {};
    if (attributes.name === "csrf_token") {
      form.append(el("input", { type: "hidden", name: "csrf_token", value: attributes.value ?? "" }));
      continue;
    }
    if (attributes.name === "provider") continue;
    if (attributes.type === "submit") continue;
    if (!attributes.name || attributes.name === "method") continue;
    if (mode === "registration" && (attributes.name.startsWith("webauthn_") || node.type === "script")) continue;
    if (attributes.type === "hidden") {
      form.append(el("input", { type: "hidden", name: attributes.name, value: attributes.value ?? "" }));
      continue;
    }

    const id = `field-${attributes.name.replaceAll(".", "-")}`;
    const field = el("div", { class: "field" });
    field.append(el("label", { for: id, text: labelFor(attributes.name, node) }));
    const input = el("input", {
      id,
      name: attributes.name,
      type: attributes.type === "password" ? "password" : attributes.type || "text",
      autocomplete: autocompleteFor(attributes.name),
      inputmode: attributes.name === "code" || attributes.name === "totp_code" ? "numeric" : null,
      class: attributes.name === "code" || attributes.name === "totp_code" ? "code-input" : null,
      required: attributes.required ? "required" : null,
      value: attributes.value ?? "",
    });
    if (node.messages?.length) input.setAttribute("aria-invalid", "true");
    field.append(input);
    for (const entry of node.messages ?? []) {
      if (entry.type === "error") field.append(el("p", { class: "field-error", text: friendly(entry.text) }));
    }
    form.append(field);
  }

  const button = el("button", { type: "submit", text: submitLabel() });
  form.append(button);

  for (const method of mode === "login" ? methodValues.filter(value => value !== submitValue && value === "webauthn") : []) {
    const passkey = el("button", { type: "button", class: "secondary", text: "Sign in with passkey" });
    passkey.addEventListener("click", async () => {
      const identifierInput = form.querySelector('input[name="identifier"]');
      const identifier = identifierInput?.value?.trim() ?? "";
      if (!identifier) {
        if (!form.querySelector(".passkey-error")) {
          form.prepend(el("p", { class: "field-error passkey-error", text: "Enter your email first." }));
          identifierInput?.addEventListener("input", () => form.querySelector(".passkey-error")?.remove(), { once: true });
        }
        identifierInput?.focus();
        return;
      }
      passkey.disabled = true;
      const { body } = await post(flow.ui.action, { method, identifier, csrf_token: csrfOf(flow) });
      passkey.disabled = false;
      const redirect = body.redirect_browser_to ?? body.error?.details?.redirect_browser_to;
      if (redirect) {
        if (await followUiFlowRedirect(redirect)) return;
        location.assign(redirect);
        return;
      }
      if (body.session) { location.assign(returnTo); return; }
      renderFlow(body.ui ? body : flow, firstError(body) ?? "That did not work. Try again.");
    });
    form.append(passkey);
  }

  wire(form, button, submitLabel(), busyLabel(), async () => {
    const payload = { method: submitValue };
    for (const [key, value] of new FormData(form).entries()) payload[key] = value;
    try {
      const { status, body } = await post(flow.ui.action, payload);
      if (body.redirect_browser_to) {
        if (await followUiFlowRedirect(body.redirect_browser_to)) return;
        if (await followLoginChallenge(body.redirect_browser_to, returnTo)) return;
        location.assign(body.redirect_browser_to);
        return;
      }
      if (status >= 200 && status < 300) {
        if (body.session) { location.assign(returnTo); return; }
        if (mode === "registration") { renderCheckEmail(payload["traits.email"]); return; }
        renderCheckEmail(payload.email || payload["traits.email"]);
        return;
      }
      if (body.ui) { renderFlow(body); return; }
      renderFlow(flow, body.error?.message ?? "That did not work. Try again.");
    } catch {
      renderFlow(flow, "That did not work. Try again.");
    }
  });

  const extras = [];
  if (mode === "login") extras.push(el("p", { class: "aux" }, el("a", { href: "/recovery" }, "Forgot password?")));
  app.append(form, ...extras, footer());
}

function recoveryForm(flowValue, email, error, status) {
  app.replaceChildren(el("h1", { text: "Reset password" }));
  app.append(el("p", { class: "lede", text: "We will email you a code to set a new password." }));
  const form = makeForm(flowValue);
  appendMessage(form, error, true);
  appendMessage(form, status);
  form.append(textField({ id: "recovery-email", name: "email", label: "Email", type: "email", value: email ?? "", autocomplete: "username", required: true }));
  const button = el("button", { type: "submit", text: "Send code" });
  form.append(button);
  wire(form, button, "Send code", "Sending…", async () => {
    const payload = { method: "code", email: new FormData(form).get("email"), csrf_token: csrfOf(flowValue) };
    try {
      const { status: code, body } = await post(flowValue.ui.action, payload);
      if (code >= 200 && code < 300 && body.state === "sent_email") {
        sessionStorage.setItem("recoveryEmail", String(payload.email));
        renderRecoveryCode(body, String(payload.email));
        return;
      }
      recoveryForm(body.ui ? body : flowValue, String(payload.email), firstError(body) ?? "That did not work. Try again.");
    } catch {
      recoveryForm(flowValue, String(payload.email), "That did not work. Try again.");
    }
  });
  app.append(form, el("p", { class: "footer" }, el("a", { href: "/login" }, "Back to sign in")));
}

function renderRecoveryCode(flowValue, email, status, error) {
  app.replaceChildren(el("h1", { text: "Enter code" }));
  app.append(el("p", { class: "lede" }, "We sent a code to ", el("strong", { text: email || "your email" }), "."));
  const form = makeForm(flowValue);
  appendMessage(form, error, true);
  appendMessage(form, status);
  form.append(textField({ id: "recovery-code", name: "code", label: "Code", value: "", autocomplete: "one-time-code", required: true, className: "code-input" }));
  const button = el("button", { type: "submit", text: "Continue" });
  form.append(button);

  const resend = el("button", { type: "button", class: "link-button", text: "Send a new code" });
  const resendStatus = el("p", { class: "status" });
  resend.addEventListener("click", async () => {
    resend.disabled = true;
    resendStatus.textContent = "";
    const fresh = await startFlow("recovery");
    if (!fresh) { resendStatus.textContent = "Could not send a new code."; resend.disabled = false; return; }
    const { status: code, body } = await post(fresh.ui.action, { method: "code", email, csrf_token: csrfOf(fresh) });
    if (code >= 200 && code < 300 && body.state === "sent_email") {
      renderRecoveryCode(body, email, "New code sent.");
      return;
    }
    resendStatus.textContent = firstError(body) ?? "Could not send a new code.";
    resend.disabled = false;
  });

  wire(form, button, "Continue", "Checking…", async () => {
    const data = new FormData(form);
    try {
      const { status: code, body } = await post(flowValue.ui.action, { method: "code", code: data.get("code"), csrf_token: data.get("csrf_token") });
      if (code === 422 && body.redirect_browser_to) {
        const target = new URL(body.redirect_browser_to);
        target.searchParams.set("reset", "1");
        location.assign(target.toString());
        return;
      }
      if (code >= 200 && code < 300) {
        const next = body.continue_with?.find(item => item.action === "show_settings_ui");
        if (next?.flow?.id) { location.assign(`/settings?flow=${next.flow.id}&reset=1`); return; }
        if (body.redirect_browser_to) { location.assign(body.redirect_browser_to); return; }
      }
      renderRecoveryCode(body.ui ? body : flowValue, email, undefined, firstError(body) ?? "That code is not valid.");
    } catch {
      renderRecoveryCode(flowValue, email, undefined, "That did not work. Try again.");
    }
  });

  app.append(form, resend, resendStatus, el("p", { class: "footer" }, el("a", { href: "/recovery" }, "Use a different email")));
}

async function initRecovery() {
  const flowId = params.get("flow");
  if (flowId) {
    const existing = await fetchFlow("recovery", flowId);
    if (!existing) return renderExpired();
    if (existing.state === "sent_email") return renderRecoveryCode(existing, sessionStorage.getItem("recoveryEmail") ?? "");
  }
  const fresh = await startFlow("recovery");
  if (!fresh) return renderFailure();
  recoveryForm(fresh);
}

async function initPasswordReset() {
  const flowId = params.get("flow");
  if (!flowId) return renderExpired("This password link is incomplete.");
  const existing = await fetchFlow("settings", flowId);
  if (!existing) return renderExpired();
  renderPasswordReset(existing);
}

function renderPasswordReset(flowValue, error) {
  app.replaceChildren(el("h1", { text: "Set a new password" }));
  const form = makeForm(flowValue);
  appendMessage(form, error, true);
  form.append(textField({ id: "new-password", name: "password", label: "New password", type: "password", autocomplete: "new-password", required: true }));
  const button = el("button", { type: "submit", text: "Save password" });
  form.append(button);
  wire(form, button, "Save password", "Saving…", async () => {
    const data = new FormData(form);
    try {
      const { status, body } = await post(flowValue.ui.action, {
        method: "password", password: data.get("password"), csrf_token: data.get("csrf_token"),
      });
      if (status === 422 && body.redirect_browser_to) { location.assign(body.redirect_browser_to); return; }
      if (status >= 200 && status < 300) {
        app.replaceChildren(
          el("h1", { text: "Password updated" }),
          el("p", { class: "success", text: "You can now sign in with the new password." }),
          el("p", { class: "footer" }, el("a", { href: "/signed-in" }, "Continue")),
        );
        return;
      }
      renderPasswordReset(body.ui ? body : flowValue, firstError(body) ?? "That did not work. Try again.");
    } catch {
      renderPasswordReset(flowValue, "That did not work. Try again.");
    }
  });
  app.append(form);
}

function section(titleText, ...children) {
  return el("section", { class: "section" }, el("h2", { text: titleText }), ...children);
}

function appendNotice(parent, notices, name) {
  const notice = notices[name];
  if (notice) parent.append(message(notice.text, notice.error));
}

function actionButton(label, className, action) {
  const button = el("button", { type: "button", class: className, text: label });
  button.addEventListener("click", async () => {
    if (button.disabled) return;
    button.disabled = true;
    try {
      await action();
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  });
  return button;
}

async function accountPost(flowValue, payload, sectionName, success) {
  const { status, body } = await post(flowValue.ui.action, { ...payload, csrf_token: csrfOf(flowValue) });
  const redirect = body.redirect_browser_to ?? body.error?.details?.redirect_browser_to;
  if (redirect) {
    if (await followLoginChallenge(redirect, "/settings")) return;
    location.assign(redirect);
    return;
  }
  if (status >= 200 && status < 300) {
    const next = body.state === "success"
      ? (await startFlow("settings")) ?? body
      : nodesOf(body).length ? body : await startFlow("settings");
    if (!next) { location.assign("/settings"); return; }
    renderAccount(next, { banner: { text: success } });
    return;
  }
  const next = nodesOf(body).length ? body : flowValue;
  const text = firstError(body) ?? "That did not work. Try again.";
  renderAccount(next, { [sectionName]: { text, error: true }, banner: { text, error: true } });
}

function decodeBase64Url(value) {
  const normalized = String(value).replaceAll("-", "+").replaceAll("_", "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  return Uint8Array.from(atob(padded), character => character.charCodeAt(0));
}

function encodeBase64Url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

async function createPasskey(options) {
  if (!window.PublicKeyCredential || !navigator.credentials) {
    throw new Error("This browser does not support passkeys.");
  }
  const publicKey = { ...options.publicKey };
  publicKey.challenge = decodeBase64Url(publicKey.challenge);
  publicKey.user = { ...publicKey.user, id: decodeBase64Url(publicKey.user.id) };
  if (publicKey.excludeCredentials) {
    publicKey.excludeCredentials = publicKey.excludeCredentials.map(credential => ({
      ...credential, id: decodeBase64Url(credential.id),
    }));
  }
  const credential = await navigator.credentials.create({ publicKey });
  return {
    id: credential.id,
    rawId: encodeBase64Url(credential.rawId),
    type: credential.type,
    response: {
      attestationObject: encodeBase64Url(credential.response.attestationObject),
      clientDataJSON: encodeBase64Url(credential.response.clientDataJSON),
    },
  };
}

function renderAccount(flowValue, notices = {}) {
  const email = nodeByName(flowValue, "traits.email")?.attributes?.value ?? "your account";
  app.replaceChildren(el("h1", { text: "Account" }), el("p", { class: "lede", text: email }));

  if (notices.banner) {
    app.append(el("p", {
      class: notices.banner.error ? "banner banner-error" : "banner",
      role: notices.banner.error ? "alert" : "status",
      text: notices.banner.text,
    }));
  } else if (flowValue.state === "success") {
    app.append(el("p", { class: "banner", text: "Saved." }));
  }

  const profileEmail = nodeByName(flowValue, "traits.email");
  const profileName = nodeByName(flowValue, "traits.name");
  if (profileEmail || profileName) {
    const form = makeForm(flowValue);
    appendNotice(form, notices, "profile");
    if (profileEmail) form.append(textField({ id: "profile-email", name: "traits.email", label: "Email", type: "email", value: profileEmail.attributes.value ?? "", autocomplete: "email" }));
    if (profileName) form.append(textField({ id: "profile-name", name: "traits.name", label: "Name", value: profileName.attributes.value ?? "", autocomplete: "name" }));
    const button = el("button", { type: "submit", text: "Save profile" });
    form.append(button);
    wire(form, button, "Save profile", "Saving…", async () => {
      const data = new FormData(form);
      const changedEmail = profileEmail && data.get("traits.email") !== (profileEmail.attributes.value ?? "");
      await accountPost(flowValue, {
        method: "profile",
        "traits.email": data.get("traits.email"),
        "traits.name": data.get("traits.name"),
      }, "profile", changedEmail ? "Saved. Confirm the new address from your inbox." : "Profile saved.");
    });
    app.append(section("Profile", form));
  }

  if (nodeByName(flowValue, "password")) {
    const form = makeForm(flowValue);
    appendNotice(form, notices, "password");
    form.append(textField({ id: "account-password", name: "password", label: "New password", type: "password", autocomplete: "new-password", required: true }));
    const button = el("button", { type: "submit", text: "Update password" });
    form.append(button);
    wire(form, button, "Update password", "Saving…", async () => {
      const data = new FormData(form);
      await accountPost(flowValue, { method: "password", password: data.get("password") }, "password", "Password updated.");
    });
    app.append(section("Password", form));
  }

  const totpQr = nodesOf(flowValue).find(node => node.group === "totp" && node.type === "img");
  const totpSecret = nodesOf(flowValue).find(node => node.group === "totp" && node.type === "text");
  const totpUnlink = nodeByName(flowValue, "totp_unlink");
  if (totpQr || totpUnlink) {
    if (totpQr) {
      const form = makeForm(flowValue);
      appendNotice(form, notices, "totp");
      form.append(el("img", { class: "qr", src: totpQr.attributes.src, alt: "Authenticator QR code", width: "168", height: "168" }));
      const secret = totpSecret?.attributes?.text?.context?.secret ?? totpSecret?.attributes?.text?.text;
      if (secret) {
        form.append(el("p", { class: "hint", text: "Scan the code or enter this secret." }));
        form.append(el("code", { class: "secret", text: secret }));
      }
      form.append(textField({ id: "totp-code", name: "totp_code", label: "Verification code", value: "", autocomplete: "one-time-code", required: true, className: "code-input" }));
      const button = el("button", { type: "submit", text: "Enable two-factor" });
      form.append(button);
      wire(form, button, "Enable two-factor", "Checking…", async () => {
        const data = new FormData(form);
        await accountPost(flowValue, { method: "totp", totp_code: data.get("totp_code") }, "totp", "Two-factor enabled.");
      });
      app.append(section("Two-factor authentication", form));
    } else {
      const form = makeForm(flowValue);
      appendNotice(form, notices, "totp");
      form.append(el("p", { class: "status", text: "An authenticator app is required to sign in." }));
      const button = el("button", { type: "submit", class: "secondary", text: "Turn off two-factor" });
      form.append(button);
      wire(form, button, "Turn off two-factor", "Saving…", async () => {
        await accountPost(flowValue, { method: "totp", totp_unlink: "true" }, "totp", "Two-factor turned off.");
      });
      app.append(section("Two-factor authentication", form));
    }
  }

  const codesNode = nodesOf(flowValue).find(node =>
    node.group === "lookup_secret" && node.type === "text" && node.attributes?.text?.context?.secrets);
  const regenerate = nodeByName(flowValue, "lookup_secret_regenerate");
  const reveal = nodeByName(flowValue, "lookup_secret_reveal");
  const disable = nodeByName(flowValue, "lookup_secret_disable");
  const confirmCodes = nodeByName(flowValue, "lookup_secret_confirm");
  if (codesNode || regenerate || reveal) {
    const content = el("div", { class: "section-body" });
    appendNotice(content, notices, "recovery");

    if (codesNode) {
      const codes = codesNode.attributes.text.context.secrets
        .map(secret => secret.context?.secret)
        .filter(Boolean);
      content.append(el("p", { class: "hint", text: "These codes are shown once. Store them somewhere safe." }));
      if (codes.length) {
        content.append(el("div", { class: "codes" }, ...codes.map(code => el("span", { text: code }))));
      } else {
        content.append(el("p", { class: "hint", text: "No unused recovery codes." }));
      }
      if (confirmCodes) {
        const form = makeForm(flowValue);
        const button = el("button", { type: "submit", text: "I saved these codes" });
        form.append(button);
        wire(form, button, "I saved these codes", "Saving…", async () => {
          await accountPost(flowValue, { method: "lookup_secret", lookup_secret_confirm: "true" }, "recovery", "Recovery codes saved.");
        });
        content.append(form);
      }
      if (regenerate) {
        content.append(actionButton("Generate new codes", "link-button", () =>
          accountPost(flowValue, { method: "lookup_secret", lookup_secret_regenerate: "true" }, "recovery", "New recovery codes generated.")));
      }
    } else {
      content.append(el("p", { class: "hint", text: "Use a recovery code if you lose access to your authenticator." }));
      if (reveal) {
        content.append(actionButton("Reveal recovery codes", "secondary", () =>
          accountPost(flowValue, { method: "lookup_secret", lookup_secret_reveal: "true" }, "recovery", "Recovery codes revealed.")));
      } else if (regenerate) {
        content.append(actionButton("Generate recovery codes", "secondary", () =>
          accountPost(flowValue, { method: "lookup_secret", lookup_secret_regenerate: "true" }, "recovery", "New recovery codes generated.")));
      }
    }
    if (disable) {
      const row = el("div", { class: "inline-action" },
        el("span", { class: "hint", text: "Recovery codes are enabled." }),
        el("button", { type: "button", class: "secondary", text: "Disable" }));
      row.querySelector("button").addEventListener("click", () => {
        const confirmRow = el("div", { class: "inline-action" },
          el("span", { class: "hint", text: "Disable recovery codes?" }),
          el("button", { type: "button", class: "link-button", text: "Cancel" }),
          el("button", { type: "button", class: "secondary", text: "Disable" }));
        const [cancel, confirm] = confirmRow.querySelectorAll("button");
        cancel.addEventListener("click", () => renderAccount(flowValue, notices));
        confirm.addEventListener("click", async () => {
          confirm.disabled = true;
          await accountPost(flowValue, { method: "lookup_secret", lookup_secret_disable: "true" }, "recovery", "Recovery codes disabled.");
        });
        row.replaceWith(confirmRow);
      });
      content.append(row);
    }
    app.append(section("Recovery codes", content));
  }

  const passkeyTrigger = nodeByName(flowValue, "webauthn_register_trigger");
  const passkeyRemove = nodesOf(flowValue).filter(node => node.attributes?.name === "webauthn_remove");
  if (passkeyTrigger || passkeyRemove.length) {
    const form = makeForm(flowValue);
    appendNotice(form, notices, "passkey");
    if (passkeyTrigger) {
      form.append(textField({ id: "passkey-name", name: "webauthn_register_displayname", label: "Passkey name", value: "This device", autocomplete: "off" }));
      const button = el("button", { type: "submit", text: "Add passkey" });
      form.append(button);
      wire(form, button, "Add passkey", "Waiting for device…", async () => {
        try {
          const options = JSON.parse(passkeyTrigger.attributes.value);
          const registration = await createPasskey(options);
          const data = new FormData(form);
          await accountPost(flowValue, {
            method: "webauthn",
            webauthn_register_displayname: data.get("webauthn_register_displayname") || "Passkey",
            webauthn_register: JSON.stringify(registration),
          }, "passkey", "Passkey added.");
        } catch (error) {
          renderAccount(flowValue, {
            ...notices,
            passkey: { text: error.message === "This browser does not support passkeys." ? error.message : "Passkey registration was cancelled.", error: true },
          });
        }
      });
    }
    for (const node of passkeyRemove) {
      const row = el("div", { class: "inline-action" });
      row.append(el("span", { class: "hint", text: node.meta?.label?.text ?? "Passkey" }));
      const button = el("button", { type: "button", class: "secondary", text: "Remove" });
      button.addEventListener("click", async () => {
        if (button.disabled) return;
        button.disabled = true;
        await accountPost(flowValue, { method: "webauthn", webauthn_remove: node.attributes.value }, "passkey", "Passkey removed.");
      });
      row.append(button);
      form.append(row);
    }
    app.append(section("Passkeys", form));
  }

  const linkGoogle = nodeByName(flowValue, "link");
  const unlinkGoogle = nodeByName(flowValue, "unlink");
  if (linkGoogle || unlinkGoogle) {
    const form = makeForm(flowValue);
    appendNotice(form, notices, "google");
    if (linkGoogle) {
      form.append(el("p", { class: "hint", text: "Not connected." }));
      const button = el("button", { type: "submit", class: "secondary", text: "Connect Google" });
      form.append(button);
      wire(form, button, "Connect Google", "Opening Google…", async () => {
        await accountPost(flowValue, { method: "oidc", link: "google" }, "google", "Google connected.");
      });
    } else {
      form.append(el("p", { class: "hint", text: "Connected." }));
      const button = el("button", { type: "submit", class: "secondary", text: "Disconnect" });
      form.append(button);
      wire(form, button, "Disconnect", "Saving…", async () => {
        await accountPost(flowValue, { method: "oidc", unlink: "google" }, "google", "Google disconnected.");
      });
    }
    app.append(section("Google", form));
  }

  const signOut = el("button", { type: "button", class: "link-button", text: "Sign out" });
  signOut.addEventListener("click", async () => {
    const logout = await fetch(`${config.kratosPublicUrl}/self-service/logout/browser`, {
      credentials: "include",
      headers: { Accept: "application/json" },
    });
    if (!logout.ok) return;
    const body = await logout.json();
    location.assign(body.logout_url);
  });
  app.append(el("div", { class: "account-footer" }, el("a", { class: "link", href: "/signed-in" }, "Session"), signOut));
}

async function initAccount() {
  const flowId = params.get("flow");
  if (flowId) {
    const existing = await fetchFlow("settings", flowId);
    if (existing) return renderAccount(existing);
  }
  const result = await startFlowResult("settings");
  if (!result.ok) {
    const redirect = result.body?.redirect_browser_to ?? result.body?.error?.details?.redirect_browser_to;
    if (redirect && await followLoginChallenge(redirect, "/settings")) return;
    return renderFailure("Account settings could not be loaded.");
  }
  renderAccount(result.body);
}

function renderVerified() {
  app.replaceChildren(
    el("h1", { text: "Email verified" }),
    el("p", { class: "success", text: "Your email address is confirmed." }),
    el("p", { class: "footer" }, el("a", { href: "/signed-in" }, "Continue")),
  );
}

function verificationRequest(flowValue, email, error) {
  app.replaceChildren(el("h1", { text: "Verify email" }));
  app.append(el("p", { class: "lede", text: "Enter your email to receive a verification code." }));
  const form = makeForm(flowValue);
  appendMessage(form, error, true);
  form.append(textField({ id: "verify-email", name: "email", label: "Email", type: "email", value: email ?? "", autocomplete: "email", required: true }));
  const button = el("button", { type: "submit", text: "Send code" });
  form.append(button);
  wire(form, button, "Send code", "Sending…", async () => {
    const data = new FormData(form);
    const payload = { method: "code", email: data.get("email"), csrf_token: data.get("csrf_token") };
    try {
      const { status, body } = await post(flowValue.ui.action, payload);
      if (status >= 200 && status < 300 && body.state === "sent_email") {
        sessionStorage.setItem("verifyEmail", String(payload.email));
        renderVerificationCode(body, String(payload.email));
        return;
      }
      verificationRequest(body.ui ? body : flowValue, String(payload.email), firstError(body) ?? "That did not work. Try again.");
    } catch {
      verificationRequest(flowValue, String(payload.email), "That did not work. Try again.");
    }
  });
  app.append(form);
}

function renderVerificationCode(flowValue, email, status, error) {
  app.replaceChildren(el("h1", { text: "Enter code" }));
  app.append(el("p", { class: "lede" }, "We sent a code to ", el("strong", { text: email || "your email" }), "."));
  const form = makeForm(flowValue);
  appendMessage(form, error, true);
  appendMessage(form, status);
  form.append(textField({ id: "verify-code", name: "code", label: "Code", autocomplete: "one-time-code", required: true, className: "code-input" }));
  const button = el("button", { type: "submit", text: "Verify" });
  form.append(button);
  wire(form, button, "Verify", "Checking…", async () => {
    const data = new FormData(form);
    try {
      const { status: code, body } = await post(flowValue.ui.action, { method: "code", code: data.get("code"), csrf_token: data.get("csrf_token") });
      if (body.redirect_browser_to) { location.assign(body.redirect_browser_to); return; }
      if (code >= 200 && code < 300) { renderVerified(); return; }
      renderVerificationCode(body.ui ? body : flowValue, email, undefined, firstError(body) ?? "That code is not valid.");
    } catch {
      renderVerificationCode(flowValue, email, undefined, "That did not work. Try again.");
    }
  });

  const resend = el("button", { type: "button", class: "link-button", text: "Send a new code" });
  const resendStatus = el("p", { class: "status" });
  resend.addEventListener("click", async () => {
    resend.disabled = true;
    resendStatus.textContent = "";
    const fresh = await startFlow("verification");
    if (!fresh) { resendStatus.textContent = "Could not send a new code."; resend.disabled = false; return; }
    const { status: code, body } = await post(fresh.ui.action, { method: "code", email, csrf_token: csrfOf(fresh) });
    if (code >= 200 && code < 300 && body.state === "sent_email") {
      renderVerificationCode(body, email, "New code sent.");
      return;
    }
    resendStatus.textContent = firstError(body) ?? "Could not send a new code.";
    resend.disabled = false;
  });

  app.append(form, resend, resendStatus);
}

async function initVerification() {
  const flowId = params.get("flow");
  if (flowId) {
    const existing = await fetchFlow("verification", flowId);
    if (!existing) return renderExpired("This verification link has expired.", "/verification", "Send a new code");
    if (existing.state === "passed_challenge") return renderVerified();
    if (existing.state === "sent_email") return renderVerificationCode(existing, sessionStorage.getItem("verifyEmail") ?? "");
    return verificationRequest(existing, "");
  }
  const fresh = await startFlow("verification");
  if (!fresh) return renderFailure("The verification form could not be loaded.");
  verificationRequest(fresh, "");
}

async function renderSignedIn() {
  const response = await fetch(`${config.kratosPublicUrl}/sessions/whoami`, {
    credentials: "include",
    headers: { Accept: "application/json" },
  });
  if (!response.ok) { location.replace("/login"); return; }
  const session = await response.json();
  const signOut = el("button", { type: "button", class: "link-button", text: "Sign out" });
  signOut.addEventListener("click", async () => {
    const logout = await fetch(`${config.kratosPublicUrl}/self-service/logout/browser`, {
      credentials: "include",
      headers: { Accept: "application/json" },
    });
    if (!logout.ok) return;
    const body = await logout.json();
    location.assign(body.logout_url);
  });
  app.replaceChildren(
    el("h1", { text: "Signed in" }),
    el("p", { class: "success" }, "You are signed in as ", el("strong", { text: session.identity?.traits?.email ?? "your account" }), "."),
    el("div", { class: "account-footer" },
      el("a", { class: "link", href: "/settings" }, "Account settings"),
      signOut),
  );
}

async function init() {
  if (mode === "signedIn") return renderSignedIn();
  if (mode === "recovery") return initRecovery();
  if (mode === "settings") return isPasswordReset ? initPasswordReset() : initAccount();
  if (mode === "verification") return initVerification();
  try {
    if (mode === "login" && params.get("flow")) {
      const existing = await fetchFlow("login", params.get("flow"));
      if (existing) return renderFlow(existing);
    }
    const response = await fetch(
      `${config.kratosPublicUrl}/self-service/${mode}/browser?return_to=${encodeURIComponent(returnTo)}`,
      { credentials: "include", headers: { Accept: "application/json" } },
    );
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (body.error?.id === "session_already_available") {
        location.replace(returnTo.includes("/login") ? "/signed-in" : returnTo);
        return;
      }
      return renderFailure();
    }
    renderFlow(body);
  } catch {
    renderFailure();
  }
}

init();
