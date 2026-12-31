// The screens around the game: my leagues, a league, its settings, joining.
// The address says which screen: /, /?league=3, /?league=3&edit,
// /?league=3&round=2 (recap), /?new, /?join=CODE.
import { loadGoogleMaps, play } from "/play.js";
import {
  $,
  api,
  describeSettings,
  formatDay,
  formatKm,
  formatCloses,
  formatOpens,
  formatPoints,
  formatSeconds,
  h,
  movementText,
  table,
} from "/ui.js";

const screen = $("#screen");
const AFTER_SIGN_IN = "after-sign-in";
let home = null; // { player, mapsKey, maps, leagues, canCreate }

const signInErrors = {
  "not-invited": "This Google account is not invited. Ask the site admin for an invitation.",
  failed: "Signing in did not work. Please try again.",
};

function show(...children) {
  screen.replaceChildren(...children.flat().filter(Boolean));
  screen.hidden = false;
  screen.scrollTop = 0;
}

function go(path) {
  history.pushState(null, "", path);
  render();
}

/** A link that changes screens without reloading the page. */
const link = (path, text, props = {}) =>
  h("a", {
    href: path,
    text,
    ...props,
    onclick: (event) => {
      event.preventDefault();
      go(path);
    },
  });

const message = (text, props = {}) => h("p", { class: "message", role: "status", text, ...props });

/** Runs an action from a button, showing errors next to it and keeping it from running twice. */
function action(label, run, props = {}) {
  const status = h("span", { class: "error", role: "status" });
  const button = h("button", {
    type: "button",
    text: label,
    ...props,
    onclick: async () => {
      button.disabled = true;
      status.textContent = "";
      try {
        await run();
      } catch (error) {
        console.error(error);
        status.textContent = error.message || "That did not work. Please try again.";
      } finally {
        button.disabled = false;
      }
    },
  });
  return h("span", { class: "action" }, button, status);
}

function account() {
  return h(
    "p",
    { class: "account" },
    h("span", { text: home.player.name }),
    home.player.admin && h("a", { href: "/admin", text: "Admin" }),
    h("button", {
      type: "button",
      class: "link",
      text: "Sign out",
      onclick: async () => {
        await api("logout", {}).catch(console.error);
        home = null;
        go("/");
      },
    }),
  );
}

async function render() {
  const params = new URLSearchParams(location.search);
  try {
    home = await api("home");
  } catch (error) {
    if (error.status !== 401) return show(h("h1", { text: "Mapguesser League" }), message("Could not load the page. Please reload."));
    // Come back to a join link after signing in.
    if (params.has("join")) sessionStorage.setItem(AFTER_SIGN_IN, location.pathname + location.search);
    return show(
      h("h1", { text: "Mapguesser League" }),
      message(signInErrors[params.get("error")] ?? "Sign in to play."),
      h("a", { class: "button", href: "/auth/login", text: "Sign in with Google" }),
    );
  }
  const pending = sessionStorage.getItem(AFTER_SIGN_IN);
  if (pending) {
    sessionStorage.removeItem(AFTER_SIGN_IN);
    return go(pending);
  }
  try {
    if (params.has("join")) return await showJoin(params.get("join"));
    if (params.has("new")) return showForm(null);
    if (params.has("league")) {
      const league = await api(`leagues/${encodeURIComponent(params.get("league"))}`);
      if (params.has("round")) {
        return showRecap(await api(`leagues/${league.id}/rounds/${encodeURIComponent(params.get("round"))}`));
      }
      return params.has("edit") ? showForm(league) : showLeague(league);
    }
    showHome();
  } catch (error) {
    console.error(error);
    show(h("h1", { text: "Mapguesser League" }), message(error.message || "Could not load the page."), link("/", "My leagues"));
  }
}

// --- My leagues ---

