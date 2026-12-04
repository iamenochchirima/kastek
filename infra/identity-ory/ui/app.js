const config = await fetch("/config.json", { cache: "no-store" }).then(response => response.json());
const app = document.querySelector("#app");
const path = location.pathname;
const mode = path === "/registration" ? "registration"
  : path === "/recovery" ? "recovery"
    : path === "/settings" ? "settings"
      : path === "/signed-in" ? "signedIn" : "login";
const params = new URLSearchParams(location.search);
const returnTo = params.get("return_to") || config.defaultReturnUrl;
let flow = null;
let submitValue = "password";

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
  if (node.meta?.label?.text) return node.meta.label.text;
  if (name === "identifier") return "Email";
  if (name === "password") return "Password";
  if (name === "traits.email") return "Email";
  if (name === "traits.name") return "Name";
  return name.replace(/^traits\./, "").replaceAll(".", " ");
}

function autocompleteFor(name) {
  if (name.includes("email") || name === "identifier") return "username";
  if (name === "password") return mode === "registration" ? "new-password" : "current-password";
  if (name === "traits.name") return "name";
  return "off";
}

function footer() {
  const link = el("a", { href: mode === "registration" ? `/login?return_to=${encodeURIComponent(returnTo)}` : `/registration?return_to=${encodeURIComponent(returnTo)}` });
  link.textContent = mode === "registration" ? "Sign in" : "Create account";
  return el("p", { class: "footer" }, mode === "registration" ? "Already have an account? " : "New here? ", link);
}

function renderCheckEmail(email) {
  app.replaceChildren(
    el("h1", { text: "Check your email" }),
    el("p", { class: "success" }, "We sent a verification link to ", el("strong", { text: email || "your email" }), "."),
    el("p", { class: "footer" }, el("a", { href: "/login" }, "Back to sign in")),
  );
}

function renderExpired(message = "This link is no longer valid.") {
  app.replaceChildren(
    el("h1", { text: "Link expired" }),
    el("p", { class: "lede", text: message }),
    el("p", { class: "footer" }, el("a", { href: "/recovery" }, "Start again")),
  );
}

function renderFailure() {
  app.replaceChildren(
    el("h1", { text: "Something went wrong" }),
    el("p", { class: "lede", text: "The sign-in form could not be loaded." }),
    el("p", { class: "footer" }, el("a", { href: location.href }, "Try again")),
  );
}

function firstError(body) {
  const messages = [
    ...(body?.ui?.messages ?? []),
    ...(body?.ui?.nodes ?? []).flatMap(node => node.messages ?? []),
  ].filter(message => message.type === "error");
  return messages[0]?.text;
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

async function startFlow(kind) {
  const response = await fetch(
    `${config.kratosPublicUrl}/self-service/${kind}/browser?return_to=${encodeURIComponent(returnTo)}`,
    { credentials: "include", headers: { Accept: "application/json" } },
  );
  if (!response.ok) return null;
  return response.json();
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
  return text?.includes("provided credentials are invalid") ? "Email or password is incorrect." : text;
}

function renderFlow(next, error) {
  flow = next;
  app.replaceChildren(el("h1", { text: title() }));

  const form = el("form", { method: "post", action: flow.ui.action, novalidate: "" });
  const messages = [...(flow.ui.messages ?? [])];
  if (error) messages.push({ type: "error", text: error });
  for (const message of messages) {
    if (message.type === "error") form.append(el("p", { class: "error", role: "alert", text: friendly(message.text) }));
  }

  for (const node of flow.ui.nodes) {
    const attributes = node.attributes ?? {};
    if (attributes.name === "csrf_token") {
      form.append(el("input", { type: "hidden", name: "csrf_token", value: attributes.value ?? "" }));
      continue;
    }
    if (attributes.type === "submit") {
      if (attributes.name === "method") submitValue = attributes.value ?? "password";
      continue;
    }
    if (!attributes.name || attributes.name === "method") continue;

    const id = `field-${attributes.name.replaceAll(".", "-")}`;
    const field = el("div", { class: "field" });
    field.append(el("label", { for: id, text: labelFor(attributes.name, node) }));
    const input = el("input", {
      id,
      name: attributes.name,
      type: attributes.type === "password" ? "password" : attributes.type || "text",
      autocomplete: autocompleteFor(attributes.name),
      required: attributes.required ? "required" : null,
      value: attributes.value ?? "",
    });
    if (node.messages?.length) input.setAttribute("aria-invalid", "true");
    field.append(input);
    for (const message of node.messages ?? []) {
      if (message.type === "error") field.append(el("p", { class: "field-error", text: friendly(message.text) }));
    }
    form.append(field);
  }

  const button = el("button", { type: "submit", text: submitLabel() });
  form.append(button);

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = busyLabel();
    const payload = { method: submitValue };
    for (const [key, value] of new FormData(form).entries()) payload[key] = value;
    try {
      const { status, body } = await post(flow.ui.action, payload);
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
    } finally {
      button.disabled = false;
      button.textContent = submitLabel();
    }
  });

  app.append(form, footer());
}

function recoveryForm(flowValue, email, error, status) {
  app.replaceChildren(el("h1", { text: "Reset password" }));
  const form = el("form", { method: "post", novalidate: "" });
  if (error) form.append(el("p", { class: "error", role: "alert", text: error }));
  if (error) form.append(el("p", { class: "error", role: "alert", text: error }));
  if (status) form.append(el("p", { class: "success", text: status }));
  form.append(el("input", { type: "hidden", name: "csrf_token", value: flowValue.ui.nodes.find(node => node.attributes?.name === "csrf_token")?.attributes?.value ?? "" }));
  const field = el("div", { class: "field" });
  field.append(el("label", { for: "recovery-email", text: "Email" }));
  field.append(el("input", { id: "recovery-email", name: "email", type: "email", autocomplete: "username", required: "required", value: email ?? "" }));
  form.append(field);
  const button = el("button", { type: "submit", text: "Send code" });
  form.append(button);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = "Sending…";
    const payload = { method: "code", email: new FormData(form).get("email"), csrf_token: new FormData(form).get("csrf_token") };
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
    } finally {
      button.disabled = false;
      button.textContent = "Send code";
    }
  });
  app.append(form, el("p", { class: "footer" }, el("a", { href: "/login" }, "Back to sign in")));
}

