const config = await fetch("/config.json", { cache: "no-store" }).then(response => response.json());
const app = document.querySelector("#app");
const path = location.pathname;
const mode = path === "/registration" ? "registration" : path === "/signed-in" ? "signedIn" : "login";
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

function renderFailure() {
  app.replaceChildren(
    el("h1", { text: "Something went wrong" }),
    el("p", { class: "lede", text: "The sign-in form could not be loaded." }),
    el("p", { class: "footer" }, el("a", { href: location.href }, "Try again")),
  );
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
      const response = await fetch(flow.ui.action, {
        method: "POST",
        credentials: "include",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await response.json().catch(() => ({}));
      if (response.ok) {
        if (body.session) {
          location.assign(returnTo);
          return;
        }
        if (mode === "registration") {
          renderCheckEmail(payload["traits.email"]);
          return;
        }
        renderCheckEmail(payload.email || payload["traits.email"]);
        return;
      }
      if (body.ui) {
        renderFlow(body);
        return;
      }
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

async function renderSignedIn() {
  const response = await fetch(`${config.kratosPublicUrl}/sessions/whoami`, {
    credentials: "include",
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    location.replace("/login");
    return;
  }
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
