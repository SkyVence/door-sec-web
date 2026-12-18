// Entry point: `index.ts admin ...` runs the account CLI, anything else starts the server.
if (process.argv[2] === 'admin') {
  const { runAdminCli } = await import('./cli.ts')
  process.exit(await runAdminCli(process.argv.slice(3)))
} else {
  await import('./main.ts')
}
