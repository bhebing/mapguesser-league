const $ = (selector) => document.querySelector(selector);
const intro = $("#intro");
const form = $("#add");
const input = $("#email");
const restartStatus = $("#restart-status");

const formatDate = (ms) =>
  new Date(ms).toLocaleDateString("en", { day: "numeric", month: "short", year: "numeric" });

async function api(path, body) {
  const response = await fetch(`/api/${path}`, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body && JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({ error: "Server error" }));
  if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status });
  return data;
}

function cell(text, className) {
  const td = document.createElement("td");
  td.textContent = text;
  if (className) td.className = className;
  return td;
}

function show({ members }) {
  const rows = members.map((member) => {
    const tr = document.createElement("tr");
    const action = document.createElement("td");
    if (member.admin) {
      action.textContent = "Admin";
    } else {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "link";
      remove.textContent = "Remove";
      remove.addEventListener("click", () => removeMember(member));
      action.append(remove);
    }
    tr.append(
      cell(member.email),
      cell(member.name ?? "Not signed in yet", member.name ? "" : "muted"),
      cell(member.addedAt ? formatDate(member.addedAt) : "—"),
      action,
    );
    return tr;
  });
  $("#members tbody").replaceChildren(...rows);
  $("#members").hidden = form.hidden = $("#today").hidden = false;
  intro.textContent = `${members.length} ${members.length === 1 ? "person has" : "people have"} access.`;
}

async function removeMember(member) {
  const who = member.name ? `${member.name} (${member.email})` : member.email;
  if (!confirm(`Remove ${who}? They lose access right away; their past games stay in the standings.`)) return;
  try {
    show(await api("members/remove", { email: member.email }));
  } catch (error) {
    intro.textContent = error.message;
  }
}

$("#restart").addEventListener("click", async (event) => {
  const message = "Restart today? Everyone's games of today are deleted and new spots are drawn.";
  if (!confirm(message)) return;
  event.target.disabled = true;
  try {
    const { games } = await api("today/restart", {});
    const removed = games === 1 ? "1 game" : `${games} games`;
    restartStatus.textContent = `Today was restarted: ${removed} removed and new spots drawn.`;
  } catch (error) {
    restartStatus.textContent = error.message;
  } finally {
    event.target.disabled = false;
  }
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = form.querySelector("button");
  button.disabled = true;
  try {
    show(await api("members", { email: input.value }));
    intro.textContent = `Invited ${input.value.trim().toLowerCase()}. They can now sign in with Google.`;
    input.value = "";
  } catch (error) {
    intro.textContent = error.message;
  } finally {
    button.disabled = false;
    input.focus();
  }
});

try {
  show(await api("members"));
} catch (error) {
  intro.textContent =
    error.status === 401 ? "Sign in on the league page first." : error.status === 403 ? "Only admins can manage players." : "Could not load the players. Please reload the page.";
}