function renderRecoveryCode(flowValue, email, status, error) {
  app.replaceChildren(el("h1", { text: "Enter code" }));
  app.append(el("p", { class: "lede" }, "We sent a code to ", el("strong", { text: email }), "."));
  const form = el("form", { method: "post", novalidate: "" });
  if (error) form.append(el("p", { class: "error", role: "alert", text: error }));
  if (status) form.append(el("p", { class: "success", text: status }));
  form.append(el("input", { type: "hidden", name: "csrf_token", value: flowValue.ui.nodes.find(node => node.attributes?.name === "csrf_token")?.attributes?.value ?? "" }));
  const field = el("div", { class: "field" });
  field.append(el("label", { for: "recovery-code", text: "Code" }));
  field.append(el("input", { id: "recovery-code", class: "code-input", name: "code", type: "text", inputmode: "numeric", autocomplete: "one-time-code", required: "required" }));
  form.append(field);
  const button = el("button", { type: "submit", text: "Continue" });
  form.append(button);

  const resend = el("button", { type: "button", class: "link-button", text: "Send a new code" });
  const resendStatus = el("p", { class: "success" });
  resend.addEventListener("click", async () => {
    resend.disabled = true;
    resendStatus.textContent = "";
    const fresh = await startFlow("recovery");
    if (!fresh) { resendStatus.textContent = "Could not send a new code."; resend.disabled = false; return; }
    const csrf = fresh.ui.nodes.find(node => node.attributes?.name === "csrf_token")?.attributes?.value ?? "";
    const { status: code, body } = await post(fresh.ui.action, { method: "code", email, csrf_token: csrf });
    if (code >= 200 && code < 300 && body.state === "sent_email") {
      renderRecoveryCode(body, email, "New code sent.");
      return;
    }
    resendStatus.textContent = firstError(body) ?? "Could not send a new code.";
    resend.disabled = false;
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = "Checking…";
    const data = new FormData(form);
    const payload = { method: "code", code: data.get("code"), csrf_token: data.get("csrf_token") };
    try {
      const { status: code, body } = await post(flowValue.ui.action, payload);
      if (code === 422 && body.redirect_browser_to) { location.assign(body.redirect_browser_to); return; }
      if (code >= 200 && code < 300) {
        const next = body.continue_with?.find(item => item.action === "show_settings_ui");
        if (next?.flow?.id) { location.assign(`/settings?flow=${next.flow.id}`); return; }
        if (body.redirect_browser_to) { location.assign(body.redirect_browser_to); return; }
      }
      renderRecoveryCode(body.ui ? body : flowValue, email, undefined, firstError(body) ?? "That code is not valid.");
    } catch {
      renderRecoveryCode(flowValue, email, undefined, "That did not work. Try again.");
    } finally {
      button.disabled = false;
      button.textContent = "Continue";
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

async function initSettings() {
  const flowId = params.get("flow");
  if (!flowId) return renderExpired("This password link is incomplete.");
  const existing = await fetchFlow("settings", flowId);
  if (!existing) return renderExpired();
  renderSettings(existing);
}

function renderSettings(flowValue, error) {
  app.replaceChildren(el("h1", { text: "Set a new password" }));
  const form = el("form", { method: "post", novalidate: "" });
  if (error) form.append(el("p", { class: "error", role: "alert", text: error }));
  form.append(el("input", { type: "hidden", name: "csrf_token", value: flowValue.ui.nodes.find(node => node.attributes?.name === "csrf_token")?.attributes?.value ?? "" }));
  form.append(el("input", { type: "hidden", name: "method", value: "password" }));
  const field = el("div", { class: "field" });
  field.append(el("label", { for: "new-password", text: "New password" }));
  field.append(el("input", { id: "new-password", name: "password", type: "password", autocomplete: "new-password", required: "required" }));
  form.append(field);
  const button = el("button", { type: "submit", text: "Save password" });
  form.append(button);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = "Saving…";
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
      renderSettings(body.ui ? body : flowValue, firstError(body) ?? "That did not work. Try again.");
    } catch {
      renderSettings(flowValue, "That did not work. Try again.");
    } finally {
      button.disabled = false;
      button.textContent = "Save password";
    }
  });
  app.append(form);
}

async function renderSignedIn() {
  const response = await fetch(`${config.kratosPublicUrl}/sessions/whoami`, {
    credentials: "include",
    headers: { Accept: "application/json" },
  });
  if (!response.ok) { location.replace("/login"); return; }
  const session = await response.json();
  const signOut = el("button", { type: "button", text: "Sign out" });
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
    signOut,
  );
}

async function init() {
  if (mode === "signedIn") return renderSignedIn();
  if (mode === "recovery") return initRecovery();
  if (mode === "settings") return initSettings();
  try {
    const response = await fetch(
      `${config.kratosPublicUrl}/self-service/${mode}/browser?return_to=${encodeURIComponent(returnTo)}`,
      { credentials: "include", headers: { Accept: "application/json" } },
    );
    if (!response.ok) return renderFailure();
    renderFlow(await response.json());
  } catch {
    renderFailure();
  }
}

init();