function leagueLine(league) {
  if (league.status === "draft") return "Not started yet";
  if (league.status === "waiting") return `Starts on ${formatOpens(league.firstOpensAt)}`;
  if (league.status === "finished") return "Finished";
  const round = `Round ${league.openRound.number} of ${league.rounds}`;
  return league.played ? `${round} · played` : `${round} · your turn`;
}

function showHome() {
  history.replaceState(null, "", "/");
  const { leagues, canCreate } = home;
  const list = h(
    "ul",
    { class: "leagues" },
    leagues.map((league) =>
      h(
        "li",
        {},
        link(`/?league=${league.id}`, league.name, { class: "league-name" }),
        h("span", {
          class: league.status === "running" && !league.played ? "turn" : "muted",
          text: `${leagueLine(league)} · ${league.mapName}${league.owner ? " · yours" : ""}`,
        }),
      ),
    ),
  );
  show(
    h("h1", { text: "Mapguesser League" }),
    leagues.length > 0
      ? [h("h2", { text: "My leagues" }), list]
      : message("You are not in a league yet. Start one, or ask a friend for the join link of theirs."),
    canCreate
      ? h("button", { type: "button", class: "primary", text: "Start a league", onclick: () => go("/?new") })
      : h("p", { class: "muted", text: "You can start a new league when yours has finished." }),
    account(),
  );
}

// --- A league ---

function intro(league) {
  if (league.status === "draft") {
    return league.canManage
      ? "Not started yet. Share the join link, then start the league: now, or at midnight."
      : "Not started yet. The owner starts the league when everyone is in.";
  }
  if (league.status === "waiting") return `Round 1 opens on ${formatOpens(league.firstOpensAt)}.`;
  if (league.status === "finished") {
    return league.winner
      ? `Finished. ${league.winner.name} won with ${formatPoints(league.winner.points)} points.`
      : "Finished.";
  }
  const round = league.openRound;
  if (!round) return "A round is being played.";
  const of = `Round ${round.number} of ${league.roundCount}`;
  if (round.status === "finished") {
    const total = round.results.reduce((sum, { score }) => sum + score, 0);
    const next =
      round.number < league.roundCount ? `The next round opens on ${formatOpens(round.closesAt)}.` : "This was the last round.";
    return `${of}: you scored ${formatPoints(total)} of ${formatPoints(league.spotsPerRound * 5000)}. ${next}`;
  }
  if (round.status === "playing") return `${of}: your game has started. The clock of an open spot keeps running.`;
  return `${of}, open until ${formatCloses(round.closesAt)}. You have one attempt.`;
}

function roundTables(league) {
  const isMe = ({ playerId }) => playerId === home.player.id;
  const tables = [];
  const round = league.openRound;
  if (round?.status === "finished") {
    tables.push(
      table(
        "Your spots this round",
        ["Spot", "Distance", "Time", "Points"],
        round.results.map(({ number, distance, seconds, score }) => ({
          cells: [number, distance === null ? "No pin" : formatKm(distance), formatSeconds(seconds), formatPoints(score)],
        })),
      ),
    );
  }
  if (round) {
    const statusText = { finished: "Played", playing: "Playing", waiting: "Not yet" };
    tables.push(
      table(
        `Round ${round.number}`,
        ["Player", "Time", "Points"],
        round.players.map((entry) => ({
          me: isMe(entry),
          cells:
            entry.total === undefined
              ? [entry.name, "", statusText[entry.status]]
              : [entry.name, formatSeconds(entry.seconds), formatPoints(entry.total)],
        })),
      ),
    );
  }
  // Standings once a round has closed; before that everyone has 0.
  if (league.history.length > 0) {
    tables.push(
      table(
        league.status === "finished" ? "Final standings" : "Standings",
        ["Player", "Wins", "Rounds", "Points"],
        league.standings.map((entry, i) => ({
          me: isMe(entry),
          cells: [
            `${i === 0 && league.winner ? "🏆 " : ""}${entry.name}`,
            entry.wins,
            entry.played,
            formatPoints(entry.points),
          ],
        })),
      ),
    );
  }
  if (league.statistics.length > 0) {
    const guessText = (guess) =>
      guess === null ? "" : `${guess.distance === null ? "No pin" : formatKm(guess.distance)} (round ${guess.round})`;
    tables.push(
      table(
        "Statistics",
        ["Player", "Per spot", "Best guess", "Worst guess", "Win streak"],
        league.statistics.map((entry) => ({
          me: isMe(entry),
          cells: [entry.name, formatPoints(entry.average), guessText(entry.best), guessText(entry.worst), entry.streak],
        })),
      ),
    );
  }
  const history = league.history.map((closed, i) =>
    h(
      "details",
      { open: i === 0 },
      h("summary", { text: `Round ${closed.number} · ${formatDay(closed.opensAt)}` }),
      closed.ranking.length === 0
        ? h("p", { class: "muted", text: "Nobody played this round." })
        : [link(`/?league=${league.id}&round=${closed.number}`, "Recap: everyone's pins on the map"), table(
            "",
            ["Player", "Time", "Points"],
            closed.ranking.map((entry) => ({
              me: isMe(entry),
              cells: [`${entry.winner ? "🏆 " : ""}${entry.name}`, formatSeconds(entry.seconds), formatPoints(entry.total)],
            })),
          )],
    ),
  );
  return [h("div", { class: "tables" }, tables), history.length > 0 && h("section", { class: "history" }, h("h2", { text: "Earlier rounds" }), history)];
}

