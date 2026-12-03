import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildTree, allNodes, reachOf, normScope } from "../site/js/inheritance.js";

// Logic tests run against a fixed sample so they don't change when the real Azure export is replaced.
const snapshot = JSON.parse(readFileSync(new URL("./fixtures/sample-snapshot.json", import.meta.url)));
const { root, index, unplaced } = buildTree(snapshot);
const byName = (name) => allNodes(root).find((n) => n.name === name);
const roles = (n, inherited) =>
  n.effective.filter((e) => inherited === undefined || e.inherited === inherited).map((e) => e.assignment.roleDefinitionName);

test("snapshot builds a single tree with every scope placed", () => {
  assert.equal(root.name, "Tenant Root Group");
  assert.ok(byName("Azure for Students"), "subscription present");
  assert.ok(byName("kv-data-demo01"), "resource present");
  assert.equal(unplaced.length, 0, "every role assignment maps to a scope in the tree");
});

test("hierarchy is management group > subscription > resource group > resource", () => {
  const kv = byName("kv-data-demo01");
  const kinds = [];
  for (let n = kv; n; n = n.parent) kinds.unshift(n.kind);
  assert.deepEqual(kinds, ["managementGroup", "managementGroup", "managementGroup", "subscription", "resourceGroup", "resource"]);
});

test("roles assigned at a management group are inherited all the way down", () => {
  const kv = byName("kv-data-demo01");
  const reader = kv.effective.find((e) => e.assignment.roleDefinitionName === "Reader" && e.assignment.principalName === "auditor");
  assert.ok(reader, "Reader from mg-college reaches the key vault");
  assert.equal(reader.inherited, true);
  assert.equal(reader.source.name, "mg-college");
});

test("direct assignments are not marked inherited at their own scope", () => {
  const sub = byName("Azure for Students");
  assert.deepEqual(roles(sub, false), ["Contributor"]);
  assert.ok(roles(sub, true).includes("Security Reader"));
});

test("roles do not leak sideways into sibling scopes", () => {
  assert.ok(!roles(byName("rg-data")).includes("Website Contributor"), "rg-web role must not reach rg-data");
  const studentPrincipals = byName("mg-students").effective.map((e) => e.assignment.principalName);
  assert.ok(!studentPrincipals.includes("staff-group"), "mg-staff role must not reach mg-students");
});

test("reach of an assignment is its scope plus all descendants", () => {
  const rgWeb = byName("rg-web");
  assert.equal(reachOf(rgWeb).length, 1 + rgWeb.children.length);
});

test("scope ids compare case-insensitively", () => {
  assert.equal(normScope("/Subscriptions/ABC/ResourceGroups/RG/"), "/subscriptions/abc/resourcegroups/rg");
  assert.ok(index.get(normScope(byName("rg-web").id.toUpperCase())));
});

test("an assignment at tenant root '/' adds a root node above everything", () => {
  const copy = structuredClone(snapshot);
  copy.roleAssignments.push({ id: "x", principalName: "root-admin", principalType: "User", roleDefinitionName: "User Access Administrator", scope: "/" });
  const t = buildTree(copy);
  assert.equal(t.root.kind, "root");
  const kv = allNodes(t.root).find((n) => n.name === "kv-data-demo01");
  assert.ok(kv.effective.some((e) => e.assignment.principalName === "root-admin"));
});

test("the published snapshot (site/data/snapshot.json) builds a valid tree", () => {
  const live = JSON.parse(readFileSync(new URL("../site/data/snapshot.json", import.meta.url)));
  const t = buildTree(live);
  const nodes = allNodes(t.root);
  assert.ok(nodes.length > 1, "tree has more than one scope");
  assert.ok(Array.isArray(live.roleAssignments), "roleAssignments is a list");
  for (const n of nodes) for (const e of n.effective) assert.ok(e.assignment.roleDefinitionName, "every assignment has a role name");
});
