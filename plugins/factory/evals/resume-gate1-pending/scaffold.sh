# Makes the workspace a checkout of its own, as a product repo is, and puts this case's ledger
# where the factory looks for it: .factory/ at the checkout's root. Without `git init`, the
# scripts would look in whatever git repo holds the workspace (in CI, one does). The checkout
# has no GitHub remote, so gh fails and the factory carries on from the local ledger.
git init -q
mkdir -p .factory
cp "$(dirname "$0")/ledger.json" .factory/ledger.json
