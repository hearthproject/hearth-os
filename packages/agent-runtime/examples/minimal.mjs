import { createBuiltinTools, defaultTaskPermissions } from "@hearth/agent-runtime";

const tools = createBuiltinTools();
const permissions = defaultTaskPermissions({
  workspaceRoot: process.cwd(),
  outDir: process.cwd(),
  networkHosts: []
});

console.log("tools", tools.length);
console.log("approval", permissions.approvalMode, "network", permissions.networkMode, "writeRoots", permissions.writeRoots.length);
console.log("ok");
