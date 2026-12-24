export function mayHaveSideEffects(name: string) {
  return /^(?:writeFile|editFile|executeCommand|backgroundRun|desktopControl|httpRequest|subAgent|teamSend|taskWorktree|cronCreate)$/.test(name) ||
    name.startsWith('mcp__');
}
