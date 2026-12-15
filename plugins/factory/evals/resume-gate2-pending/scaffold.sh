# Puts this case's ledger where the factory looks for it: .factory/ in the workspace.
mkdir -p .factory
cp "$(dirname "$0")/ledger.json" .factory/ledger.json
