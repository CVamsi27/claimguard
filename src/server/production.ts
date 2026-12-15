// The standalone artifact must never inherit development defaults.
process.env.NODE_ENV = "production";
await import("./index.ts");
export {};
