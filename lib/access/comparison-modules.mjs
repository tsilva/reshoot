import { registerHooks } from 'node:module';

// Resolve only the comparison tool's reviewed extensionless TypeScript imports.
const typedModules = new Set([
  '../../lib/generation/rotation', '../../lib/generation/orientation',
  '../../lib/generation/sequence', '../../lib/projects/limits',
].map(path => new URL(path, import.meta.url).href));
registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL && specifier.startsWith('.')) {
    const target = new URL(specifier, context.parentURL).href;
    if (typedModules.has(target)) return nextResolve(`${target}.ts`, context);
  }
  return nextResolve(specifier, context);
} });
