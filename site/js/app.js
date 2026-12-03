import { buildTree, allNodes, pathTo, reachOf, assignmentKey, shortType, KIND_LABEL } from "./inheritance.js";

// d3-hierarchy is used for subtree statistics. It loads in the background so the tree draws immediately;
// if the CDN is slow or unreachable the app uses its own traversal instead.
let d3 = null;
import("https://cdn.jsdelivr.net/npm/d3-hierarchy@3/+esm")
  .then((mod) => { d3 = mod; })
  .catch(() => console.warn("d3-hierarchy could not be loaded; falling back to built-in traversal."));

const $ = (id) => document.getElementById(id);

/** Tiny DOM helper: el("div", {class: "x", onclick: fn}, child, "text") */
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (k === "class") node.className = v;
    else node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

const state = {
  tree: null,
  collapsed: new Set(),
  selected: null,
  focus: null, // assignment key being highlighted
  query: "",
  showInherited: true,
};

function principalLabel(a) {
  return a.principalName || a.principalId || "unknown principal";
}

function nodeTitle(n) {
  return n.kind === "resource" && n.type ? `${n.name}` : n.name;
}

function descendantCount(node) {
  if (d3) return d3.hierarchy(node, (n) => n.children).descendants().length - 1;
  return allNodes(node).length - 1;
}

// ---------- filtering ----------
function nodeMatches(n, q) {
  if (!q) return true;
  const hay = [n.name, n.type, KIND_LABEL[n.kind]];
  for (const e of n.effective) hay.push(e.assignment.roleDefinitionName, principalLabel(e.assignment));
  return hay.some((s) => s && s.toLowerCase().includes(q));
}

function visibleSet() {
  const q = state.query.trim().toLowerCase();
  const keep = new Set();
  const visit = (n) => {
    let any = nodeMatches(n, q);
    for (const c of n.children) if (visit(c)) any = true;
    if (any) keep.add(n.key);
    return any;
  };
  visit(state.tree.root);
  return keep;
}

// ---------- tree rendering ----------
function renderTree() {
  const { root } = state.tree;
  const visible = visibleSet();
  const reach = state.focus ? focusReach() : null;
  const container = $("tree");
  container.classList.toggle("hide-inherited", !state.showInherited);
  container.replaceChildren(el("ul", {}, renderNode(root, visible, reach)));
}

function focusReach() {
  for (const n of allNodes(state.tree.root)) {
    const a = n.direct.find((x) => assignmentKey(x) === state.focus);
    if (a) return new Set(reachOf(n).map((m) => m.key));
  }
  return null;
}

function renderNode(n, visible, reach) {
  if (!visible.has(n.key)) return null;
  const hasKids = n.children.length > 0;
  const searching = state.query.trim() !== "";
  const open = searching || !state.collapsed.has(n.key);
  const directCount = n.effective.filter((e) => !e.inherited).length;
  const inhCount = n.effective.length - directCount;

  const cls = ["node"];
  if (state.selected === n) cls.push("selected");
  if (reach) cls.push(reach.has(n.key) ? "reach" : "dim");

  const badges = n.effective.map((e) => {
    const a = e.assignment;
    const focus = state.focus && assignmentKey(a) === state.focus ? " focus" : "";
    if (!e.inherited) {
      return el("span", { class: "badge direct" + focus, title: a.nested ? "Assigned on a child scope of this resource" : "Assigned at this scope" },
        `${a.roleDefinitionName} · ${principalLabel(a)}`);
    }
    return el("span", { class: "badge inherited" + focus, title: `Inherited from ${KIND_LABEL[e.source.kind]} ${e.source.name}` },
      `${a.roleDefinitionName} · ${principalLabel(a)}`, el("em", {}, `↑ ${e.source.name}`));
  });

  const card = el("div", {
    class: cls.join(" "),
    role: "treeitem",
    tabindex: "0",
    "aria-expanded": hasKids ? String(open) : null,
    "aria-selected": String(state.selected === n),
    onclick: () => select(n),
    onkeydown: (ev) => {
      if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); select(n); }
      if (ev.key === "ArrowRight" && hasKids) toggle(n, false);
      if (ev.key === "ArrowLeft" && hasKids) toggle(n, true);
    },
  },
    el("div", { class: "row" },
      el("button", {
        class: "twisty" + (hasKids ? "" : " empty"),
        "aria-label": open ? "Collapse" : "Expand",
        tabindex: "-1",
        onclick: (ev) => { ev.stopPropagation(); toggle(n); },
      }, hasKids ? (open ? "▾" : "▸") : ""),
      el("span", { class: `kind ${n.kind}` }, KIND_LABEL[n.kind]),
      el("span", { class: "name" }, nodeTitle(n)),
      n.type ? el("span", { class: "rtype" }, shortType(n.type)) : null,
      el("span", { class: "counts" },
        `${directCount} direct · ${inhCount} inherited` + (hasKids && !open ? ` · ${descendantCount(n)} hidden` : "")),
    ),
    badges.length ? el("div", { class: "roles" }, badges) : null,
  );

  const kids = hasKids && open ? el("ul", { role: "group" }, n.children.map((c) => renderNode(c, visible, reach))) : null;
  return el("li", {}, card, kids);
}

