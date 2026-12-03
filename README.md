# Scope Inheritance Visualizer

A static website that shows how **Azure RBAC role assignments inherit** down the scope hierarchy:

```
Management group → Subscription → Resource group → Resource
```

Each scope in the tree shows the roles **assigned directly** to it (solid badges) and the roles it **inherits** from a parent scope (dashed badges, labelled with the scope they came from). Click an assignment in the side panel to highlight every scope it reaches.

Cloud Computing case study · Microsoft Azure · Static website deployed with GitHub Actions (CI/CD) to Azure Static Web Apps.

## Project structure

| Path | Purpose |
| --- | --- |
| `site/` | The static website that is deployed (HTML, CSS, JavaScript) |
| `site/js/inheritance.js` | Inheritance logic: builds the scope tree and computes effective roles |
| `site/js/app.js` | User interface: tree, details panel, highlighting, search |
| `site/data/snapshot.json` | Exported Azure data (sample data until replaced) |
| `scripts/export-snapshot.sh` | Exports your Azure hierarchy and role assignments with the Azure CLI |
| `tests/` | Unit tests for the inheritance logic |
| `.github/workflows/ci.yml` | CI: validates data and runs tests on every push and pull request |
| `.github/workflows/azure-static-web-apps-*.yml` | CD: added by Azure, deploys `site/` on every push to `main` |

## Run locally

```bash
python3 -m http.server 4280 --directory site
```

Open http://localhost:4280. Run the tests with `npm test` (Node 20 or later, no dependencies).

## Use your own Azure data

In Azure Cloud Shell (Bash):

```bash
git clone https://github.com/<your-username>/scope-inheritance-visualizer.git
cd scope-inheritance-visualizer
./scripts/export-snapshot.sh mg-college site/data/snapshot.json
```

If you cannot use management groups, use `./scripts/export-snapshot.sh --subscription site/data/snapshot.json`.

By default the script replaces every GUID (tenant, subscription and assignment ids) with a fake one and shortens user emails to the part before `@`, so the public site does not expose them.

Commit and push `site/data/snapshot.json`; the CI/CD pipeline redeploys the site automatically.

## How inheritance is computed

1. Each role assignment has a `scope` (for example `/subscriptions/…/resourceGroups/rg-web`). It is attached to the tree node with the same id.
2. Walking the tree from the top, each node's **effective roles** are its own assignments plus every assignment on its ancestors.
3. An assignment **reaches** the scope it was assigned at and every descendant scope, never sibling or parent scopes.

## Limitations

- The site shows a snapshot exported with the Azure CLI, not a live connection to Azure.
- Deny assignments, Privileged Identity Management (PIM) eligible roles and the contents of custom role definitions are not shown.
