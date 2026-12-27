#!/bin/sh
# Collect only what the public demo needs into one folder, ready for
# `vercel deploy`. The repository's own dependencies include PyTorch, which
# the demo never uses.
# Usage: web/hosted/build.sh <new folder>
# PYTHON overrides the interpreter (default: uv run python).
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd)
out=${1:?usage: web/hosted/build.sh <new folder>}
[ ! -e "$out" ] || { echo "$out already exists" >&2; exit 1; }
mkdir -p "$out"
out=$(cd "$out" && pwd)
mkdir -p "$out/src" "$out/data" "$out/results/hmm" "$out/results/learned"
cp "$root/web/hosted/app.py" "$root/web/hosted/evidence.py" "$root/web/hosted/index.html" \
   "$root/web/hosted/requirements.txt" "$out/"
cp -R "$root/web/hosted/vendor" "$root/web/hosted/static" "$out/"
for package in dataset benchmark serve hmm mcm segment mdp learned; do
  mkdir "$out/src/$package"
  cp "$root/src/$package/"*.py "$out/src/$package/"
done
cp -R "$root/data/sample" "$out/data/sample"
cp "$root/results/hmm/parameters.json" "$out/results/hmm/"
for model in hmm mcm segment mdp learned; do
  mkdir -p "$out/results/benchmark/$model"
  cp "$root/results/benchmark/$model/summary.csv" "$out/results/benchmark/$model/"
done
cp "$root/results/learned/parameters.json" "$root/results/learned/weights.json" "$out/results/learned/"
(cd "$root" && ${PYTHON:-uv run python} web/hosted/app.py precompute "$out/replays")
echo 3.13 > "$out/.python-version"
printf '{"$schema":"https://openapi.vercel.sh/vercel.json","functions":{"app.py":{"maxDuration":120}}}\n' > "$out/vercel.json"
