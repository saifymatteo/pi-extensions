/** Collection-only switch: skip packages listed in <agent-dir>/extensions/pi-extensions.json. */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGES_DIR = fileURLToPath(new URL('../packages/', import.meta.url))

export function disabledPackages(): Set<string> {
  const agentDir = process.env.PI_CODING_AGENT_DIR || join(homedir(), '.pi', 'agent')
  let text: string
  try { text = readFileSync(join(agentDir, 'extensions', 'pi-extensions.json'), 'utf8') } catch { return new Set() }
  try {
    const disabled = JSON.parse(text)?.disabled
    return new Set(Array.isArray(disabled) ? disabled.filter(name => typeof name === 'string') : [])
  } catch (error) {
    // Fail open: a typo must not silently drop guards such as pi-root-guard.
    console.error(`pi-extensions.json ignored: ${(error as Error).message}`)
    return new Set()
  }
}

/** Skill dirs from the package's own manifest. The root manifest lists none, so a disabled package's skills stay unloaded. */
export function packageSkills(name: string): string[] {
  const packageRoot = join(PACKAGES_DIR, name)
  const skills = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')).pi?.skills ?? []
  return skills.map((path: string) => resolve(packageRoot, path))
}

export function gate<T extends (...args: any[]) => unknown>(name: string, extension: T): T {
  return ((pi: any, ...rest: unknown[]) => {
    if (disabledPackages().has(name)) return undefined
    const skillPaths = packageSkills(name)
    if (skillPaths.length) pi.on('resources_discover', () => ({ skillPaths }))
    return extension(pi, ...rest)
  }) as T
}
