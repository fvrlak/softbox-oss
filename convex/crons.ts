import { cronJobs, makeFunctionReference } from "convex/server";
const crons = cronJobs();
crons.interval(
  "bounded operational retention",
  { hours: 1 },
  makeFunctionReference<"mutation">("operations:sweep"),
  {},
);
export default crons;