// --- Round recap ---

/** A closed round, spot by spot: everyone's pins and the answer on a map. */
async function showRecap(recap) {
  const mapBox = h("div", { class: "recap-map" });
  const results = h("div", { class: "recap-results" });
  const tabs = recap.spots.map((spot, i) =>
    h("button", { type: "button", text: `Spot ${spot.number}`, onclick: () => showSpot(i) }),
  );
  show(
    link(`/?league=${recap.leagueId}`, `← ${recap.leagueName}`, { class: "back" }),
    h("h1", { text: `Round ${recap.number}` }),
    h("p", { class: "muted", text: formatDay(recap.opensAt) }),
    h("div", { class: "tabs", role: "group", "aria-label": "Spots" }, tabs),
    mapBox,
    results,
  );

  let map;
  let shapes = [];
  try {
    await loadGoogleMaps(home.mapsKey);
    map = new google.maps.Map(mapBox, {
      center: { lat: 20, lng: 0 },
      zoom: 2,
      clickableIcons: false,
      streetViewControl: false,
      mapTypeControl: false,
      fullscreenControl: false,
    });
  } catch (error) {
    console.error(error);
    mapBox.replaceWith(message("Could not load the map."));
  }

  function showSpot(index) {
    const spot = recap.spots[index];
    tabs.forEach((tab, i) => tab.setAttribute("aria-pressed", String(i === index)));
    results.replaceChildren(
      spot.guesses.length === 0
        ? h("p", { class: "muted", text: "Nobody played this spot." })
        : table(
            "",
            ["Player", "Distance", "Points"],
            spot.guesses.map((guess) => ({
              me: guess.playerId === home.player.id,
              cells: [guess.name, guess.distance === null ? "No pin" : formatKm(guess.distance), formatPoints(guess.score)],
            })),
          ),
    );
    if (!map) return;
    for (const shape of shapes) shape.setMap(null);
    shapes = [new google.maps.Marker({ map, position: spot.answer, label: "★", title: "The spot", zIndex: 1000 })];
    const bounds = new google.maps.LatLngBounds(spot.answer, spot.answer);
    for (const guess of spot.guesses.filter((g) => g.pin)) {
      const mine = guess.playerId === home.player.id;
      shapes.push(
        new google.maps.Marker({ map, position: guess.pin, label: guess.name.slice(0, 1).toUpperCase(), title: guess.name }),
        new google.maps.Polyline({
          map,
          path: [guess.pin, spot.answer],
          strokeColor: mine ? "#1a73e8" : "#5f6368",
          strokeOpacity: mine ? 1 : 0.7,
          strokeWeight: mine ? 3 : 2,
        }),
      );
      bounds.extend(guess.pin);
    }
    if (shapes.length === 1) {
      map.setCenter(spot.answer);
      map.setZoom(5);
    } else {
      map.fitBounds(bounds, 40);
    }
  }
  if (recap.spots.length > 0) showSpot(0);
}

