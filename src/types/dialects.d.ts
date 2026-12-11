// Generated at build time by the dialects plugin in esbuild.js: one loader per src/rest/*Dialect.ts file.
// Each file must default-export a class that implements Dialect. Ambient modules can't import
// relative paths, so SqlManager narrows the constructor type to Dialect.
declare module 'virtual:dialects' {
    const loaders: Array<() => Promise<{ default: new () => unknown }>>;
    export default loaders;
}
