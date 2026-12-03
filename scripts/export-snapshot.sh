#!/usr/bin/env bash
# Export the Azure scope hierarchy and RBAC role assignments into site/data/snapshot.json.
# Run it in Azure Cloud Shell (Bash), which already has az and jq, or locally after `az login`.
#
# Usage:
#   ./export-snapshot.sh <management-group-name> [output-file]   # start the tree at a management group
#   ./export-snapshot.sh --subscription [output-file]            # no management group access: use the current subscription
#
# Environment:
#   KEEP_IDS=1    keep real subscription/tenant GUIDs (by default every GUID is replaced with a fake one)
#   KEEP_EMAILS=1 keep full user principal names (by default "name@domain" becomes "name"; guest accounts become "guest user")
set -euo pipefail

TOP="${1:?Usage: $0 <management-group-name> | --subscription  [output-file]}"
OUT="${2:-snapshot.json}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "Signed in as: $(az account show --query user.name -o tsv)"

if [[ "$TOP" == "--subscription" ]]; then
  SUB_ID="$(az account show --query id -o tsv)"
  SUB_NAME="$(az account show --query name -o tsv)"
  jq -n --arg id "/subscriptions/$SUB_ID" --arg name "$SUB_ID" --arg dn "$SUB_NAME" \
    '{id:$id, name:$name, displayName:$dn, type:"/subscriptions", children:[]}' > "$TMP/mg.json"
  SUBS="$SUB_ID"
else
  echo "Reading management group tree under '$TOP'..."
  az account management-group show --name "$TOP" --expand --recurse -o json > "$TMP/mg.json"
  SUBS="$(jq -r '.. | objects | select((.id? // "") | test("^/subscriptions/[^/]+$"; "i")) | .name' "$TMP/mg.json" | sort -u)"
fi

echo '[]' > "$TMP/rgs.json"; echo '[]' > "$TMP/res.json"; echo '[]' > "$TMP/ra.json"; echo '{}' > "$TMP/names.json"

for S in $SUBS; do
  echo "Subscription $S: resource groups, resources, role assignments..."
  az group list --subscription "$S" -o json \
    | jq '[.[] | {id, name, location}]' > "$TMP/g.json"
  az resource list --subscription "$S" -o json \
    | jq '[.[] | {id, name, type, location}]' > "$TMP/r.json"
  az role assignment list --subscription "$S" --all --include-inherited -o json \
    | jq '[.[] | {id, principalId, principalName, principalType, roleDefinitionName, scope}]' > "$TMP/a.json"
  jq -s 'add' "$TMP/rgs.json" "$TMP/g.json" > "$TMP/x" && mv "$TMP/x" "$TMP/rgs.json"
  jq -s 'add' "$TMP/res.json" "$TMP/r.json" > "$TMP/x" && mv "$TMP/x" "$TMP/res.json"
  jq -s 'add' "$TMP/ra.json"  "$TMP/a.json" > "$TMP/x" && mv "$TMP/x" "$TMP/ra.json"
  # Managed identities appear in role assignments by GUID; remember their readable names.
  az identity list --subscription "$S" -o json 2>/dev/null \
    | jq '[.[] | {key: .principalId, value: .name}] | from_entries' > "$TMP/n.json" || echo '{}' > "$TMP/n.json"
  jq -s 'add' "$TMP/names.json" "$TMP/n.json" > "$TMP/x" && mv "$TMP/x" "$TMP/names.json"
done

# Management groups with no subscription under them are not covered by the per-subscription query above.
if [[ "$TOP" != "--subscription" ]]; then
  for MGID in $(jq -r '.. | objects | select((.id? // "") | test("managementGroups/"; "i")) | .id' "$TMP/mg.json" | sort -u); do
    az role assignment list --scope "$MGID" -o json 2>/dev/null \
      | jq '[.[] | {id, principalId, principalName, principalType, roleDefinitionName, scope}]' > "$TMP/a.json" || echo '[]' > "$TMP/a.json"
    jq -s 'add' "$TMP/ra.json" "$TMP/a.json" > "$TMP/x" && mv "$TMP/x" "$TMP/ra.json"
  done
fi

jq -n \
  --slurpfile mg "$TMP/mg.json" --slurpfile g "$TMP/rgs.json" --slurpfile r "$TMP/res.json" --slurpfile a "$TMP/ra.json" \
  --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  '{exportedAt:$at, sample:false, managementGroup:$mg[0], resourceGroups:$g[0], resources:$r[0],
    roleAssignments:($a[0] | unique_by(.id))}' > "$TMP/snap.json"

# Other service principals: try to look up a display name (needs directory read access; skipped if not allowed).
for P in $(jq -r --slurpfile n "$TMP/names.json" \
    '.roleAssignments[] | select(.principalType == "ServicePrincipal" and ($n[0][.principalId] == null)) | .principalId' \
    "$TMP/snap.json" | sort -u); do
  NAME="$(az ad sp show --id "$P" --query displayName -o tsv 2>/dev/null || true)"
  [[ -n "$NAME" ]] && jq --arg k "$P" --arg v "$NAME" '. + {($k): $v}' "$TMP/names.json" > "$TMP/x" && mv "$TMP/x" "$TMP/names.json"
done
jq --slurpfile n "$TMP/names.json" \
  '.roleAssignments |= map(.principalName = ($n[0][.principalId] // .principalName) | del(.principalId))' \
  "$TMP/snap.json" > "$TMP/x" && mv "$TMP/x" "$TMP/snap.json"

if [[ "${KEEP_EMAILS:-0}" != "1" ]]; then
  jq '.roleAssignments |= map(.principalName |= (if type != "string" then . elif test("#EXT#") then "guest user" else sub("@.*$"; "") end))' \
    "$TMP/snap.json" > "$TMP/x" && mv "$TMP/x" "$TMP/snap.json"
fi

if [[ "${KEEP_IDS:-0}" != "1" ]]; then
  # Replace every GUID with a stable fake one so the published site does not expose real tenant/subscription ids.
  i=0
  cp "$TMP/snap.json" "$TMP/masked.json"
  for G in $(grep -oiE '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' "$TMP/snap.json" | tr 'A-F' 'a-f' | sort -u); do
    i=$((i + 1))
    FAKE="$(printf '00000000-0000-0000-0000-%012d' "$i")"
    perl -pi -e "s/$G/$FAKE/gi" "$TMP/masked.json"
  done
  mv "$TMP/masked.json" "$TMP/snap.json"
fi

mv "$TMP/snap.json" "$OUT"
echo "Wrote $OUT: $(jq '.resourceGroups|length' "$OUT") resource groups, $(jq '.resources|length' "$OUT") resources, $(jq '.roleAssignments|length' "$OUT") role assignments."
