import { $ } from "./dom.js";

export function expiryText(iso) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

// A link belongs to the result it was made from: a new result hides it.
export function clearShare() {
  $("#shareOut").hidden = true;
  $("#shareLink").value = "";
  $("#shareLink").hidden = true;
  $("#copyShareBtn").hidden = true;
  $("#shareMessage").textContent = "";
}

// Sends the readings behind the current result to be scored again and stored as a redacted copy. Only this
// deliberate press does it; the server answers with the private link.
export async function shareReport(state, send = fetch) {
  if (!state.rawClient) return null;
  const shared = state.rawClient;
  const button = $("#shareBtn");
  const out = $("#shareOut");
  const message = $("#shareMessage");
  const link = $("#shareLink");
  const copy = $("#copyShareBtn");
  button.disabled = true;
  out.hidden = false;
  link.hidden = true;
  copy.hidden = true;
  message.textContent = "Creating a private link...";
  try {
    const response = await send("/api/share", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ share: true, client: state.rawClient })
    });
    const data = await response.json();
    if (state.rawClient !== shared) return null;
    if (!response.ok || !data.ok) throw new Error(data.error || `HTTP ${response.status}`);
    message.textContent = `Your link works until ${expiryText(data.expires_at)}. Anyone who has it can open the redacted result.`;
    link.value = data.url;
    link.hidden = false;
    copy.hidden = false;
    link.select();
    return data.url;
  } catch (error) {
    message.textContent = `Could not create the link. ${String(error?.message || error)}`;
    return null;
  } finally {
    button.disabled = false;
  }
}
