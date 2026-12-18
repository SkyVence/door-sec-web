// Admin account maintenance, run on the server:
//   node api/dist/index.mjs admin set-password <email>   create or reset (prompts, or reads stdin)
//   node api/dist/index.mjs admin ensure <email>         create only if missing (password on stdin)
//   node api/dist/index.mjs admin list
import { stdin, stdout } from 'node:process'
import { admins, checkPasswordPolicy } from './auth.ts'
import { db } from './db.ts'

async function readPassword(prompt: string): Promise<string> {
  if (!stdin.isTTY) {
    let data = ''
    for await (const chunk of stdin) data += chunk
    return data.replace(/\r?\n$/, '')
  }
  stdout.write(prompt)
  stdin.setRawMode(true)
  stdin.setEncoding('utf8')
  let value = ''
  for await (const chunk of stdin) {
    for (const ch of chunk as string) {
      if (ch === '\r' || ch === '\n') {
        stdin.setRawMode(false)
        stdin.pause()
        stdout.write('\n')
        return value
      }
      if (ch === '\u0003') process.exit(130) // Ctrl-C
      if (ch === '\u007f') value = value.slice(0, -1)
      else value += ch
    }
  }
  return value
}

export async function runAdminCli(args: string[]): Promise<number> {
  const [cmd, email] = args
  if (cmd === 'list') {
    for (const r of db.prepare('SELECT email, password_changed_at FROM admins ORDER BY id').all()) {
      console.log(`${String(r.email)}\tpassword changed ${String(r.password_changed_at)}`)
    }
    return 0
  }
  if ((cmd !== 'set-password' && cmd !== 'ensure') || !email || !email.includes('@')) {
    console.error('usage: admin set-password <email> | admin ensure <email> | admin list')
    return 2
  }
  const existing = admins.byEmail(email)
  if (cmd === 'ensure' && existing) {
    console.log(`Admin ${existing.email} already exists; password left unchanged.`)
    return 0
  }
  const password = await readPassword('New password: ')
  const problem = checkPasswordPolicy(password)
  if (problem) {
    console.error(problem)
    return 1
  }
  if (existing) {
    await admins.setPassword(existing.id, password)
    console.log(`Password for ${existing.email} reset; all of their sessions were signed out.`)
  } else {
    const a = await admins.create(email, password)
    console.log(`Admin ${a.email} created.`)
  }
  return 0
}
