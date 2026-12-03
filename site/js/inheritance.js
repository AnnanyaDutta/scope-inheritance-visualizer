// Pure logic for the Scope Inheritance Visualizer.
// No DOM access here, so the same module runs in the browser and in `node --test`.

export const KIND = {
  ROOT: "root",
  MANAGEMENT_GROUP: "managementGroup",
  SUBSCRIPTION: "subscription",
  RESOURCE_GROUP: "resourceGroup",
  RESOURCE: "resource",
};

export const KIND_LABEL = {
  root: "Root",
  managementGroup: "Management group",
  subscription: "Subscription",
  resourceGroup: "Resource group",
  resource: "Resource",
};

/** Normalise an Azure scope / resource id for comparison. */
export function normScope(id) {
  if (!id) return "";
  const s = String(id).trim().toLowerCase().replace(/\/+$/, "");
  return s === "" ? "/" : s;
}

function kindOf(id) {
  const s = normScope(id);
  if (s === "/") return KIND.ROOT;
  if (s.startsWith("/providers/microsoft.management/managementgroups/")) return KIND.MANAGEMENT_GROUP;
  const parts = s.split("/").filter(Boolean);
  if (parts[0] === "subscriptions") {
    if (parts.length === 2) return KIND.SUBSCRIPTION;
    if (parts.length === 4 && parts[2] === "resourcegroups") return KIND.RESOURCE_GROUP;
    return KIND.RESOURCE;
  }
  return KIND.RESOURCE;
}

function makeNode(id, name, kind, extra = {}) {
  return { id, key: normScope(id), name, kind, children: [], parent: null, direct: [], ...extra };
}

function addChild(parent, child) {
  child.parent = parent;
  parent.children.push(child);
  return child;
}

/** Short, readable type for a resource, e.g. "Microsoft.Storage/storageAccounts" -> "storageAccounts". */
export function shortType(type) {
  if (!type) return "";
  const parts = String(type).split("/");
  return parts[parts.length - 1];
}

/**
 * Build the scope tree from a snapshot.
 *
 * snapshot = {
 *   managementGroup: output of `az account management-group show --expand --recurse`
 *                    (or a subscription object {id, displayName} if management groups are unavailable),
 *   resourceGroups:  output of `az group list` (any number of subscriptions),
 *   resources:       output of `az resource list`,
 *   roleAssignments: output of `az role assignment list --all --include-inherited`
 * }
 */
export function buildTree(snapshot) {
  const index = new Map();
  const register = (node) => {
    index.set(node.key, node);
    return node;
  };

  // 1. Management groups and subscriptions (recursive).
  const walkMg = (obj, parent) => {
    const kind = kindOf(obj.id);
    const name = obj.displayName || obj.name || obj.id;
    const node = register(makeNode(obj.id, name, kind));
    if (parent) addChild(parent, node);
    for (const c of obj.children || []) walkMg(c, node);
    return node;
  };
  let root = walkMg(snapshot.managementGroup, null);

  // 2. Resource groups under their subscription.
  for (const rg of snapshot.resourceGroups || []) {
    const subKey = normScope(rg.id).split("/").slice(0, 3).join("/");
    const sub = index.get(subKey);
    if (!sub) continue; // resource group belongs to a subscription outside this tree
    addChild(sub, register(makeNode(rg.id, rg.name, KIND.RESOURCE_GROUP, { location: rg.location })));
  }

  // 3. Resources under their resource group.
  for (const r of snapshot.resources || []) {
    const rgKey = normScope(r.id).split("/").slice(0, 5).join("/");
    const rg = index.get(rgKey);
    if (!rg) continue;
    addChild(rg, register(makeNode(r.id, r.name, KIND.RESOURCE, { type: r.type, location: r.location })));
  }

  // 4. Role assignments attach to the node whose id matches their scope.
  //    If the scope is below a node we know (e.g. a blob container), attach to the closest known ancestor.
  //    If the scope is "/" (tenant root), add a root node above everything.
  const unplaced = [];
  for (const a of snapshot.roleAssignments || []) {
    const scope = normScope(a.scope);
    let node = index.get(scope);
    let nested = false;
    if (!node && scope === "/") {
      if (root.kind !== KIND.ROOT) {
        const top = register(makeNode("/", "Tenant root ( / )", KIND.ROOT));
        addChild(top, root);
        root = top;
      }
      node = root;
    }
    if (!node) {
      const parts = scope.split("/");
      for (let i = parts.length - 1; i > 1 && !node; i--) node = index.get(parts.slice(0, i).join("/"));
      nested = Boolean(node);
    }
    if (!node) {
      unplaced.push(a);
      continue;
    }
    node.direct.push({ ...a, nested });
  }

  // Stable ordering: management groups, subscriptions, resource groups, resources; then by name.
  const order = Object.values(KIND);
  const sortRec = (n) => {
    n.children.sort((x, y) => order.indexOf(x.kind) - order.indexOf(y.kind) || x.name.localeCompare(y.name));
    n.children.forEach(sortRec);
  };
  sortRec(root);

  computeEffective(root);
  return { root, index, unplaced };
}

/**
 * For every node, effective = its own (direct) assignments plus everything assigned on its ancestors.
 * Each entry: { assignment, source (node it was assigned at), inherited (bool) }.
 */
export function computeEffective(root) {
  const visit = (node, fromAbove) => {
    const own = node.direct.map((a) => ({ assignment: a, source: node, inherited: false }));
    node.effective = [...own, ...fromAbove];
    const passDown = [...own, ...fromAbove].map((e) => ({ ...e, inherited: true }));
    node.children.forEach((c) => visit(c, passDown));
  };
  visit(root, []);
}

/** All nodes in depth-first order. */
export function allNodes(root) {
  const out = [];
  const visit = (n) => {
    out.push(n);
    n.children.forEach(visit);
  };
  visit(root);
  return out;
}

/** Every node a given assignment applies to: the node it is assigned at and all its descendants. */
export function reachOf(node) {
  return allNodes(node);
}

/** Path from the root down to this node. */
export function pathTo(node) {
  const path = [];
  for (let n = node; n; n = n.parent) path.unshift(n);
  return path;
}

/** Stable id for an assignment (Azure gives each one an `id`; fall back to its contents). */
export function assignmentKey(a) {
  return a.id || `${a.principalName}|${a.roleDefinitionName}|${normScope(a.scope)}`;
}
