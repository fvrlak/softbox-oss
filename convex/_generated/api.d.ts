/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as agentActivity from "../agentActivity.js";
import type * as appUpdates from "../appUpdates.js";
import type * as apps from "../apps.js";
import type * as connections from "../connections.js";
import type * as credentialSetup from "../credentialSetup.js";
import type * as daytona from "../daytona.js";
import type * as deployment from "../deployment.js";
import type * as machineAuth from "../machineAuth.js";
import type * as machineValidators from "../machineValidators.js";
import type * as machines from "../machines.js";
import type * as migrateSandbox from "../migrateSandbox.js";
import type * as ownership from "../ownership.js";
import type * as server from "../server.js";
import type * as system from "../system.js";
import type * as workspaceControl from "../workspaceControl.js";
import type * as workspaceDb from "../workspaceDb.js";
import type * as workspaceOperations from "../workspaceOperations.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  agentActivity: typeof agentActivity;
  appUpdates: typeof appUpdates;
  apps: typeof apps;
  connections: typeof connections;
  credentialSetup: typeof credentialSetup;
  daytona: typeof daytona;
  deployment: typeof deployment;
  machineAuth: typeof machineAuth;
  machineValidators: typeof machineValidators;
  machines: typeof machines;
  migrateSandbox: typeof migrateSandbox;
  ownership: typeof ownership;
  server: typeof server;
  system: typeof system;
  workspaceControl: typeof workspaceControl;
  workspaceDb: typeof workspaceDb;
  workspaceOperations: typeof workspaceOperations;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
