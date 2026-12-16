// @ts-check
// A gh stand-in for preview-web tests (FACTORY_GH_BIN): answers `gh variable get STAGING_URL`
// from GH_STUB_STAGING_URL, or fails as gh does when the variable doesn't exist.
const args = process.argv.slice(2);
if (args[0] === 'variable' && args[1] === 'get' && args[2] === 'STAGING_URL') {
  const url = process.env.GH_STUB_STAGING_URL;
  if (url) {
    process.stdout.write(`${url}\n`);
  } else {
    process.stderr.write('variable STAGING_URL was not found\n');
    process.exit(1);
  }
} else {
  process.stderr.write(`gh stub: no answer for ${args.join(' ')}\n`);
  process.exit(1);
}