function toggle(n, collapse) {
  const isCollapsed = state.collapsed.has(n.key);
  const next = collapse === undefined ? !isCollapsed : collapse;
  next ? state.collapsed.add(n.key) : state.collapsed.delete(n.key);
  renderTree();
}

function select(n) {
  state.selected = n;
  renderTree();
  renderDetails();
}

// ---------- details panel ----------
function renderDetails() {
  const n = state.selected;
  const box = $("details");
  if (!n) return;

  const crumbs = el("div", { class: "crumbs" },
    pathTo(n).flatMap((p, i, arr) => [
      el("button", { type: "button", onclick: () => select(p) }, p.name),
      i < arr.length - 1 ? el("span", {}, "›") : null,
    ]));

  const rows = n.effective.map((e) => {
    const a = e.assignment;
    const via = e.inherited
      ? el("span", {}, el("span", { class: "tag i" }, "Inherited"), el("span", { class: "via" }, `from ${KIND_LABEL[e.source.kind].toLowerCase()} ${e.source.name}`))
      : el("span", {}, el("span", { class: "tag d" }, "Direct"), a.nested ? el("span", { class: "via" }, "on a child scope") : null);
    return el("tr", {},
      el("td", {}, a.roleDefinitionName),
      el("td", {}, principalLabel(a), el("span", { class: "via" }, a.principalType || "")),
      el("td", {}, via));
  });

  box.replaceChildren(
    crumbs,
    el("p", { class: "muted small", style: "margin:0 0 2px" }, KIND_LABEL[n.kind] + (n.type ? ` · ${n.type}` : "") + (n.location ? ` · ${n.location}` : "")),
    el("p", { class: "scope-id" }, n.id),
    rows.length
      ? el("table", {}, el("thead", {}, el("tr", {}, el("th", {}, "Role"), el("th", {}, "Principal"), el("th", {}, "Source"))), el("tbody", {}, rows))
      : el("p", { class: "empty-note" }, "No role assignments apply at this scope."),
  );
}

// ---------- assignment list ----------
function renderAssignments() {
  const list = $("assignments");
  const items = [];
  for (const n of allNodes(state.tree.root)) {
    for (const a of n.direct) items.push({ a, n });
  }
  if (!items.length) {
    list.replaceChildren(el("li", { class: "empty-note" }, "No role assignments in this snapshot."));
    return;
  }
  list.replaceChildren(...items.map(({ a, n }) => {
    const key = assignmentKey(a);
    const reached = reachOf(n).length;
    return el("li", {}, el("button", {
      type: "button",
      class: state.focus === key ? "active" : "",
      "aria-pressed": String(state.focus === key),
      onclick: () => {
        state.focus = state.focus === key ? null : key;
        renderAssignments();
        renderTree();
      },
    },
      el("span", { class: "r" }, a.roleDefinitionName),
      el("span", { class: "p" }, `${principalLabel(a)} (${a.principalType || "principal"})`),
      el("span", { class: "s" }, `Assigned at ${KIND_LABEL[n.kind].toLowerCase()} ${n.name} · reaches ${reached} scope${reached === 1 ? "" : "s"}`)));
  }));
}

// ---------- boot ----------
async function main() {
  let snapshot;
  try {
    const res = await fetch("data/snapshot.json", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    snapshot = await res.json();
  } catch (err) {
    $("tree").replaceChildren(el("p", { class: "empty-note" }, `Could not load data/snapshot.json (${err.message}).`));
    return;
  }

  state.tree = buildTree(snapshot);
  const nodes = allNodes(state.tree.root);
  const total = nodes.reduce((s, n) => s + n.direct.length, 0);
  const when = snapshot.exportedAt ? new Date(snapshot.exportedAt).toLocaleString() : "unknown";
  $("meta").replaceChildren(
    el("div", {}, "Snapshot ", el("strong", {}, when)),
    el("div", {}, `${nodes.length} scopes · ${total} role assignments`),
  );
  $("sample-banner").hidden = !snapshot.sample;
  if (state.tree.unplaced.length) console.warn("Assignments outside the exported tree:", state.tree.unplaced);

  $("search").addEventListener("input", (e) => { state.query = e.target.value; renderTree(); });
  $("show-inherited").addEventListener("change", (e) => { state.showInherited = e.target.checked; renderTree(); });
  $("expand-all").addEventListener("click", () => { state.collapsed.clear(); renderTree(); });
  $("collapse-all").addEventListener("click", () => {
    for (const n of nodes) if (n.children.length && n !== state.tree.root) state.collapsed.add(n.key);
    renderTree();
  });

  renderAssignments();
  select(state.tree.root);
}

main();
