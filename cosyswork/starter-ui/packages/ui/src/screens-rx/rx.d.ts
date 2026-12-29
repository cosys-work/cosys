/** What TypeScript may know of a `.rx` program: how to start it. */
declare module '*.rx' {
  const program: (runtime: object) => () => unknown;
  export default program;
}