function manage(league) {
  const joinUrl = `${location.origin}/?join=${league.joinCode}`;
  const reload = (view) => showLeague(view);
  const canJoin = league.status === "draft" || league.status === "waiting" || league.status === "running";
  return h(
    "section",
    { class: "manage" },
    h("h2", { text: "Manage" }),
    canJoin &&
      h(
        "div",
        { class: "join-link" },
        h("label", { for: "join-url", text: "Join link" }),
        h("input", { id: "join-url", readonly: true, value: joinUrl, onfocus: (event) => event.target.select() }),
        action("Copy", async () => {
          await navigator.clipboard.writeText(joinUrl);
        }),
        action("New link", async () => {
          if (!confirm("Make a new join link? The current one stops working.")) return;
          reload(await api(`leagues/${league.id}/code`, {}));
        }),
      ),
    league.status === "draft" &&
      h(
        "div",
        { class: "buttons" },
        h("button", { type: "button", text: "Edit settings", onclick: () => go(`/?league=${league.id}&edit`) }),
        action(
          "Start now",
          async () => {
            const hours = league.roundDays * 24;
            const when = `Round 1 opens now, and each round lasts exactly ${hours} hours.`;
            if (!confirm(`Start ${league.name}? ${when} After that the settings cannot change.`)) return;
            reload(await api(`leagues/${league.id}/start`, { from: "now" }));
          },
          { class: "primary" },
        ),
        action("Start at midnight", async () => {
          const when = "Round 1 opens at midnight, and rounds run from midnight to midnight.";
          if (!confirm(`Start ${league.name}? ${when} After that the settings cannot change.`)) return;
          reload(await api(`leagues/${league.id}/start`, { from: "midnight" }));
        }),
        action("Delete", async () => {
          if (!confirm(`Delete ${league.name}?`)) return;
          await api(`leagues/${league.id}/delete`, {});
          go("/");
        }),
      ),
    league.status === "running" &&
      h(
        "div",
        { class: "buttons" },
        action(
          "Restart this round",
          async () => {
            const text = "Restart this round? Everyone's games of this round are deleted and new spots are drawn.";
            if (!confirm(text)) return;
            const { games } = await api(`leagues/${league.id}/restart`, {});
            reload(await api(`leagues/${league.id}`));
            $("#manage-status").textContent = `Restarted: ${games === 1 ? "1 game" : `${games} games`} removed, new spots drawn.`;
          },
          { class: "danger" },
        ),
      ),
    h("p", { id: "manage-status", role: "status" }),
    h("h3", { text: "Members" }),
    h(
      "ul",
      { class: "members" },
      league.members.map((member) =>
        h(
          "li",
          {},
          h("span", { text: member.playerId === league.owner?.id ? `${member.name} (owner)` : member.name }),
          member.playerId !== league.owner?.id &&
            action("Remove", async () => {
              const text = `Remove ${member.name} from ${league.name}? Their results so far stay in the standings.`;
              if (!confirm(text)) return;
              reload(await api(`leagues/${league.id}/members/remove`, { playerId: member.playerId }));
            }, { class: "link" }),
        ),
      ),
    ),
  );
}

