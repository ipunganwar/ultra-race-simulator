// Vite/Vitest `?raw` imports (used by tests to load fixture files without Node fs).
declare module "*?raw" {
  const content: string;
  export default content;
}
