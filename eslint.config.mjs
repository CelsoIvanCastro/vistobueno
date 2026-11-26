import next from "eslint-config-next";

const config = [
  ...next,
  { ignores: [".next/**", ".next.nosync/**", ".next-build.nosync/**", ".netlify/**", ".data/**", ".data.nosync/**", "node_modules/**", "next-env.d.ts"] },
];
export default config;