function showLeague(league, notice) {
  const round = league.openRound;
  const canPlay = round && round.status !== "finished";
  show(
    link("/", "← My leagues", { class: "back" }),
    h("h1", { text: league.name }),
    h("p", { class: "muted", text: describeSettings(league) }),
    league.owner && h("p", { class: "muted", text: `Run by ${league.owner.name}` }),
    notice && message(notice, { class: "message notice" }),
    message(intro(league)),
    canPlay &&
      action(
        round.status === "playing" ? "Resume" : "Play",
        async () => {
          screen.hidden = true;
          try {
            await play({
              league,
              mapsKey: home.mapsKey,
              onExit: async (reason) => showLeague(await api(`leagues/${league.id}`), reason),
            });
          } catch (error) {
            screen.hidden = false;
            throw error;
          }
        },
        { class: "primary" },
      ),
    roundTables(league),
    league.canManage && manage(league),
  );
}

// --- Settings ---

const PRESETS = {
  free: { label: "Free", moving: true, panning: true, zooming: true },
  "no-moving": { label: "No moving", moving: false, panning: true, zooming: true },
  nmpz: { label: "NMPZ", moving: false, panning: false, zooming: false },
};

function showForm(league) {
  const values = league ?? {
    name: "",
    map: "world",
    rounds: 5,
    roundDays: 1,
    spotsPerRound: 5,
    secondsPerSpot: 120,
    moving: true,
    panning: true,
    zooming: true,
  };
  const field = (label, control, hint) => h("label", { class: "field" }, h("span", { text: label }), control, hint && h("small", { text: hint }));
  const number = (name, min, max) => h("input", { type: "number", name, min, max, step: 1, required: true, value: String(values[name]) });

  const name = h("input", { name: "name", required: true, maxlength: 40, value: values.name, placeholder: "e.g. Friday friends" });
  const groups = [
    ["regions", "World and continents"],
    ["landmarks", "Famous places"],
    ["countries", "Countries"],
  ];
  const mapSelect = h(
    "select",
    { name: "map" },
    groups.map(([group, label]) =>
      h(
        "optgroup",
        { label },
        home.maps
          .filter((m) => m.group === group)
          // World first, then the rest by name.
          .sort((a, b) => (b.id === "world") - (a.id === "world"))
          .map((m) => h("option", { value: m.id, text: m.name, selected: m.id === values.map })),
      ),
    ),
  );
  const credit = h(
    "small",
    {},
    "Places: ",
    h("a", { href: "https://www.geonames.org", target: "_blank", rel: "noopener", text: "GeoNames" }),
    " (CC BY 4.0), checked for Street View.",
  );
  const days = h(
    "select",
    { name: "roundDays" },
    [1, 2, 3].map((n) => h("option", { value: String(n), text: n === 1 ? "1 day" : `${n} days`, selected: n === values.roundDays })),
  );
  const seconds = h("input", {
    type: "number",
    name: "secondsPerSpot",
    min: 10,
    max: 300,
    step: 1,
    required: true,
    value: String(values.secondsPerSpot ?? 120),
    disabled: values.secondsPerSpot === null,
  });
  const noLimit = h("input", {
    type: "checkbox",
    checked: values.secondsPerSpot === null,
    onchange: () => (seconds.disabled = noLimit.checked),
  });

  const switches = Object.fromEntries(
    ["moving", "panning", "zooming"].map((key) => [key, h("input", { type: "checkbox", name: key, checked: values[key] })]),
  );
  const presetButtons = Object.entries(PRESETS).map(([key, preset]) =>
    h("button", {
      type: "button",
      class: "preset",
      text: preset.label,
      onclick: () => {
        for (const rule of ["moving", "panning", "zooming"]) switches[rule].checked = preset[rule];
        syncRules();
      },
    }),
  );
  const rulesText = h("small", {});
  function syncRules() {
    // Without panning, the view cannot be used to move either.
    if (!switches.panning.checked) switches.moving.checked = false;
    switches.moving.disabled = !switches.panning.checked;
    const current = Object.fromEntries(Object.entries(switches).map(([key, input]) => [key, input.checked]));
    for (const [i, preset] of Object.values(PRESETS).entries()) {
      presetButtons[i].classList.toggle("selected", ["moving", "panning", "zooming"].every((k) => preset[k] === current[k]));
    }
    rulesText.textContent = `Players: ${movementText(current)}.`;
  }
  for (const input of Object.values(switches)) input.addEventListener("change", syncRules);
  syncRules();

  const error = h("p", { class: "error", role: "status" });
  const form = h(
    "form",
    {
      class: "settings",
      onsubmit: async (event) => {
        event.preventDefault();
        const data = new FormData(form);
        const settings = {
          name: data.get("name"),
          map: data.get("map"),
          rounds: Number(data.get("rounds")),
          roundDays: Number(data.get("roundDays")),
          spotsPerRound: Number(data.get("spotsPerRound")),
          secondsPerSpot: noLimit.checked ? null : Number(data.get("secondsPerSpot")),
          moving: switches.moving.checked,
          panning: switches.panning.checked,
          zooming: switches.zooming.checked,
        };
        const submit = form.querySelector("[type=submit]");
        submit.disabled = true;
        try {
          const saved = league ? await api(`leagues/${league.id}`, settings) : await api("leagues", settings);
          go(`/?league=${saved.id}`);
        } catch (failure) {
          error.textContent = failure.message;
        } finally {
          submit.disabled = false;
        }
      },
    },
    field("Name", name),
    h("label", { class: "field" }, h("span", { text: "Map" }), mapSelect, credit),
    h(
      "div",
      { class: "row" },
      field("Rounds", number("rounds", 1, 10), "1 to 10"),
      field("Each round lasts", days),
      field("Spots per round", number("spotsPerRound", 1, 10), "1 to 10"),
    ),
    h(
      "div",
      { class: "row" },
      field("Seconds per spot", seconds, "10 to 300"),
      h("label", { class: "check" }, noLimit, h("span", { text: "No time limit" })),
    ),
    h(
      "fieldset",
      {},
      h("legend", { text: "In Street View" }),
      h("div", { class: "presets" }, presetButtons),
      h(
        "div",
        { class: "switches" },
        Object.entries(switches).map(([key, input]) =>
          h("label", { class: "check" }, input, h("span", { text: key[0].toUpperCase() + key.slice(1) })),
        ),
      ),
      rulesText,
    ),
    error,
    h(
      "div",
      { class: "buttons" },
      h("button", { type: "submit", class: "primary", text: league ? "Save" : "Create league" }),
      link(league ? `/?league=${league.id}` : "/", "Cancel"),
    ),
  );
  show(
    link(league ? `/?league=${league.id}` : "/", "← Back", { class: "back" }),
    h("h1", { text: league ? `Settings of ${league.name}` : "Start a league" }),
    !league && h("p", { class: "muted", text: "You can change the settings until you start the league. Then you choose: start now, or at midnight." }),
    form,
  );
  if (!league) name.focus();
}

// --- Joining ---

async function showJoin(code) {
  const league = await api(`join/${encodeURIComponent(code)}`);
  const open = () => go(`/?league=${league.id}`);
  let body;
  if (league.member) body = [message("You are already in this league."), h("button", { type: "button", class: "primary", text: "Open", onclick: open })];
  else if (!league.open) body = [message("This league can no longer be joined: its last round has started.")];
  else {
    body = [
      message(
        league.status === "draft"
          ? "The league has not started yet."
          : league.status === "waiting"
            ? `Round 1 opens on ${formatOpens(league.firstOpensAt)}.`
            : "The league is running. Rounds you missed count as 0 points.",
      ),
      action(
        "Join",
        async () => {
          await api(`join/${encodeURIComponent(code)}`, {});
          open();
        },
        { class: "primary" },
      ),
    ];
  }
  show(
    link("/", "← My leagues", { class: "back" }),
    h("h1", { text: `Join ${league.name}?` }),
    league.owner && h("p", { class: "muted", text: `Run by ${league.owner}` }),
    h("p", { class: "muted", text: describeSettings(league) }),
    body,
  );
}

window.addEventListener("popstate", render);
render();
